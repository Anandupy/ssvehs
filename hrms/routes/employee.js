const express = require('express');
const rateLimit = require('express-rate-limit');
const { db, runTransaction } = require('../db/database');
const { requireAuth, logAudit } = require('../utils/auth');
const { evaluateGeofence } = require('../utils/geo');

const router = express.Router();

const attendanceLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attendance requests. Please wait a moment and try again.' }
});

function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTimeStr(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function parseHHMMToMinutes(hhmm) {
  const [h, m] = String(hhmm || '08:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getEmployeeShift(employeeId) {
  const emp = db.prepare('SELECT shift_id FROM employees WHERE id = ?').get(employeeId);
  if (emp?.shift_id) {
    const s = db.prepare('SELECT * FROM shifts WHERE id = ?').get(emp.shift_id);
    if (s) return s;
  }
  return db.prepare('SELECT * FROM shifts WHERE is_default = 1 LIMIT 1').get() || {
    expected_checkin: '08:00',
    expected_checkout: '14:00',
    grace_period_minutes: 10,
    late_threshold_minutes: 10,
    half_day_hours: 3.5,
    min_working_hours: 6.0
  };
}

function computeMonthlySummary(employeeId, monthStr) {
  const [year, month] = monthStr.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startDate = `${monthStr}-01`;
  const endDate = `${monthStr}-${String(daysInMonth).padStart(2, '0')}`;

  const settings = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();
  const workingDays = JSON.parse(settings?.working_days_json || '["Mon","Tue","Wed","Thu","Fri","Sat"]');
  const reconciliationTime = settings?.reconciliation_time || '18:00';

  const attRows = db.prepare(`
    SELECT * FROM attendance
    WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
    ORDER BY attendance_date ASC
  `).all(employeeId, startDate, endDate);
  const attMap = new Map(attRows.map((r) => [r.attendance_date, r]));

  const holidayRows = db.prepare('SELECT * FROM holidays WHERE holiday_date BETWEEN ? AND ?').all(startDate, endDate);
  const holidayMap = new Map(holidayRows.map((h) => [h.holiday_date, h]));

  const leaveRows = db.prepare(`
    SELECT lr.*, lt.name AS leave_type_name, lt.code AS leave_type_code
    FROM leave_requests lr
    JOIN leave_types lt ON lt.id = lr.leave_type_id
    WHERE lr.employee_id = ? AND lr.status = 'APPROVED'
      AND lr.start_date <= ? AND lr.end_date >= ?
  `).all(employeeId, endDate, startDate);

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const todayStr = getTodayDateStr();
  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  const reconMinutes = parseHHMMToMinutes(reconciliationTime);

  const calendar = [];
  let presentDays = 0;
  let absentDays = 0;
  let lateArrivals = 0;
  let halfDays = 0;
  let approvedLeaves = 0;
  let totalWorkingHours = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${monthStr}-${String(d).padStart(2, '0')}`;
    const dt = new Date(year, month - 1, d);
    const dayName = dayNames[dt.getDay()];

    const att = attMap.get(dateStr);
    const hol = holidayMap.get(dateStr);
    const onLeave = leaveRows.find((l) => dateStr >= l.start_date && dateStr <= l.end_date);

    let status = 'UPCOMING';
    if (att) {
      status = att.status;
      if (att.status === 'PRESENT') presentDays++;
      else if (att.status === 'LATE') {
        presentDays++;
        lateArrivals++;
      } else if (att.status === 'HALF_DAY') {
        halfDays++;
      } else if (att.status === 'ABSENT') {
        absentDays++;
      } else if (att.status === 'LEAVE') {
        approvedLeaves++;
      }
      totalWorkingHours += Number(att.working_hours || 0);
    } else if (hol) {
      status = 'HOLIDAY';
    } else if (onLeave) {
      status = 'LEAVE';
      approvedLeaves++;
    } else if (!workingDays.includes(dayName)) {
      status = 'WEEKLY_OFF';
    } else if (dateStr < todayStr || (dateStr === todayStr && nowMinutes >= reconMinutes)) {
      status = 'ABSENT';
      absentDays++;
    } else if (dateStr === todayStr) {
      status = 'PENDING';
    }

    calendar.push({
      date: dateStr,
      dayOfWeek: dayName,
      status,
      checkInTime: att?.check_in_time || null,
      checkOutTime: att?.check_out_time || null,
      workingHours: att ? Number(att.working_hours || 0) : 0,
      isLate: Boolean(att?.is_late),
      lateMinutes: att?.late_minutes || 0,
      holidayTitle: hol?.title || null,
      leaveType: onLeave?.leave_type_name || null,
      isTestRecord: Boolean(att?.is_test_record)
    });
  }

  return {
    month: monthStr,
    summary: {
      presentDays,
      absentDays,
      lateArrivals,
      halfDays,
      approvedLeaves,
      totalWorkingHours: Math.round(totalWorkingHours * 100) / 100
    },
    calendar
  };
}

// All employee routes require authenticated employee (or admin with employee_id)
router.use(requireAuth(['EMPLOYEE', 'ADMIN']));

router.get('/dashboard', (req, res) => {
  const employeeId = req.user.employee_id;
  if (!employeeId) {
    return res.status(400).json({ error: 'No employee profile linked to this account.' });
  }

  const today = getTodayDateStr();
  const monthStr = today.slice(0, 7);

  const settings = db.prepare('SELECT school_name, geofence_radius_m, max_gps_accuracy_m, require_location_verification, allow_test_gps_simulation FROM attendance_settings WHERE id = 1').get();
  const shift = getEmployeeShift(employeeId);
  const todayAttendance = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?').get(employeeId, today);
  const todayLocation = todayAttendance
    ? db.prepare('SELECT action_type, distance_meters, gps_accuracy_meters, verification_status, server_timestamp, is_simulated FROM attendance_location_verifications WHERE attendance_id = ? ORDER BY id DESC LIMIT 1').get(todayAttendance.id)
    : null;

  const monthly = computeMonthlySummary(employeeId, monthStr);

  const recentActivity = db.prepare(`
    SELECT attendance_date, check_in_time, check_out_time, status, working_hours, is_late, late_minutes, is_test_record
    FROM attendance
    WHERE employee_id = ?
    ORDER BY attendance_date DESC
    LIMIT 10
  `).all(employeeId);

  const notifications = db.prepare(`
    SELECT id, title, message, type, is_read, created_at
    FROM notifications
    WHERE credential_id = ?
    ORDER BY created_at DESC
    LIMIT 15
  `).all(req.user.id);

  const leaveTypes = db.prepare('SELECT * FROM leave_types WHERE is_active = 1').all();
  const currentYear = today.slice(0, 4);
  const usedLeaves = db.prepare(`
    SELECT leave_type_id, SUM(total_days) AS used
    FROM leave_requests
    WHERE employee_id = ? AND status = 'APPROVED' AND start_date LIKE ?
    GROUP BY leave_type_id
  `).all(employeeId, `${currentYear}-%`);
  const usedMap = new Map(usedLeaves.map((u) => [u.leave_type_id, u.used || 0]));

  const leaveBalances = leaveTypes.map((lt) => ({
    id: lt.id,
    name: lt.name,
    code: lt.code,
    annualQuota: lt.annual_quota,
    used: usedMap.get(lt.id) || 0,
    remaining: Math.max(0, lt.annual_quota - (usedMap.get(lt.id) || 0))
  }));

  res.json({
    today,
    settings: {
      schoolName: settings.school_name,
      geofenceRadiusMeters: settings.geofence_radius_m,
      maxGpsAccuracyMeters: settings.max_gps_accuracy_m,
      requireLocationVerification: Boolean(settings.require_location_verification),
      allowTestGpsSimulation: process.env.NODE_ENV !== 'production' && Boolean(settings.allow_test_gps_simulation)
    },
    shift,
    todayAttendance: todayAttendance || null,
    todayLocation: todayLocation || null,
    monthlySummary: monthly.summary,
    recentActivity,
    notifications,
    leaveBalances
  });
});

router.post('/attendance/check-in', attendanceLimiter, (req, res) => {
  const employeeId = req.user.employee_id;
  if (!employeeId) return res.status(400).json({ error: 'Employee profile required.' });

  const today = getTodayDateStr();
  const existing = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?').get(employeeId, today);
  if (existing && existing.check_in_time) {
    return res.status(409).json({ error: 'You have already checked in today.' });
  }

  const settings = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();
  const { lat, lng, accuracy, timestamp, isSimulated } = req.body || {};
  const allowSim = process.env.NODE_ENV !== 'production' && Boolean(settings.allow_test_gps_simulation);
  const simulatedFlag = Boolean(isSimulated && allowSim);

  const geoResult = evaluateGeofence({
    lat,
    lng,
    accuracy,
    clientTimestamp: timestamp,
    settings,
    isSimulated: simulatedFlag
  });

  // Always log location verification attempt
  const logVerification = (attendanceId = null) => {
    db.prepare(`
      INSERT INTO attendance_location_verifications (
        attendance_id, employee_id, action_type, submitted_lat, submitted_lng,
        school_lat, school_lng, distance_meters, gps_accuracy_meters,
        geofence_radius_meters, verification_status, suspicious_flags_json,
        client_timestamp, ip_address, user_agent, is_simulated
      ) VALUES (?, ?, 'CHECK_IN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      attendanceId,
      employeeId,
      Number.isFinite(Number(lat)) ? Number(lat) : null,
      Number.isFinite(Number(lng)) ? Number(lng) : null,
      settings.school_lat,
      settings.school_lng,
      geoResult.distanceMeters,
      geoResult.accuracyMeters,
      settings.geofence_radius_m,
      geoResult.status,
      JSON.stringify(geoResult.suspiciousFlags),
      timestamp || null,
      req.ip,
      req.headers['user-agent'] || null,
      simulatedFlag ? 1 : 0
    );
  };

  if (!geoResult.allowed) {
    logVerification(null);
    return res.status(403).json({
      error: geoResult.message,
      verificationStatus: geoResult.status,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      geofenceRadiusMeters: settings.geofence_radius_m
    });
  }

  const now = new Date();
  const checkInTime = getTimeStr(now);
  const shift = getEmployeeShift(employeeId);

  const expectedMin = parseHHMMToMinutes(shift.expected_checkin) + Number(shift.grace_period_minutes || 0);
  const currentMin = now.getHours() * 60 + now.getMinutes();
  const isLate = currentMin > expectedMin ? 1 : 0;
  const lateMinutes = isLate ? currentMin - parseHHMMToMinutes(shift.expected_checkin) : 0;
  const status = isLate ? 'LATE' : 'PRESENT';

  const attendanceRecord = runTransaction(() => {
    const info = db.prepare(`
      INSERT INTO attendance (
        employee_id, attendance_date, check_in_time, status, is_late, late_minutes, is_test_record
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(employeeId, today, checkInTime, status, isLate, lateMinutes, simulatedFlag ? 1 : 0);

    const attId = Number(info.lastInsertRowid);
    logVerification(attId);
    return db.prepare('SELECT * FROM attendance WHERE id = ?').get(attId);
  });

  res.status(201).json({
    message: isLate
      ? `Checked in at ${checkInTime} (Late by ${lateMinutes} min).`
      : `Checked in successfully at ${checkInTime}.`,
    attendance: attendanceRecord,
    verification: {
      status: geoResult.status,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      isSimulated: simulatedFlag
    }
  });
});

router.post('/attendance/check-out', attendanceLimiter, (req, res) => {
  const employeeId = req.user.employee_id;
  if (!employeeId) return res.status(400).json({ error: 'Employee profile required.' });

  const today = getTodayDateStr();
  const existing = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?').get(employeeId, today);

  if (!existing || !existing.check_in_time) {
    return res.status(400).json({ error: 'Check-In is required before Check-Out.' });
  }
  if (existing.check_out_time || existing.is_locked) {
    return res.status(409).json({ error: 'Attendance is already checked out and locked for today.' });
  }

  const settings = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();
  const { lat, lng, accuracy, timestamp, isSimulated } = req.body || {};
  const allowSim = process.env.NODE_ENV !== 'production' && Boolean(settings.allow_test_gps_simulation);
  const simulatedFlag = Boolean(isSimulated && allowSim);

  const geoResult = evaluateGeofence({
    lat,
    lng,
    accuracy,
    clientTimestamp: timestamp,
    settings,
    isSimulated: simulatedFlag
  });

  const logVerification = () => {
    db.prepare(`
      INSERT INTO attendance_location_verifications (
        attendance_id, employee_id, action_type, submitted_lat, submitted_lng,
        school_lat, school_lng, distance_meters, gps_accuracy_meters,
        geofence_radius_meters, verification_status, suspicious_flags_json,
        client_timestamp, ip_address, user_agent, is_simulated
      ) VALUES (?, ?, 'CHECK_OUT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      existing.id,
      employeeId,
      Number.isFinite(Number(lat)) ? Number(lat) : null,
      Number.isFinite(Number(lng)) ? Number(lng) : null,
      settings.school_lat,
      settings.school_lng,
      geoResult.distanceMeters,
      geoResult.accuracyMeters,
      settings.geofence_radius_m,
      geoResult.status,
      JSON.stringify(geoResult.suspiciousFlags),
      timestamp || null,
      req.ip,
      req.headers['user-agent'] || null,
      simulatedFlag ? 1 : 0
    );
  };

  if (!geoResult.allowed) {
    logVerification();
    return res.status(403).json({
      error: geoResult.message,
      verificationStatus: geoResult.status,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      geofenceRadiusMeters: settings.geofence_radius_m
    });
  }

  const now = new Date();
  const checkOutTime = getTimeStr(now);

  // Calculate working hours
  const [inH, inM, inS] = existing.check_in_time.split(':').map(Number);
  const inDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), inH, inM, inS || 0);
  const diffHours = Math.max(0, (now.getTime() - inDate.getTime()) / (1000 * 60 * 60));
  const workingHours = Math.round(diffHours * 100) / 100;

  const shift = getEmployeeShift(employeeId);
  let finalStatus = existing.status;
  if (workingHours < Number(shift.half_day_hours || 3.5)) {
    finalStatus = 'HALF_DAY';
  }

  const updated = runTransaction(() => {
    db.prepare(`
      UPDATE attendance
      SET check_out_time = ?, working_hours = ?, status = ?, is_locked = 1, updated_at = datetime('now')
      WHERE id = ?
    `).run(checkOutTime, workingHours, finalStatus, existing.id);

    logVerification();
    return db.prepare('SELECT * FROM attendance WHERE id = ?').get(existing.id);
  });

  res.json({
    message: `Checked out at ${checkOutTime}. Total working hours: ${workingHours} hrs.`,
    attendance: updated,
    verification: {
      status: geoResult.status,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      isSimulated: simulatedFlag
    }
  });
});

router.post('/attendance/location-denied', attendanceLimiter, (req, res) => {
  const employeeId = req.user.employee_id;
  if (!employeeId) return res.status(400).json({ error: 'Employee profile required.' });
  const settings = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();
  const { actionType } = req.body || {};

  db.prepare(`
    INSERT INTO attendance_location_verifications (
      employee_id, action_type, school_lat, school_lng, geofence_radius_meters,
      verification_status, suspicious_flags_json, ip_address, user_agent
    ) VALUES (?, ?, ?, ?, ?, 'PERMISSION_DENIED', '["BROWSER_PERMISSION_DENIED"]', ?, ?)
  `).run(
    employeeId,
    actionType === 'CHECK_OUT' ? 'CHECK_OUT' : 'CHECK_IN',
    settings.school_lat,
    settings.school_lng,
    settings.geofence_radius_m,
    req.ip,
    req.headers['user-agent'] || null
  );

  res.json({ recorded: true });
});

router.get('/attendance/history', (req, res) => {
  const employeeId = req.user.employee_id;
  if (!employeeId) return res.status(400).json({ error: 'Employee profile required.' });

  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : getTodayDateStr().slice(0, 7);
  const data = computeMonthlySummary(employeeId, month);
  res.json(data);
});

router.get('/corrections', (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM attendance_correction_requests
    WHERE employee_id = ?
    ORDER BY created_at DESC
    LIMIT 50
  `).all(req.user.employee_id);
  res.json({ corrections: rows });
});

router.post('/corrections', (req, res) => {
  const employeeId = req.user.employee_id;
  const { attendanceDate, requestedCheckin, requestedCheckout, reason } = req.body || {};
  if (!attendanceDate || !/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) {
    return res.status(400).json({ error: 'Valid attendance date (YYYY-MM-DD) is required.' });
  }
  if (!reason || String(reason).trim().length < 5) {
    return res.status(400).json({ error: 'Please provide a clear reason (at least 5 characters).' });
  }

  const att = db.prepare('SELECT id FROM attendance WHERE employee_id = ? AND attendance_date = ?').get(employeeId, attendanceDate);
  const info = db.prepare(`
    INSERT INTO attendance_correction_requests (
      employee_id, attendance_id, attendance_date, requested_checkin, requested_checkout, reason
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(employeeId, att ? att.id : null, attendanceDate, requestedCheckin || null, requestedCheckout || null, String(reason).trim());

  res.status(201).json({
    message: 'Attendance correction request submitted for Admin review.',
    id: Number(info.lastInsertRowid)
  });
});

router.get('/leaves', (req, res) => {
  const leaveTypes = db.prepare('SELECT * FROM leave_types WHERE is_active = 1').all();
  const requests = db.prepare(`
    SELECT lr.*, lt.name AS leave_type_name, lt.code AS leave_type_code
    FROM leave_requests lr
    JOIN leave_types lt ON lt.id = lr.leave_type_id
    WHERE lr.employee_id = ?
    ORDER BY lr.created_at DESC
  `).all(req.user.employee_id);
  res.json({ leaveTypes, requests });
});

router.post('/leaves', (req, res) => {
  const employeeId = req.user.employee_id;
  const { leaveTypeId, startDate, endDate, reason } = req.body || {};
  if (!leaveTypeId || !startDate || !endDate || !reason) {
    return res.status(400).json({ error: 'Leave type, start date, end date, and reason are required.' });
  }
  if (endDate < startDate) {
    return res.status(400).json({ error: 'End date cannot be before start date.' });
  }

  const sDate = new Date(startDate);
  const eDate = new Date(endDate);
  const totalDays = Math.floor((eDate - sDate) / (1000 * 60 * 60 * 24)) + 1;

  const info = db.prepare(`
    INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, total_days, reason)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(employeeId, Number(leaveTypeId), startDate, endDate, totalDays, String(reason).trim());

  res.status(201).json({
    message: 'Leave request submitted successfully.',
    id: Number(info.lastInsertRowid)
  });
});

router.post('/leaves/:id/cancel', (req, res) => {
  const employeeId = req.user.employee_id;
  const leave = db.prepare('SELECT * FROM leave_requests WHERE id = ? AND employee_id = ?').get(req.params.id, employeeId);
  if (!leave) return res.status(404).json({ error: 'Leave request not found.' });
  if (leave.status !== 'PENDING') {
    return res.status(400).json({ error: 'Only pending leave requests can be cancelled.' });
  }
  db.prepare("UPDATE leave_requests SET status = 'CANCELLED' WHERE id = ?").run(leave.id);
  res.json({ message: 'Leave request cancelled.' });
});

router.patch('/profile', (req, res) => {
  const employeeId = req.user.employee_id;
  const { email, altContact, bloodGroup, qualification } = req.body || {};

  db.prepare(`
    UPDATE employees
    SET email = COALESCE(?, email),
        alt_contact = COALESCE(?, alt_contact),
        blood_group = COALESCE(?, blood_group),
        qualification = COALESCE(?, qualification),
        updated_at = datetime('now')
    WHERE id = ?
  `).run(
    email !== undefined ? String(email).trim() : null,
    altContact !== undefined ? String(altContact).trim() : null,
    bloodGroup !== undefined ? String(bloodGroup).trim() : null,
    qualification !== undefined ? String(qualification).trim() : null,
    employeeId
  );

  res.json({ message: 'Profile updated successfully.' });
});

router.post('/notifications/read', (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE credential_id = ?').run(req.user.id);
  res.json({ success: true });
});

module.exports = router;

const express = require('express');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { db, runTransaction } = require('../db/database');
const { requireAuth, generateTempPassword, logAudit } = require('../utils/auth');
const { importEmployeesFromExcel } = require('../services/excelImport');

const router = express.Router();

// All Admin routes strictly require ADMIN role
router.use(requireAuth(['ADMIN']));

function getTodayDateStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function calcWorkingHours(dateStr, checkIn, checkOut) {
  if (!checkIn || !checkOut) return 0;
  const [h1, m1, s1] = checkIn.split(':').map(Number);
  const [h2, m2, s2] = checkOut.split(':').map(Number);
  const d1 = new Date(2000, 0, 1, h1 || 0, m1 || 0, s1 || 0);
  let d2 = new Date(2000, 0, 1, h2 || 0, m2 || 0, s2 || 0);
  if (d2 < d1) d2 = new Date(2000, 0, 2, h2 || 0, m2 || 0, s2 || 0); // overnight shift support
  return Math.round(((d2 - d1) / (1000 * 60 * 60)) * 100) / 100;
}

router.get('/lookups', (req, res) => {
  const departments = db.prepare('SELECT * FROM departments WHERE is_active = 1 ORDER BY name').all();
  const designations = db.prepare('SELECT * FROM designations WHERE is_active = 1 ORDER BY name').all();
  const shifts = db.prepare('SELECT * FROM shifts ORDER BY is_default DESC, name').all();
  const leaveTypes = db.prepare('SELECT * FROM leave_types ORDER BY name').all();
  res.json({ departments, designations, shifts, leaveTypes });
});

router.get('/dashboard', (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : getTodayDateStr();
  const settings = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();

  const totalActive = db.prepare("SELECT COUNT(*) AS cnt FROM employees WHERE is_deleted = 0 AND employment_status = 'active'").get().cnt;
  const presentToday = db.prepare("SELECT COUNT(*) AS cnt FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.attendance_date = ? AND a.status IN ('PRESENT', 'LATE', 'HALF_DAY') AND e.is_deleted = 0").get(date).cnt;
  const lateToday = db.prepare("SELECT COUNT(*) AS cnt FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.attendance_date = ? AND a.is_late = 1 AND e.is_deleted = 0").get(date).cnt;
  const checkedInNow = db.prepare("SELECT COUNT(*) AS cnt FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.attendance_date = ? AND a.check_in_time IS NOT NULL AND a.check_out_time IS NULL AND e.is_deleted = 0").get(date).cnt;
  const onLeaveToday = db.prepare(`
    SELECT COUNT(DISTINCT lr.employee_id) AS cnt
    FROM leave_requests lr
    JOIN employees e ON e.id = lr.employee_id
    WHERE lr.status = 'APPROVED' AND ? BETWEEN lr.start_date AND lr.end_date AND e.is_deleted = 0 AND e.employment_status = 'active'
  `).get(date).cnt;
  const absentMarked = db.prepare("SELECT COUNT(*) AS cnt FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.attendance_date = ? AND a.status = 'ABSENT' AND e.is_deleted = 0").get(date).cnt;

  const now = new Date();
  const todayStr = getTodayDateStr();
  const [rH, rM] = (settings.reconciliation_time || '18:00').split(':').map(Number);
  const pastRecon = date < todayStr || (date === todayStr && (now.getHours() * 60 + now.getMinutes()) >= (rH * 60 + rM));

  const accounted = presentToday + onLeaveToday + absentMarked;
  const pendingCount = pastRecon ? 0 : Math.max(0, totalActive - accounted);
  const absentToday = pastRecon ? Math.max(absentMarked, totalActive - presentToday - onLeaveToday) : absentMarked;

  const pendingCorrections = db.prepare("SELECT COUNT(*) AS cnt FROM attendance_correction_requests WHERE status = 'PENDING'").get().cnt;
  const pendingLeaves = db.prepare("SELECT COUNT(*) AS cnt FROM leave_requests WHERE status = 'PENDING'").get().cnt;

  res.json({
    date,
    stats: {
      totalEmployees: totalActive,
      presentToday,
      absentToday,
      lateArrivals: lateToday,
      onLeave: onLeaveToday,
      attendancePending: pendingCount,
      currentlyCheckedIn: checkedInNow,
      pendingCorrections,
      pendingLeaves
    }
  });
});

router.get('/attendance/live', (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : getTodayDateStr();
  const search = String(req.query.search || '').trim();
  const departmentId = req.query.departmentId ? Number(req.query.departmentId) : null;
  const designationId = req.query.designationId ? Number(req.query.designationId) : null;
  const statusFilter = String(req.query.status || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 20)));
  const offset = (page - 1) * pageSize;

  const where = ["e.is_deleted = 0", "e.employment_status = 'active'"];
  const params = [date, date];

  if (search) {
    where.push('(LOWER(e.full_name) LIKE LOWER(?) OR LOWER(e.employee_code) LIKE LOWER(?))');
    params.push(`%${search}%`, `%${search}%`);
  }
  if (departmentId) {
    where.push('e.department_id = ?');
    params.push(departmentId);
  }
  if (designationId) {
    where.push('e.designation_id = ?');
    params.push(designationId);
  }

  const baseQuery = `
    SELECT e.id AS employee_id, e.employee_code, e.full_name,
           d.name AS department_name, g.name AS designation_name,
           a.id AS attendance_id, a.check_in_time, a.check_out_time, a.working_hours,
           a.is_late, a.late_minutes, a.is_test_record,
           COALESCE(a.status,
             CASE WHEN lr.id IS NOT NULL THEN 'LEAVE' ELSE 'PENDING' END
           ) AS status,
           (SELECT lv.distance_meters FROM attendance_location_verifications lv WHERE lv.attendance_id = a.id AND lv.action_type = 'CHECK_IN' LIMIT 1) AS checkin_distance_m,
           (SELECT lv.verification_status FROM attendance_location_verifications lv WHERE lv.attendance_id = a.id AND lv.action_type = 'CHECK_IN' LIMIT 1) AS location_status
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN designations g ON g.id = e.designation_id
    LEFT JOIN attendance a ON a.employee_id = e.id AND a.attendance_date = ?
    LEFT JOIN leave_requests lr ON lr.employee_id = e.id AND lr.status = 'APPROVED' AND ? BETWEEN lr.start_date AND lr.end_date
    WHERE ${where.join(' AND ')}
  `;

  let wrapped = `SELECT * FROM (${baseQuery}) t`;
  const outerParams = [...params];
  if (statusFilter) {
    wrapped += ' WHERE t.status = ?';
    outerParams.push(statusFilter);
  }

  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM (${wrapped}) c`).get(...outerParams).cnt;
  const rows = db.prepare(`${wrapped} ORDER BY t.check_in_time DESC, t.full_name ASC LIMIT ? OFFSET ?`).all(...outerParams, pageSize, offset);

  res.json({ date, total, page, pageSize, rows });
});

// Employee Management
router.get('/employees', (req, res) => {
  const search = String(req.query.search || '').trim();
  const departmentId = req.query.departmentId ? Number(req.query.departmentId) : null;
  const status = String(req.query.status || '').trim();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize || 25)));
  const offset = (page - 1) * pageSize;

  const where = ['e.is_deleted = 0'];
  const params = [];

  if (search) {
    where.push('(LOWER(e.full_name) LIKE LOWER(?) OR LOWER(e.employee_code) LIKE LOWER(?) OR e.reg_no LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (departmentId) {
    where.push('e.department_id = ?');
    params.push(departmentId);
  }
  if (status) {
    where.push('e.employment_status = ?');
    params.push(status);
  }

  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS cnt FROM employees e WHERE ${whereSql}`).get(...params).cnt;
  const rows = db.prepare(`
    SELECT e.id, e.employee_code, e.full_name, e.group_name, e.reg_no, e.alt_contact, e.email,
           e.gender, e.joining_date, e.employment_status, e.qualification, e.blood_group,
           d.id AS department_id, d.name AS department_name,
           g.id AS designation_id, g.name AS designation_name,
           c.username, c.must_change_password, c.is_active AS account_active, c.last_login_at
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN designations g ON g.id = e.designation_id
    LEFT JOIN employee_credentials c ON c.employee_id = e.id
    WHERE ${whereSql}
    ORDER BY e.employment_status ASC, e.full_name ASC
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, offset);

  res.json({ total, page, pageSize, rows });
});

router.get('/employees/:id', (req, res) => {
  const emp = db.prepare(`
    SELECT e.*, d.name AS department_name, g.name AS designation_name, s.name AS shift_name,
           c.username, c.role, c.must_change_password, c.is_active AS account_active, c.last_login_at
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN designations g ON g.id = e.designation_id
    LEFT JOIN shifts s ON s.id = e.shift_id
    LEFT JOIN employee_credentials c ON c.employee_id = e.id
    WHERE e.id = ? AND e.is_deleted = 0
  `).get(req.params.id);

  if (!emp) return res.status(404).json({ error: 'Employee not found.' });

  const attendanceHistory = db.prepare(`
    SELECT * FROM attendance WHERE employee_id = ? ORDER BY attendance_date DESC LIMIT 60
  `).all(emp.id);

  const leaveHistory = db.prepare(`
    SELECT lr.*, lt.name AS leave_type_name FROM leave_requests lr
    JOIN leave_types lt ON lt.id = lr.leave_type_id
    WHERE lr.employee_id = ? ORDER BY lr.created_at DESC LIMIT 30
  `).all(emp.id);

  const corrections = db.prepare(`
    SELECT * FROM attendance_correction_requests WHERE employee_id = ? ORDER BY created_at DESC LIMIT 30
  `).all(emp.id);

  res.json({ employee: emp, attendanceHistory, leaveHistory, corrections });
});

router.post('/employees', (req, res) => {
  const { fullName, employeeCode, departmentId, designationId, shiftId, regNo, altContact, email, gender, dob, joiningDate } = req.body || {};
  if (!fullName || !employeeCode) {
    return res.status(400).json({ error: 'Full name and Employee ID are required.' });
  }

  const cleanCode = String(employeeCode).trim();
  const exists = db.prepare('SELECT id FROM employees WHERE employee_code = ?').get(cleanCode);
  if (exists) return res.status(409).json({ error: 'Employee ID already exists.' });

  const tempPassword = generateTempPassword(10);
  const hash = bcrypt.hashSync(tempPassword, 10);

  const created = runTransaction(() => {
    const info = db.prepare(`
      INSERT INTO employees (
        employee_code, full_name, department_id, designation_id, shift_id,
        reg_no, alt_contact, email, gender, dob, joining_date, employment_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
    `).run(
      cleanCode, String(fullName).trim(), departmentId || null, designationId || null, shiftId || null,
      regNo || null, altContact || null, email || null, gender || null, dob || null, joiningDate || null
    );
    const empId = Number(info.lastInsertRowid);

    db.prepare(`
      INSERT INTO employee_credentials (employee_id, username, password_hash, role, must_change_password, is_active)
      VALUES (?, ?, ?, 'EMPLOYEE', 1, 1)
    `).run(empId, cleanCode, hash);

    logAudit({
      adminCredentialId: req.user.id,
      employeeId: empId,
      action: 'CREATE_EMPLOYEE',
      entityType: 'employees',
      entityId: empId,
      updatedValue: { employeeCode: cleanCode, fullName },
      ipAddress: req.ip
    });

    return empId;
  });

  res.status(201).json({
    message: 'Employee created successfully.',
    employeeId: created,
    username: cleanCode,
    tempPassword
  });
});

router.patch('/employees/:id', (req, res) => {
  const emp = db.prepare('SELECT * FROM employees WHERE id = ? AND is_deleted = 0').get(req.params.id);
  if (!emp) return res.status(404).json({ error: 'Employee not found.' });

  const { fullName, departmentId, designationId, shiftId, regNo, altContact, email, gender, joiningDate, employmentStatus } = req.body || {};

  db.prepare(`
    UPDATE employees
    SET full_name = COALESCE(?, full_name),
        department_id = COALESCE(?, department_id),
        designation_id = COALESCE(?, designation_id),
        shift_id = COALESCE(?, shift_id),
        reg_no = COALESCE(?, reg_no),
        alt_contact = COALESCE(?, alt_contact),
        email = COALESCE(?, email),
        gender = COALESCE(?, gender),
        joining_date = COALESCE(?, joining_date),
        employment_status = COALESCE(?, employment_status),
        updated_at = datetime('now')
    WHERE id = ?
  `).run(
    fullName || null,
    departmentId || null,
    designationId || null,
    shiftId || null,
    regNo || null,
    altContact || null,
    email || null,
    gender || null,
    joiningDate || null,
    employmentStatus || null,
    emp.id
  );

  if (employmentStatus) {
    db.prepare('UPDATE employee_credentials SET is_active = ? WHERE employee_id = ?')
      .run(employmentStatus === 'active' ? 1 : 0, emp.id);
  }

  logAudit({
    adminCredentialId: req.user.id,
    employeeId: emp.id,
    action: 'UPDATE_EMPLOYEE',
    entityType: 'employees',
    entityId: emp.id,
    previousValue: { fullName: emp.full_name, departmentId: emp.department_id, designationId: emp.designation_id, employmentStatus: emp.employment_status },
    updatedValue: req.body,
    ipAddress: req.ip
  });

  res.json({ message: 'Employee updated successfully.' });
});

router.post('/employees/:id/reset-password', (req, res) => {
  const emp = db.prepare('SELECT id, employee_code, full_name FROM employees WHERE id = ?').get(req.params.id);
  if (!emp) return res.status(404).json({ error: 'Employee not found.' });

  const tempPassword = generateTempPassword(10);
  const hash = bcrypt.hashSync(tempPassword, 10);

  db.prepare(`
    UPDATE employee_credentials
    SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = datetime('now')
    WHERE employee_id = ?
  `).run(hash, emp.id);

  logAudit({
    adminCredentialId: req.user.id,
    employeeId: emp.id,
    action: 'RESET_PASSWORD',
    entityType: 'employee_credentials',
    entityId: emp.id,
    reason: 'Admin password reset',
    ipAddress: req.ip
  });

  res.json({
    message: `Password reset for ${emp.full_name}.`,
    username: emp.employee_code,
    tempPassword
  });
});

router.post('/employees/import-excel', (req, res) => {
  const { fileName, base64Data, overwriteExisting } = req.body || {};
  if (!base64Data || !fileName) {
    return res.status(400).json({ error: 'Excel file name and base64Data are required.' });
  }
  const tmpDir = path.join(__dirname, '..', 'data', 'uploads');
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  const safeName = `${Date.now()}-${path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const fullPath = path.join(tmpDir, safeName);

  try {
    fs.writeFileSync(fullPath, Buffer.from(base64Data, 'base64'));
    const summary = importEmployeesFromExcel(fullPath, {
      importedBy: req.user.username,
      overwriteExisting: Boolean(overwriteExisting)
    });
    // Never expose devCredentials in production response
    if (process.env.NODE_ENV === 'production') {
      delete summary.devCredentials;
    }
    res.json({ message: 'Excel import completed.', summary });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/dev-credentials', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Credential export is disabled in production.' });
  }
  const devCredPath = path.join(__dirname, '..', 'data', 'dev-credentials.json');
  if (!fs.existsSync(devCredPath)) {
    return res.json({ credentials: [] });
  }
  const data = JSON.parse(fs.readFileSync(devCredPath, 'utf8'));
  res.json({ credentials: data });
});

// Manual Attendance Add / Correction with Audit Trail
router.post('/attendance/manual', (req, res) => {
  const { employeeId, attendanceDate, checkInTime, checkOutTime, status, reason } = req.body || {};
  if (!employeeId || !attendanceDate || !status || !reason || String(reason).trim().length < 5) {
    return res.status(400).json({ error: 'Employee, date, status, and a mandatory reason (min 5 chars) are required.' });
  }

  const workingHours = calcWorkingHours(attendanceDate, checkInTime, checkOutTime);
  const existing = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?').get(employeeId, attendanceDate);

  runTransaction(() => {
    if (existing) {
      db.prepare(`
        UPDATE attendance
        SET check_in_time = ?, check_out_time = ?, status = ?, working_hours = ?,
            is_late = ?, notes = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        checkInTime || existing.check_in_time,
        checkOutTime || existing.check_out_time,
        status,
        workingHours || existing.working_hours,
        status === 'LATE' ? 1 : 0,
        reason,
        existing.id
      );

      logAudit({
        adminCredentialId: req.user.id,
        employeeId: Number(employeeId),
        action: 'MANUAL_ATTENDANCE_UPDATE',
        entityType: 'attendance',
        entityId: existing.id,
        previousValue: existing,
        updatedValue: { checkInTime, checkOutTime, status, workingHours },
        reason: String(reason).trim(),
        ipAddress: req.ip
      });
    } else {
      const info = db.prepare(`
        INSERT INTO attendance (
          employee_id, attendance_date, check_in_time, check_out_time, status, working_hours, is_late, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        employeeId, attendanceDate, checkInTime || null, checkOutTime || null,
        status, workingHours, status === 'LATE' ? 1 : 0, reason
      );

      logAudit({
        adminCredentialId: req.user.id,
        employeeId: Number(employeeId),
        action: 'MANUAL_ATTENDANCE_CREATE',
        entityType: 'attendance',
        entityId: Number(info.lastInsertRowid),
        previousValue: null,
        updatedValue: { attendanceDate, checkInTime, checkOutTime, status, workingHours },
        reason: String(reason).trim(),
        ipAddress: req.ip
      });
    }
  });

  res.json({ message: 'Attendance updated with audit trail.' });
});

// Location Verifications Review
router.get('/location-verifications', (req, res) => {
  const statusFilter = req.query.status || '';
  const where = statusFilter ? 'WHERE lv.verification_status = ?' : '';
  const params = statusFilter ? [statusFilter] : [];
  const rows = db.prepare(`
    SELECT lv.*, e.employee_code, e.full_name, d.name AS department_name
    FROM attendance_location_verifications lv
    JOIN employees e ON e.id = lv.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    ${where}
    ORDER BY lv.server_timestamp DESC
    LIMIT 100
  `).all(...params);
  res.json({ verifications: rows });
});

// Correction Requests Review
router.get('/corrections', (req, res) => {
  const status = req.query.status || '';
  const where = status ? 'WHERE cr.status = ?' : '';
  const params = status ? [status] : [];
  const rows = db.prepare(`
    SELECT cr.*, e.employee_code, e.full_name, d.name AS department_name
    FROM attendance_correction_requests cr
    JOIN employees e ON e.id = cr.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    ${where}
    ORDER BY cr.created_at DESC
    LIMIT 100
  `).all(...params);
  res.json({ corrections: rows });
});

router.post('/corrections/:id/review', (req, res) => {
  const { decision, reviewNotes } = req.body || {};
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    return res.status(400).json({ error: 'Decision must be APPROVED or REJECTED.' });
  }

  const cr = db.prepare('SELECT * FROM attendance_correction_requests WHERE id = ?').get(req.params.id);
  if (!cr) return res.status(404).json({ error: 'Correction request not found.' });
  if (cr.status !== 'PENDING') return res.status(400).json({ error: 'Request already reviewed.' });

  runTransaction(() => {
    db.prepare(`
      UPDATE attendance_correction_requests
      SET status = ?, reviewed_by = ?, review_notes = ?, reviewed_at = datetime('now')
      WHERE id = ?
    `).run(decision, req.user.id, reviewNotes || null, cr.id);

    if (decision === 'APPROVED') {
      const existingAtt = db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND attendance_date = ?').get(cr.employee_id, cr.attendance_date);
      const inTime = cr.requested_checkin || existingAtt?.check_in_time || null;
      const outTime = cr.requested_checkout || existingAtt?.check_out_time || null;
      const hours = calcWorkingHours(cr.attendance_date, inTime, outTime);

      if (existingAtt) {
        db.prepare(`
          UPDATE attendance
          SET check_in_time = ?, check_out_time = ?, working_hours = ?, status = 'PRESENT', is_locked = 1, updated_at = datetime('now')
          WHERE id = ?
        `).run(inTime, outTime, hours, existingAtt.id);
      } else {
        db.prepare(`
          INSERT INTO attendance (employee_id, attendance_date, check_in_time, check_out_time, status, working_hours, is_locked)
          VALUES (?, ?, ?, ?, 'PRESENT', ?, 1)
        `).run(cr.employee_id, cr.attendance_date, inTime, outTime, hours);
      }

      logAudit({
        adminCredentialId: req.user.id,
        employeeId: cr.employee_id,
        action: 'APPROVE_CORRECTION',
        entityType: 'attendance',
        entityId: existingAtt?.id || cr.attendance_date,
        previousValue: existingAtt || null,
        updatedValue: { inTime, outTime, hours },
        reason: cr.reason,
        ipAddress: req.ip
      });
    }

    const empCred = db.prepare('SELECT id FROM employee_credentials WHERE employee_id = ?').get(cr.employee_id);
    if (empCred) {
      db.prepare('INSERT INTO notifications (credential_id, title, message, type) VALUES (?, ?, ?, ?)')
        .run(empCred.id, `Correction Request ${decision}`, `Your attendance correction for ${cr.attendance_date} was ${decision.toLowerCase()}.`, decision === 'APPROVED' ? 'SUCCESS' : 'WARNING');
    }
  });

  res.json({ message: `Correction request ${decision.toLowerCase()}.` });
});

// Leave Requests Review
router.get('/leaves', (req, res) => {
  const status = req.query.status || '';
  const where = status ? 'WHERE lr.status = ?' : '';
  const params = status ? [status] : [];
  const rows = db.prepare(`
    SELECT lr.*, e.employee_code, e.full_name, d.name AS department_name, lt.name AS leave_type_name
    FROM leave_requests lr
    JOIN employees e ON e.id = lr.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    JOIN leave_types lt ON lt.id = lr.leave_type_id
    ${where}
    ORDER BY lr.created_at DESC
    LIMIT 100
  `).all(...params);
  res.json({ leaves: rows });
});

router.post('/leaves/:id/review', (req, res) => {
  const { decision, rejectionReason } = req.body || {};
  if (!['APPROVED', 'REJECTED'].includes(decision)) {
    return res.status(400).json({ error: 'Decision must be APPROVED or REJECTED.' });
  }
  if (decision === 'REJECTED' && !rejectionReason) {
    return res.status(400).json({ error: 'Rejection reason is required.' });
  }

  const lr = db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(req.params.id);
  if (!lr) return res.status(404).json({ error: 'Leave request not found.' });
  if (lr.status !== 'PENDING') return res.status(400).json({ error: 'Leave request already reviewed.' });

  runTransaction(() => {
    db.prepare(`
      UPDATE leave_requests
      SET status = ?, reviewed_by = ?, rejection_reason = ?, reviewed_at = datetime('now')
      WHERE id = ?
    `).run(decision, req.user.id, rejectionReason || null, lr.id);

    logAudit({
      adminCredentialId: req.user.id,
      employeeId: lr.employee_id,
      action: `LEAVE_${decision}`,
      entityType: 'leave_requests',
      entityId: lr.id,
      reason: rejectionReason || 'Approved by Admin',
      ipAddress: req.ip
    });

    const empCred = db.prepare('SELECT id FROM employee_credentials WHERE employee_id = ?').get(lr.employee_id);
    if (empCred) {
      db.prepare('INSERT INTO notifications (credential_id, title, message, type) VALUES (?, ?, ?, ?)')
        .run(empCred.id, `Leave Request ${decision}`, `Your leave (${lr.start_date} to ${lr.end_date}) was ${decision.toLowerCase()}.`, decision === 'APPROVED' ? 'SUCCESS' : 'WARNING');
    }
  });

  res.json({ message: `Leave request ${decision.toLowerCase()}.` });
});

// Settings, Shifts, Holidays, Leave Types
router.get('/settings', (req, res) => {
  const settings = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();
  const shifts = db.prepare('SELECT * FROM shifts').all();
  const holidays = db.prepare('SELECT * FROM holidays ORDER BY holiday_date ASC').all();
  const leaveTypes = db.prepare('SELECT * FROM leave_types ORDER BY name ASC').all();
  res.json({
    settings: {
      ...settings,
      working_days: JSON.parse(settings.working_days_json || '[]')
    },
    shifts,
    holidays,
    leaveTypes
  });
});

router.put('/settings', (req, res) => {
  const prev = db.prepare('SELECT * FROM attendance_settings WHERE id = 1').get();
  const {
    schoolName, schoolLat, schoolLng, geofenceRadiusM, maxGpsAccuracyM,
    workingDays, reconciliationTime, requireLocationVerification,
    allowTestGpsSimulation, locationRetentionDays
  } = req.body || {};

  db.prepare(`
    UPDATE attendance_settings
    SET school_name = COALESCE(?, school_name),
        school_lat = COALESCE(?, school_lat),
        school_lng = COALESCE(?, school_lng),
        geofence_radius_m = COALESCE(?, geofence_radius_m),
        max_gps_accuracy_m = COALESCE(?, max_gps_accuracy_m),
        working_days_json = COALESCE(?, working_days_json),
        reconciliation_time = COALESCE(?, reconciliation_time),
        require_location_verification = COALESCE(?, require_location_verification),
        allow_test_gps_simulation = COALESCE(?, allow_test_gps_simulation),
        location_retention_days = COALESCE(?, location_retention_days),
        updated_at = datetime('now')
    WHERE id = 1
  `).run(
    schoolName || null,
    schoolLat !== undefined ? Number(schoolLat) : null,
    schoolLng !== undefined ? Number(schoolLng) : null,
    geofenceRadiusM !== undefined ? Number(geofenceRadiusM) : null,
    maxGpsAccuracyM !== undefined ? Number(maxGpsAccuracyM) : null,
    Array.isArray(workingDays) ? JSON.stringify(workingDays) : null,
    reconciliationTime || null,
    requireLocationVerification !== undefined ? (requireLocationVerification ? 1 : 0) : null,
    allowTestGpsSimulation !== undefined ? (allowTestGpsSimulation ? 1 : 0) : null,
    locationRetentionDays !== undefined ? Number(locationRetentionDays) : null
  );

  logAudit({
    adminCredentialId: req.user.id,
    action: 'UPDATE_SETTINGS',
    entityType: 'attendance_settings',
    entityId: '1',
    previousValue: prev,
    updatedValue: req.body,
    ipAddress: req.ip
  });

  res.json({ message: 'Attendance & Geofence settings updated successfully.' });
});

router.put('/shifts/:id', (req, res) => {
  const { expectedCheckin, expectedCheckout, gracePeriodMinutes, lateThresholdMinutes, halfDayHours, minWorkingHours } = req.body || {};
  db.prepare(`
    UPDATE shifts
    SET expected_checkin = COALESCE(?, expected_checkin),
        expected_checkout = COALESCE(?, expected_checkout),
        grace_period_minutes = COALESCE(?, grace_period_minutes),
        late_threshold_minutes = COALESCE(?, late_threshold_minutes),
        half_day_hours = COALESCE(?, half_day_hours),
        min_working_hours = COALESCE(?, min_working_hours),
        updated_at = datetime('now')
    WHERE id = ?
  `).run(expectedCheckin || null, expectedCheckout || null, gracePeriodMinutes ?? null, lateThresholdMinutes ?? null, halfDayHours ?? null, minWorkingHours ?? null, req.params.id);

  res.json({ message: 'Shift timings updated.' });
});

router.post('/holidays', (req, res) => {
  const { title, holidayDate, holidayType, description } = req.body || {};
  if (!title || !holidayDate) return res.status(400).json({ error: 'Title and holidayDate are required.' });
  try {
    const info = db.prepare('INSERT INTO holidays (title, holiday_date, holiday_type, description) VALUES (?, ?, ?, ?)')
      .run(title, holidayDate, holidayType || 'PUBLIC', description || null);
    res.status(201).json({ id: Number(info.lastInsertRowid), message: 'Holiday added.' });
  } catch (err) {
    res.status(409).json({ error: 'Holiday on this date already exists.' });
  }
});

router.delete('/holidays/:id', (req, res) => {
  db.prepare('DELETE FROM holidays WHERE id = ?').run(req.params.id);
  res.json({ message: 'Holiday removed.' });
});

router.post('/leave-types', (req, res) => {
  const { name, code, annualQuota, isPaid } = req.body || {};
  if (!name || !code) return res.status(400).json({ error: 'Name and code are required.' });
  try {
    const info = db.prepare('INSERT INTO leave_types (name, code, annual_quota, is_paid) VALUES (?, ?, ?, ?)')
      .run(name, code.toUpperCase(), Number(annualQuota || 12), isPaid !== false ? 1 : 0);
    res.status(201).json({ id: Number(info.lastInsertRowid), message: 'Leave type created.' });
  } catch (err) {
    res.status(409).json({ error: 'Leave type already exists.' });
  }
});

router.get('/audit-logs', (req, res) => {
  const rows = db.prepare(`
    SELECT al.*, c.username AS admin_username, e.full_name AS employee_name, e.employee_code
    FROM audit_logs al
    LEFT JOIN employee_credentials c ON c.id = al.admin_credential_id
    LEFT JOIN employees e ON e.id = al.employee_id
    ORDER BY al.created_at DESC
    LIMIT 100
  `).all();
  res.json({ logs: rows });
});

module.exports = router;

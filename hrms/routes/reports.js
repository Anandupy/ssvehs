const express = require('express');
const XLSX = require('xlsx');
const PDFDocument = require('pdfkit');
const { db } = require('../db/database');
const { requireAuth } = require('../utils/auth');

const router = express.Router();
router.use(requireAuth(['ADMIN']));

function buildReportData({ type, startDate, endDate, departmentId, employeeId }) {
  const sDate = startDate || new Date().toISOString().slice(0, 10);
  const eDate = endDate || sDate;

  const deptFilter = departmentId ? 'AND e.department_id = ?' : '';
  const empFilter = employeeId ? 'AND e.id = ?' : '';
  const extraParams = [];
  if (departmentId) extraParams.push(Number(departmentId));
  if (employeeId) extraParams.push(Number(employeeId));

  switch (type) {
    case 'daily':
    case 'individual':
    case 'working_hours': {
      return db.prepare(`
        SELECT a.attendance_date AS Date, e.employee_code AS EmployeeID, e.full_name AS Name,
               d.name AS Department, g.name AS Designation,
               COALESCE(a.check_in_time, '-') AS CheckIn, COALESCE(a.check_out_time, '-') AS CheckOut,
               a.working_hours AS WorkingHours, a.status AS Status,
               CASE WHEN a.is_late = 1 THEN a.late_minutes || ' min' ELSE '0' END AS LateBy
        FROM attendance a
        JOIN employees e ON e.id = a.employee_id
        LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN designations g ON g.id = e.designation_id
        WHERE a.attendance_date BETWEEN ? AND ? ${deptFilter} ${empFilter}
        ORDER BY a.attendance_date DESC, e.full_name ASC
      `).all(sDate, eDate, ...extraParams);
    }

    case 'monthly': {
      return db.prepare(`
        SELECT e.employee_code AS EmployeeID, e.full_name AS Name, d.name AS Department, g.name AS Designation,
               SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS PresentDays,
               SUM(CASE WHEN a.is_late = 1 THEN 1 ELSE 0 END) AS LateArrivals,
               SUM(CASE WHEN a.status = 'HALF_DAY' THEN 1 ELSE 0 END) AS HalfDays,
               SUM(CASE WHEN a.status = 'ABSENT' THEN 1 ELSE 0 END) AS AbsentDays,
               ROUND(COALESCE(SUM(a.working_hours), 0), 2) AS TotalWorkingHours
        FROM employees e
        LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN designations g ON g.id = e.designation_id
        LEFT JOIN attendance a ON a.employee_id = e.id AND a.attendance_date BETWEEN ? AND ?
        WHERE e.is_deleted = 0 AND e.employment_status = 'active' ${deptFilter} ${empFilter}
        GROUP BY e.id
        ORDER BY e.full_name ASC
      `).all(sDate, eDate, ...extraParams);
    }

    case 'department': {
      return db.prepare(`
        SELECT COALESCE(d.name, 'Unassigned') AS Department,
               COUNT(DISTINCT e.id) AS TotalStaff,
               SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS PresentMarks,
               SUM(CASE WHEN a.is_late = 1 THEN 1 ELSE 0 END) AS LateMarks,
               SUM(CASE WHEN a.status = 'HALF_DAY' THEN 1 ELSE 0 END) AS HalfDayMarks,
               ROUND(COALESCE(SUM(a.working_hours), 0), 2) AS TotalHours
        FROM employees e
        LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN attendance a ON a.employee_id = e.id AND a.attendance_date BETWEEN ? AND ?
        WHERE e.is_deleted = 0 AND e.employment_status = 'active' ${deptFilter}
        GROUP BY d.id
        ORDER BY Department ASC
      `).all(sDate, eDate, ...(departmentId ? [Number(departmentId)] : []));
    }

    case 'late': {
      return db.prepare(`
        SELECT a.attendance_date AS Date, e.employee_code AS EmployeeID, e.full_name AS Name,
               d.name AS Department, a.check_in_time AS CheckIn, a.late_minutes AS LateMinutes
        FROM attendance a
        JOIN employees e ON e.id = a.employee_id
        LEFT JOIN departments d ON d.id = e.department_id
        WHERE a.is_late = 1 AND a.attendance_date BETWEEN ? AND ? ${deptFilter} ${empFilter}
        ORDER BY a.attendance_date DESC, a.late_minutes DESC
      `).all(sDate, eDate, ...extraParams);
    }

    case 'absentee': {
      return db.prepare(`
        SELECT e.employee_code AS EmployeeID, e.full_name AS Name, d.name AS Department, g.name AS Designation, e.reg_no AS Contact
        FROM employees e
        LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN designations g ON g.id = e.designation_id
        WHERE e.is_deleted = 0 AND e.employment_status = 'active' ${deptFilter} ${empFilter}
          AND NOT EXISTS (
            SELECT 1 FROM attendance a WHERE a.employee_id = e.id AND a.attendance_date BETWEEN ? AND ? AND a.status IN ('PRESENT','LATE','HALF_DAY','LEAVE')
          )
          AND NOT EXISTS (
            SELECT 1 FROM leave_requests lr WHERE lr.employee_id = e.id AND lr.status = 'APPROVED' AND lr.start_date <= ? AND lr.end_date >= ?
          )
        ORDER BY e.full_name ASC
      `).all(...extraParams, sDate, eDate, eDate, sDate);
    }

    case 'leave': {
      return db.prepare(`
        SELECT e.employee_code AS EmployeeID, e.full_name AS Name, d.name AS Department,
               lt.name AS LeaveType, lr.start_date AS StartDate, lr.end_date AS EndDate,
               lr.total_days AS Days, lr.status AS Status, lr.reason AS Reason
        FROM leave_requests lr
        JOIN employees e ON e.id = lr.employee_id
        LEFT JOIN departments d ON d.id = e.department_id
        JOIN leave_types lt ON lt.id = lr.leave_type_id
        WHERE lr.start_date <= ? AND lr.end_date >= ? ${deptFilter} ${empFilter}
        ORDER BY lr.created_at DESC
      `).all(eDate, sDate, ...extraParams);
    }

    case 'corrections': {
      return db.prepare(`
        SELECT cr.attendance_date AS Date, e.employee_code AS EmployeeID, e.full_name AS Name,
               cr.requested_checkin AS RequestedIn, cr.requested_checkout AS RequestedOut,
               cr.reason AS Reason, cr.status AS Status, cr.created_at AS SubmittedAt
        FROM attendance_correction_requests cr
        JOIN employees e ON e.id = cr.employee_id
        WHERE cr.attendance_date BETWEEN ? AND ? ${deptFilter} ${empFilter}
        ORDER BY cr.created_at DESC
      `).all(sDate, eDate, ...extraParams);
    }

    case 'location': {
      return db.prepare(`
        SELECT lv.server_timestamp AS Timestamp, e.employee_code AS EmployeeID, e.full_name AS Name,
               lv.action_type AS Action, lv.distance_meters AS DistanceM, lv.gps_accuracy_meters AS AccuracyM,
               lv.verification_status AS VerificationStatus, lv.is_simulated AS Simulated
        FROM attendance_location_verifications lv
        JOIN employees e ON e.id = lv.employee_id
        WHERE date(lv.server_timestamp) BETWEEN ? AND ? ${deptFilter} ${empFilter}
        ORDER BY lv.server_timestamp DESC
      `).all(sDate, eDate, ...extraParams);
    }

    default:
      return [];
  }
}

router.get('/', (req, res) => {
  const { type = 'daily', startDate, endDate, departmentId, employeeId, format = 'json' } = req.query;
  const rows = buildReportData({ type, startDate, endDate, departmentId, employeeId });

  if (format === 'json') {
    return res.json({ type, count: rows.length, rows });
  }

  const filenameBase = `ssvehs-${type}-report-${startDate || 'all'}`;

  if (format === 'xlsx') {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Message: 'No records found for selected filters' }]);
    XLSX.utils.book_append_sheet(wb, ws, 'Report');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xlsx"`);
    return res.send(buf);
  }

  if (format === 'csv') {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Message: 'No records found' }]);
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
    return res.send(csv);
  }

  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.pdf"`);
    const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
    doc.pipe(res);

    doc.fontSize(16).text('Shree Siddhi Vinayagar English High School — HRMS Report', { align: 'left' });
    doc.fontSize(10).fillColor('#555').text(`Report Type: ${type.toUpperCase()} | Range: ${startDate || 'Today'} to ${endDate || 'Today'} | Records: ${rows.length}`);
    doc.moveDown();

    if (rows.length === 0) {
      doc.fontSize(11).fillColor('#000').text('No records found for the selected criteria.');
    } else {
      const headers = Object.keys(rows[0]);
      doc.fontSize(8).fillColor('#000');
      doc.text(headers.join('  |  '), { underline: true });
      doc.moveDown(0.4);
      rows.slice(0, 200).forEach((row) => {
        const line = headers.map((h) => String(row[h] ?? '-')).join('  |  ');
        doc.text(line);
      });
    }
    doc.end();
    return;
  }

  res.status(400).json({ error: 'Unsupported export format.' });
});

module.exports = router;

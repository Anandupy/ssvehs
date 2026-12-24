const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { db } = require('../db/database');
const { signToken, setAuthCookie, clearAuthCookie, requireAuth, logAudit } = require('../utils/auth');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again in 15 minutes.' }
});

router.post('/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Employee ID / Username and password are required.' });
  }

  const cleanUser = String(username).trim();
  const cred = db.prepare(`
    SELECT c.*, e.full_name, e.employee_code, e.employment_status, e.is_deleted,
           d.name AS department_name, g.name AS designation_name
    FROM employee_credentials c
    LEFT JOIN employees e ON e.id = c.employee_id
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN designations g ON g.id = e.designation_id
    WHERE LOWER(c.username) = LOWER(?)
  `).get(cleanUser);

  if (!cred) {
    return res.status(401).json({ error: 'Invalid credentials.' });
  }

  if (cred.locked_until && new Date(cred.locked_until) > new Date()) {
    return res.status(423).json({ error: 'Account temporarily locked due to multiple failed attempts. Contact Admin.' });
  }

  if (!cred.is_active || (cred.employee_id && (cred.is_deleted || cred.employment_status !== 'active'))) {
    return res.status(403).json({ error: 'This account is inactive or deactivated. Contact Admin.' });
  }

  const valid = bcrypt.compareSync(String(password), cred.password_hash);
  if (!valid) {
    const attempts = (cred.failed_attempts || 0) + 1;
    const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    db.prepare('UPDATE employee_credentials SET failed_attempts = ?, locked_until = ?, updated_at = datetime(\'now\') WHERE id = ?')
      .run(attempts, lockedUntil, cred.id);
    return res.status(401).json({ error: 'Invalid credentials.' });
  }

  db.prepare('UPDATE employee_credentials SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime(\'now\'), updated_at = datetime(\'now\') WHERE id = ?')
    .run(cred.id);

  const token = signToken({
    credentialId: cred.id,
    employeeId: cred.employee_id,
    role: cred.role
  });
  setAuthCookie(res, token);

  logAudit({
    adminCredentialId: cred.role === 'ADMIN' ? cred.id : null,
    employeeId: cred.employee_id,
    action: 'LOGIN',
    entityType: 'employee_credentials',
    entityId: cred.id,
    ipAddress: req.ip
  });

  res.json({
    user: {
      credentialId: cred.id,
      employeeId: cred.employee_id,
      username: cred.username,
      role: cred.role,
      fullName: cred.full_name || process.env.ADMIN_NAME || 'System Administrator',
      employeeCode: cred.employee_code || cred.username,
      department: cred.department_name || (cred.role === 'ADMIN' ? 'Administration' : null),
      designation: cred.designation_name || (cred.role === 'ADMIN' ? 'System Admin' : null),
      mustChangePassword: Boolean(cred.must_change_password)
    }
  });
});

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ message: 'Logged out successfully.' });
});

router.get('/me', requireAuth(), (req, res) => {
  const emp = req.user.employee_id
    ? db.prepare(`
        SELECT e.*, d.name AS department_name, g.name AS designation_name,
               s.name AS shift_name, s.expected_checkin, s.expected_checkout, s.grace_period_minutes
        FROM employees e
        LEFT JOIN departments d ON d.id = e.department_id
        LEFT JOIN designations g ON g.id = e.designation_id
        LEFT JOIN shifts s ON s.id = e.shift_id
        WHERE e.id = ?
      `).get(req.user.employee_id)
    : null;

  res.json({
    user: {
      credentialId: req.user.id,
      employeeId: req.user.employee_id,
      username: req.user.username,
      role: req.user.role,
      fullName: emp ? emp.full_name : (process.env.ADMIN_NAME || 'System Administrator'),
      employeeCode: emp ? emp.employee_code : req.user.username,
      mustChangePassword: Boolean(req.user.must_change_password),
      profile: emp ? {
        fullName: emp.full_name,
        employeeCode: emp.employee_code,
        department: emp.department_name,
        designation: emp.designation_name,
        regNo: emp.reg_no,
        altContact: emp.alt_contact,
        email: emp.email,
        gender: emp.gender,
        dob: emp.dob,
        joiningDate: emp.joining_date,
        qualification: emp.qualification,
        bloodGroup: emp.blood_group,
        shiftName: emp.shift_name,
        expectedCheckin: emp.expected_checkin,
        expectedCheckout: emp.expected_checkout
      } : null
    }
  });
});

router.post('/change-password', requireAuth(), (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required.' });
  }
  if (String(newPassword).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'New password must be different from current password.' });
  }

  const cred = db.prepare('SELECT * FROM employee_credentials WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(currentPassword), cred.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  const newHash = bcrypt.hashSync(String(newPassword), 10);
  db.prepare(`
    UPDATE employee_credentials
    SET password_hash = ?, must_change_password = 0, updated_at = datetime('now')
    WHERE id = ?
  `).run(newHash, cred.id);

  logAudit({
    adminCredentialId: cred.role === 'ADMIN' ? cred.id : null,
    employeeId: cred.employee_id,
    action: 'CHANGE_PASSWORD',
    entityType: 'employee_credentials',
    entityId: cred.id,
    ipAddress: req.ip
  });

  res.json({ message: 'Password updated successfully.' });
});

module.exports = router;

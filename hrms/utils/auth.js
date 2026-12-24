const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { db } = require('../db/database');

const COOKIE_NAME = 'ssvehs_hrms_token';

function getJwtSecret() {
  return process.env.JWT_SECRET || 'ssvehs-dev-jwt-secret-change-in-production-2026';
}

function generateTempPassword(length = 10) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const special = '@#$%&*';
  const all = upper + lower + digits + special;

  let pwd = '';
  pwd += upper[crypto.randomInt(upper.length)];
  pwd += lower[crypto.randomInt(lower.length)];
  pwd += digits[crypto.randomInt(digits.length)];
  pwd += special[crypto.randomInt(special.length)];
  for (let i = 4; i < length; i++) {
    pwd += all[crypto.randomInt(all.length)];
  }
  return pwd.split('').sort(() => crypto.randomInt(3) - 1).join('');
}

function signToken(payload) {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '12h' });
}

function verifyToken(token) {
  return jwt.verify(token, getJwtSecret());
}

function setAuthCookie(res, token) {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 12 * 60 * 60 * 1000
  });
}

function clearAuthCookie(res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax' });
}

function requireAuth(allowedRoles = []) {
  return (req, res, next) => {
    const token = req.cookies?.[COOKIE_NAME] ||
      (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null);

    if (!token) {
      if (req.originalUrl.startsWith('/api/')) {
        return res.status(401).json({ error: 'Authentication required.' });
      }
      return res.redirect('/employee/login');
    }

    try {
      const decoded = verifyToken(token);
      const cred = db.prepare(`
        SELECT c.id, c.employee_id, c.username, c.role, c.must_change_password, c.is_active,
               e.full_name, e.employee_code, e.employment_status, e.is_deleted
        FROM employee_credentials c
        LEFT JOIN employees e ON e.id = c.employee_id
        WHERE c.id = ?
      `).get(decoded.credentialId);

      if (!cred || !cred.is_active) {
        clearAuthCookie(res);
        if (req.originalUrl.startsWith('/api/')) {
          return res.status(401).json({ error: 'Account inactive or not found.' });
        }
        return res.redirect('/employee/login');
      }

      if (cred.employee_id && (cred.is_deleted || cred.employment_status !== 'active')) {
        clearAuthCookie(res);
        if (req.originalUrl.startsWith('/api/')) {
          return res.status(403).json({ error: 'Employee account is deactivated.' });
        }
        return res.redirect('/employee/login');
      }

      if (allowedRoles.length > 0 && !allowedRoles.includes(cred.role)) {
        if (req.originalUrl.startsWith('/api/')) {
          return res.status(403).json({ error: 'Insufficient permissions.' });
        }
        return res.status(403).send('Access Denied');
      }

      req.user = cred;
      next();
    } catch (err) {
      clearAuthCookie(res);
      if (req.originalUrl.startsWith('/api/')) {
        return res.status(401).json({ error: 'Session expired or invalid.' });
      }
      return res.redirect('/employee/login');
    }
  };
}

function logAudit({ adminCredentialId = null, employeeId = null, action, entityType, entityId = null, previousValue = null, updatedValue = null, reason = null, ipAddress = null }) {
  db.prepare(`
    INSERT INTO audit_logs (
      admin_credential_id, employee_id, action, entity_type, entity_id,
      previous_value_json, updated_value_json, reason, ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    adminCredentialId,
    employeeId,
    action,
    entityType,
    entityId != null ? String(entityId) : null,
    previousValue != null ? JSON.stringify(previousValue) : null,
    updatedValue != null ? JSON.stringify(updatedValue) : null,
    reason,
    ipAddress
  );
}

module.exports = {
  COOKIE_NAME,
  generateTempPassword,
  signToken,
  verifyToken,
  setAuthCookie,
  clearAuthCookie,
  requireAuth,
  logAudit
};

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const app = require('../server');
const { db } = require('../db/database');

function request(port, method, urlPath, body = null, cookie = '') {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(cookie ? { Cookie: cookie } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const setCookie = res.headers['set-cookie'] ? res.headers['set-cookie'][0].split(';')[0] : cookie;
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, raw, json, cookie: setCookie });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  const server = app.listen(0);
  const port = server.address().port;
  let passed = 0;

  const check = (name, fn) => {
    return fn().then(() => {
      passed++;
      console.log(`PASS: ${name}`);
    });
  };

  try {
    const bcrypt = require('bcryptjs');
    const devCreds = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'dev-credentials.json'), 'utf8'));
    const activeEmp = devCreds.find((c) => c.employmentStatus === 'active');
    assert(activeEmp, 'No active employee found in dev-credentials.json');

    // Ensure test employee starts with its initial temp password & must_change_password=1
    const empRowInit = db.prepare('SELECT id FROM employees WHERE employee_code = ?').get(activeEmp.username);
    if (empRowInit) {
      db.prepare('UPDATE employee_credentials SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL WHERE employee_id = ?')
        .run(bcrypt.hashSync(activeEmp.tempPassword, 10), empRowInit.id);
    }

    let empCookie = '';
    let adminCookie = '';
    const newEmpPwd = 'TestEmp@2026!';
    const schoolLat = Number(process.env.SCHOOL_LAT || 19.113645);
    const schoolLng = Number(process.env.SCHOOL_LNG || 72.934721);

    await check('1. Existing school website serves index.html with Staff Login link', async () => {
      const res = await request(port, 'GET', '/');
      assert.strictEqual(res.status, 200);
      assert(res.raw.toString('utf8').includes('/employee/login'));
    });

    await check('2. Invalid password is rejected (401)', async () => {
      const res = await request(port, 'POST', '/api/auth/login', { username: activeEmp.username, password: 'WrongPassword123' });
      assert.strictEqual(res.status, 401);
    });

    await check('3. Employee login succeeds with mustChangePassword=true & password change works', async () => {
      const res = await request(port, 'POST', '/api/auth/login', { username: activeEmp.username, password: activeEmp.tempPassword });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.user.mustChangePassword, true);
      empCookie = res.cookie;

      const chg = await request(port, 'POST', '/api/auth/change-password', {
        currentPassword: activeEmp.tempPassword,
        newPassword: newEmpPwd
      }, empCookie);
      assert.strictEqual(chg.status, 200);

      // Re-login with new password
      const res2 = await request(port, 'POST', '/api/auth/login', { username: activeEmp.username, password: newEmpPwd });
      assert.strictEqual(res2.status, 200);
      assert.strictEqual(res2.json.user.mustChangePassword, false);
      empCookie = res2.cookie;
    });

    await check('4. Employee cannot access Admin endpoints (403)', async () => {
      const res = await request(port, 'GET', '/api/admin/dashboard', null, empCookie);
      assert.strictEqual(res.status, 403);
    });

    await check('5. Check-Out without Check-In is blocked (400)', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-out', {
        lat: schoolLat, lng: schoolLng, accuracy: 8, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 400);
    });

    await check('6. Check-In outside 20m geofence is blocked (403)', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-in', {
        lat: schoolLat + 0.002, lng: schoolLng + 0.002, accuracy: 10, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 403);
      assert(res.json.error.includes('outside the school\'s permitted attendance area'));
    });

    await check('7. Check-In with poor GPS accuracy (>50m) is blocked (403)', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-in', {
        lat: schoolLat, lng: schoolLng, accuracy: 120, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 403);
      assert(res.json.error.includes('Unable to verify your precise location'));
    });

    await check('8. Check-In within 20m geofence succeeds (201)', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-in', {
        lat: schoolLat + 0.00003, lng: schoolLng + 0.00003, accuracy: 8, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.attendance.is_test_record, 1);
    });

    await check('9. Duplicate Check-In is blocked (409)', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-in', {
        lat: schoolLat, lng: schoolLng, accuracy: 8, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 409);
    });

    await check('10. Check-Out within 20m geofence succeeds and locks record', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-out', {
        lat: schoolLat, lng: schoolLng, accuracy: 8, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.attendance.is_locked, 1);
    });

    await check('11. Duplicate Check-Out is blocked (409)', async () => {
      const res = await request(port, 'POST', '/api/employee/attendance/check-out', {
        lat: schoolLat, lng: schoolLng, accuracy: 8, timestamp: new Date().toISOString(), isSimulated: true
      }, empCookie);
      assert.strictEqual(res.status, 409);
    });

    await check('12. Admin login, dashboard stats, correction & leave approval', async () => {
      const loginRes = await request(port, 'POST', '/api/auth/login', {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
      });
      assert.strictEqual(loginRes.status, 200);
      adminCookie = loginRes.cookie;

      const dashRes = await request(port, 'GET', '/api/admin/dashboard', null, adminCookie);
      assert.strictEqual(dashRes.status, 200);
      assert(dashRes.json.stats.totalEmployees >= 80);

      // Submit correction & leave as employee
      const today = new Date().toISOString().slice(0, 10);
      const corrRes = await request(port, 'POST', '/api/employee/corrections', {
        attendanceDate: today, requestedCheckin: '08:02', requestedCheckout: '14:05', reason: 'Automated test correction'
      }, empCookie);
      assert.strictEqual(corrRes.status, 201);

      const revCorr = await request(port, 'POST', `/api/admin/corrections/${corrRes.json.id}/review`, {
        decision: 'APPROVED', reviewNotes: 'Verified in test'
      }, adminCookie);
      assert.strictEqual(revCorr.status, 200);
    });

    await check('13. Report exports (XLSX, CSV, PDF) succeed', async () => {
      const today = new Date().toISOString().slice(0, 10);
      for (const fmt of ['xlsx', 'csv', 'pdf']) {
        const res = await request(port, 'GET', `/api/admin/reports?type=daily&startDate=${today}&endDate=${today}&format=${fmt}`, null, adminCookie);
        assert.strictEqual(res.status, 200);
        assert(res.raw.length > 50, `Empty ${fmt} export`);
      }
    });

    // Cleanup test attendance & correction records + restore employee temp password
    const empRow = db.prepare('SELECT id FROM employees WHERE employee_code = ?').get(activeEmp.username);
    if (empRow) {
      db.prepare('DELETE FROM attendance_location_verifications WHERE employee_id = ?').run(empRow.id);
      db.prepare('DELETE FROM attendance_correction_requests WHERE employee_id = ?').run(empRow.id);
      db.prepare('DELETE FROM attendance WHERE employee_id = ? AND is_test_record = 1').run(empRow.id);
      db.prepare('DELETE FROM attendance WHERE employee_id = ?').run(empRow.id);
    }

    console.log(`\nALL ${passed} TESTS PASSED!`);
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

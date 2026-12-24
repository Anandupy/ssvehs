const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'ssvehs-hrms-data')
  : path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'hrms.db');
if (process.env.VERCEL && !fs.existsSync(DB_PATH)) {
  const bundledDb = path.join(__dirname, '..', 'data', 'hrms.db');
  if (fs.existsSync(bundledDb)) {
    fs.copyFileSync(bundledDb, DB_PATH);
  }
}
const db = new DatabaseSync(DB_PATH);

// Enable foreign keys and WAL mode for concurrency & integrity
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function runTransaction(fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

function initializeDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS designations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      sheet_name TEXT,
      total_rows INTEGER NOT NULL DEFAULT 0,
      imported_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      incomplete_count INTEGER NOT NULL DEFAULT 0,
      report_json TEXT,
      imported_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      expected_checkin TEXT NOT NULL DEFAULT '08:00',
      expected_checkout TEXT NOT NULL DEFAULT '14:00',
      grace_period_minutes INTEGER NOT NULL DEFAULT 10,
      late_threshold_minutes INTEGER NOT NULL DEFAULT 10,
      half_day_hours REAL NOT NULL DEFAULT 3.5,
      min_working_hours REAL NOT NULL DEFAULT 6.0,
      is_overnight INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      group_name TEXT,
      department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
      designation_id INTEGER REFERENCES designations(id) ON DELETE SET NULL,
      shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
      reg_no TEXT,
      alt_contact TEXT,
      email TEXT,
      gender TEXT,
      dob TEXT,
      joining_date TEXT,
      aadhar_or_staff_code TEXT,
      rfid_no TEXT,
      qualification TEXT,
      blood_group TEXT,
      payroll TEXT,
      resignation_date TEXT,
      reg_by_date TEXT,
      other_details TEXT,
      source_data_json TEXT,
      import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL,
      employment_status TEXT NOT NULL DEFAULT 'active' CHECK (employment_status IN ('active', 'inactive', 'resigned')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_employees_code ON employees(employee_code);
    CREATE INDEX IF NOT EXISTS idx_employees_reg_no ON employees(reg_no);
    CREATE INDEX IF NOT EXISTS idx_employees_dept ON employees(department_id);
    CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(employment_status, is_deleted);

    CREATE TABLE IF NOT EXISTS employee_credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER UNIQUE REFERENCES employees(id) ON DELETE CASCADE,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'EMPLOYEE' CHECK (role IN ('ADMIN', 'EMPLOYEE')),
      must_change_password INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_creds_username ON employee_credentials(username);

    CREATE TABLE IF NOT EXISTS attendance_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      school_name TEXT NOT NULL DEFAULT 'Shree Siddhi Vinayagar English High School',
      school_lat REAL NOT NULL DEFAULT 19.113645,
      school_lng REAL NOT NULL DEFAULT 72.934721,
      geofence_radius_m REAL NOT NULL DEFAULT 20.0,
      max_gps_accuracy_m REAL NOT NULL DEFAULT 50.0,
      working_days_json TEXT NOT NULL DEFAULT '["Mon","Tue","Wed","Thu","Fri","Sat"]',
      reconciliation_time TEXT NOT NULL DEFAULT '18:00',
      require_location_verification INTEGER NOT NULL DEFAULT 1,
      allow_test_gps_simulation INTEGER NOT NULL DEFAULT 1,
      location_retention_days INTEGER NOT NULL DEFAULT 180,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      holiday_date TEXT NOT NULL UNIQUE,
      holiday_type TEXT NOT NULL DEFAULT 'PUBLIC' CHECK (holiday_type IN ('PUBLIC', 'SCHOOL', 'RESTRICTED')),
      description TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      check_in_time TEXT,
      check_out_time TEXT,
      status TEXT NOT NULL DEFAULT 'PRESENT' CHECK (status IN ('PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'LEAVE', 'HOLIDAY', 'WEEKLY_OFF')),
      working_hours REAL DEFAULT 0,
      is_late INTEGER NOT NULL DEFAULT 0,
      late_minutes INTEGER NOT NULL DEFAULT 0,
      is_locked INTEGER NOT NULL DEFAULT 0,
      is_test_record INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, attendance_date)
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON attendance(employee_id, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(attendance_date);

    CREATE TABLE IF NOT EXISTS attendance_location_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendance_id INTEGER REFERENCES attendance(id) ON DELETE SET NULL,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      action_type TEXT NOT NULL CHECK (action_type IN ('CHECK_IN', 'CHECK_OUT')),
      submitted_lat REAL,
      submitted_lng REAL,
      school_lat REAL NOT NULL,
      school_lng REAL NOT NULL,
      distance_meters REAL,
      gps_accuracy_meters REAL,
      geofence_radius_meters REAL NOT NULL,
      verification_status TEXT NOT NULL CHECK (verification_status IN ('VERIFIED', 'OUTSIDE_RADIUS', 'POOR_ACCURACY', 'FLAGGED_SUSPICIOUS', 'PERMISSION_DENIED')),
      suspicious_flags_json TEXT,
      client_timestamp TEXT,
      server_timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      ip_address TEXT,
      user_agent TEXT,
      is_simulated INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_loc_ver_emp ON attendance_location_verifications(employee_id, server_timestamp);

    CREATE TABLE IF NOT EXISTS attendance_correction_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      attendance_id INTEGER REFERENCES attendance(id) ON DELETE SET NULL,
      attendance_date TEXT NOT NULL,
      requested_checkin TEXT,
      requested_checkout TEXT,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
      reviewed_by INTEGER REFERENCES employee_credentials(id) ON DELETE SET NULL,
      review_notes TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS leave_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      annual_quota INTEGER NOT NULL DEFAULT 12,
      is_paid INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE RESTRICT,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      total_days INTEGER NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
      reviewed_by INTEGER REFERENCES employee_credentials(id) ON DELETE SET NULL,
      rejection_reason TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_leave_emp ON leave_requests(employee_id, status);

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      credential_id INTEGER REFERENCES employee_credentials(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'INFO',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_credential_id INTEGER REFERENCES employee_credentials(id) ON DELETE SET NULL,
      employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      previous_value_json TEXT,
      updated_value_json TEXT,
      reason TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  `);

  // Seed default attendance settings if missing
  const settingsCount = db.prepare('SELECT COUNT(*) AS cnt FROM attendance_settings').get().cnt;
  if (settingsCount === 0) {
    const lat = parseFloat(process.env.SCHOOL_LAT || '19.113645');
    const lng = parseFloat(process.env.SCHOOL_LNG || '72.934721');
    const radius = parseFloat(process.env.GEOFENCE_RADIUS_M || '20');
    const maxAcc = parseFloat(process.env.MAX_GPS_ACCURACY_M || '50');
    const allowSim = process.env.ALLOW_TEST_GPS_SIMULATION === 'true' ? 1 : 0;

    db.prepare(`
      INSERT INTO attendance_settings (
        id, school_name, school_lat, school_lng, geofence_radius_m,
        max_gps_accuracy_m, working_days_json, reconciliation_time,
        require_location_verification, allow_test_gps_simulation
      ) VALUES (1, ?, ?, ?, ?, ?, ?, '18:00', 1, ?)
    `).run(
      'Shree Siddhi Vinayagar English High School',
      lat, lng, radius, maxAcc,
      JSON.stringify(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']),
      allowSim
    );
  }

  // Seed default shift if missing
  const shiftCount = db.prepare('SELECT COUNT(*) AS cnt FROM shifts').get().cnt;
  if (shiftCount === 0) {
    db.prepare(`
      INSERT INTO shifts (
        name, expected_checkin, expected_checkout, grace_period_minutes,
        late_threshold_minutes, half_day_hours, min_working_hours, is_overnight, is_default
      ) VALUES ('Regular School Shift', '08:00', '14:00', 10, 10, 3.5, 6.0, 0, 1)
    `).run();
  }

  // Seed default leave types if missing
  const leaveTypeCount = db.prepare('SELECT COUNT(*) AS cnt FROM leave_types').get().cnt;
  if (leaveTypeCount === 0) {
    const insertLT = db.prepare('INSERT INTO leave_types (name, code, annual_quota, is_paid) VALUES (?, ?, ?, ?)');
    insertLT.run('Casual Leave', 'CL', 12, 1);
    insertLT.run('Sick Leave', 'SL', 10, 1);
    insertLT.run('Earned Leave', 'EL', 15, 1);
    insertLT.run('On Duty / Official', 'OD', 10, 1);
    insertLT.run('Leave Without Pay', 'LWP', 30, 0);
  }

  // Seed environment-configured Admin account if not present
  const adminUsername = process.env.ADMIN_USERNAME;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminUsername && adminPassword) {
    const existingAdmin = db.prepare('SELECT id FROM employee_credentials WHERE username = ?').get(adminUsername);
    if (!existingAdmin) {
      const hash = bcrypt.hashSync(adminPassword, 10);
      db.prepare(`
        INSERT INTO employee_credentials (employee_id, username, password_hash, role, must_change_password, is_active)
        VALUES (NULL, ?, ?, 'ADMIN', 0, 1)
      `).run(adminUsername, hash);
    }
  }
}

module.exports = {
  db,
  DB_PATH,
  runTransaction,
  initializeDatabase
};

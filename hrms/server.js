require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { initializeDatabase } = require('./db/database');
const { requireAuth } = require('./utils/auth');

const authRoutes = require('./routes/auth');
const employeeRoutes = require('./routes/employee');
const adminRoutes = require('./routes/admin');
const reportRoutes = require('./routes/reports');

initializeDatabase();

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use(cookieParser());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/employee', employeeRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/reports', reportRoutes);

// HRMS Static Assets
const HRMS_PUBLIC = path.join(__dirname, 'public');
app.use('/hrms-assets', express.static(HRMS_PUBLIC));

// HRMS Page Routes
app.get('/employee/login', (req, res) => {
  res.sendFile(path.join(HRMS_PUBLIC, 'login.html'));
});

app.get(['/employee/dashboard', '/employee/attendance', '/employee/leave'], requireAuth(['EMPLOYEE', 'ADMIN']), (req, res) => {
  res.sendFile(path.join(HRMS_PUBLIC, 'employee-dashboard.html'));
});

app.get([
  '/admin/hrms',
  '/admin/hrms/employees',
  '/admin/hrms/attendance',
  '/admin/hrms/reports',
  '/admin/hrms/settings'
], requireAuth(['ADMIN']), (req, res) => {
  res.sendFile(path.join(HRMS_PUBLIC, 'admin-dashboard.html'));
});

// Serve existing SSVEHS static website intact
const SITE_ROOT = path.join(__dirname, '..', 'SSVEHS', 'ssvehs.com');
app.use('/', express.static(SITE_ROOT, { index: 'index.html' }));

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(500).json({ error: 'Internal server error.' });
  }
  res.status(500).send('Internal Server Error');
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`SSVEHS Website & HRMS running on http://localhost:${PORT}`);
    console.log(`- School Website:   http://localhost:${PORT}/`);
    console.log(`- Employee Portal:  http://localhost:${PORT}/employee/login`);
    console.log(`- Admin HRMS:       http://localhost:${PORT}/admin/hrms`);
  });
}

module.exports = app;

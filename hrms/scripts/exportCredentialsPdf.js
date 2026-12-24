require('dotenv').config();
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

const credsPath = path.join(__dirname, '..', 'data', 'dev-credentials.json');
if (!fs.existsSync(credsPath)) {
  console.error('Credentials file not found:', credsPath);
  process.exit(1);
}

const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
const outPath = path.resolve(__dirname, '..', '..', 'SSVEHS-Staff-Login-Credentials.pdf');

const doc = new PDFDocument({ margin: 36, size: 'A4' });
const stream = fs.createWriteStream(outPath);
doc.pipe(stream);

// Header
doc.fontSize(15).font('Helvetica-Bold').text('Shree Siddhi Vinayagar English High School (SSVEHS)', { align: 'center' });
doc.fontSize(11).font('Helvetica').fillColor('#444').text('HRMS Staff & Admin Login Credentials (Confidential - Dev/Admin Use Only)', { align: 'center' });
doc.moveDown(0.5);
doc.fontSize(9).fillColor('#666').text(`Total Staff Accounts: ${creds.length}   |   Portal URL: http://localhost:3000/employee/login`, { align: 'center' });
doc.moveDown(1);

// Admin Box
doc.rect(36, doc.y, 523, 38).fillAndStroke('#f3f4f6', '#d1d5db');
doc.fillColor('#111').font('Helvetica-Bold').fontSize(9.5).text('SYSTEM ADMIN ACCOUNT (HRMS Admin Console: /admin/hrms)', 46, doc.y + 7);
doc.font('Helvetica').fontSize(9).text(
  `Username: ${process.env.ADMIN_USERNAME || 'ADMIN_SSVEHS'}     |     Password: ${process.env.ADMIN_PASSWORD || 'Admin@SSVEHS2026!'}`,
  46, doc.y + 2
);
doc.moveDown(1.5);

// Table Header helper
const cols = [
  { label: '#', x: 36, w: 24 },
  { label: 'Employee Name', x: 60, w: 155 },
  { label: 'Designation', x: 215, w: 85 },
  { label: 'Status', x: 300, w: 50 },
  { label: 'Username (ID)', x: 350, w: 105 },
  { label: 'Temp Password', x: 455, w: 104 }
];

function drawTableHeader() {
  const y = doc.y;
  doc.rect(36, y, 523, 18).fill('#1e293b');
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
  cols.forEach((c) => {
    doc.text(c.label, c.x + 3, y + 5, { width: c.w - 6, ellipsis: true });
  });
  doc.y = y + 20;
}

drawTableHeader();

creds.forEach((item, idx) => {
  if (doc.y > 760) {
    doc.addPage();
    drawTableHeader();
  }

  const rowY = doc.y;
  if (idx % 2 === 1) {
    doc.rect(36, rowY, 523, 16).fill('#f8fafc');
  }

  doc.fillColor('#111827').font('Helvetica').fontSize(7.8);
  const rowVals = [
    String(idx + 1),
    item.fullName || '-',
    item.designation || '-',
    item.employmentStatus || '-',
    item.username || '-',
    item.tempPassword || '-'
  ];

  cols.forEach((c, i) => {
    if (i === 4 || i === 5) doc.font('Courier-Bold').fontSize(7.8);
    else doc.font('Helvetica').fontSize(7.8);
    doc.text(rowVals[i], c.x + 3, rowY + 4, { width: c.w - 6, ellipsis: true });
  });

  doc.moveTo(36, rowY + 16).lineTo(559, rowY + 16).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  doc.y = rowY + 17;
});

doc.end();

stream.on('finish', () => {
  console.log(`Generated PDF at: ${outPath} (${creds.length} staff + 1 admin)`);
});

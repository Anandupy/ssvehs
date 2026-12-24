const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const bcrypt = require('bcryptjs');
const { db, runTransaction } = require('../db/database');
const { generateTempPassword } = require('../utils/auth');

function parseOtherDetails(raw) {
  const text = String(raw || '');
  const extract = (pattern) => {
    const m = text.match(pattern);
    return m ? m[1].trim() : '';
  };

  const qualification = extract(/Qualfication:-\s*([^\n]*?)(?=Blood Group:-|$)/i);
  const bloodGroup = extract(/Blood Group:-\s*([^\n]*?)(?=Payroll:-|$)/i);
  const payroll = extract(/Payroll:-\s*([^\n]*?)(?=Resignation Date:-|$)/i);
  const resignationDate = extract(/Resignation Date:-\s*([^\n]*?)(?=Delete Status:-|$)/i);
  const deleteStatus = extract(/Delete Status:-\s*([a-zA-Z]+)/i).toLowerCase();

  return {
    qualification,
    bloodGroup,
    payroll,
    resignationDate,
    deleteStatus
  };
}

function normalizeHeader(h) {
  return String(h || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function findHeaderRowIndex(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = rows[i].map(normalizeHeader);
    if (cells.includes('name') && (cells.includes('designation') || cells.includes('reg.no') || cells.includes('group'))) {
      return i;
    }
  }
  return -1;
}

function getOrCreateLookup(table, name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const existing = db.prepare(`SELECT id FROM ${table} WHERE LOWER(name) = LOWER(?)`).get(clean);
  if (existing) return existing.id;
  const info = db.prepare(`INSERT INTO ${table} (name) VALUES (?)`).run(clean);
  return Number(info.lastInsertRowid);
}

/**
 * Imports employee records from an Excel (.xlsx/.xls/.csv) file.
 * Preserves original source data, detects duplicates & incomplete records,
 * and provisions individual employee login accounts with temporary passwords.
 */
function importEmployeesFromExcel(filePath, { importedBy = 'SYSTEM', overwriteExisting = false } = {}) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Excel file not found: ${filePath}`);
  }

  const workbook = XLSX.readFile(filePath, { cellDates: false });
  const sheetNames = workbook.SheetNames;
  if (!sheetNames || sheetNames.length === 0) {
    throw new Error('No sheets found in Excel workbook.');
  }

  const defaultShift = db.prepare('SELECT id FROM shifts WHERE is_default = 1 LIMIT 1').get();
  const defaultShiftId = defaultShift ? defaultShift.id : null;

  const summary = {
    filename: path.basename(filePath),
    sheetsInspected: sheetNames,
    totalRows: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    duplicateCount: 0,
    incompleteCount: 0,
    accountsCreated: 0,
    duplicates: [],
    duplicateEmployeeIds: [],
    incompleteRecords: [],
    devCredentials: []
  };

  let internalCounter = db.prepare("SELECT COUNT(*) AS cnt FROM employees WHERE employee_code LIKE 'SSVEHS-INT-%'").get().cnt;

  runTransaction(() => {
    const batchInfo = db.prepare(`
      INSERT INTO import_batches (filename, sheet_name, imported_by)
      VALUES (?, ?, ?)
    `).run(summary.filename, sheetNames.join(', '), importedBy);
    const batchId = Number(batchInfo.lastInsertRowid);

    for (const sheetName of sheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      if (!rows || rows.length === 0) continue;

      const headerIdx = findHeaderRowIndex(rows);
      if (headerIdx === -1) continue;

      const headers = rows[headerIdx].map((h) => String(h || '').trim());
      const colMap = {};
      headers.forEach((h, idx) => {
        colMap[normalizeHeader(h)] = idx;
      });

      const getVal = (row, ...candidates) => {
        for (const c of candidates) {
          const idx = colMap[normalizeHeader(c)];
          if (idx !== undefined && row[idx] !== undefined && row[idx] !== null) {
            return String(row[idx]).trim();
          }
        }
        return '';
      };

      const seenCodesInBatch = new Set();

      for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row || row.every((c) => String(c || '').trim() === '')) continue;

        summary.totalRows++;

        const fullName = getVal(row, 'Name', 'Full Name', 'Employee Name');
        const groupName = getVal(row, 'Group', 'Department');
        const designationName = getVal(row, 'Designation', 'Role');
        const regNo = getVal(row, 'Reg.No', 'Reg No', 'Contact Number', 'Mobile');
        const gender = getVal(row, 'Gender');
        const regByDate = getVal(row, 'Reg By/Date');
        const aadharCol = getVal(row, 'Aadhar No', 'Staff Code', 'Employee ID');
        const rfidCol = getVal(row, 'RFID No');
        const idCardNo = getVal(row, 'ID Card No', 'Alt Contact');
        const dob = getVal(row, 'Birth Date', 'DOB');
        const joinDate = getVal(row, 'Join Date', 'Joining Date');
        const otherDetails = getVal(row, 'Other Details');

        const parsedOther = parseOtherDetails(otherDetails);
        const employmentStatus = parsedOther.deleteStatus === 'disabled' ? 'inactive' : 'active';

        // Build raw source object preserving original headers
        const sourceObj = {};
        headers.forEach((h, idx) => {
          if (h) sourceObj[h] = row[idx] !== undefined ? String(row[idx]).trim() : '';
        });

        // Validate missing critical info
        const missingFields = [];
        if (!fullName) missingFields.push('Name');
        if (!regNo) missingFields.push('Reg.No');
        if (!designationName) missingFields.push('Designation');
        if (!aadharCol && !rfidCol) missingFields.push('Employee ID / Staff Code');

        if (!fullName) {
          summary.incompleteCount++;
          summary.skippedCount++;
          summary.incompleteRecords.push({ row: r + 1, sheet: sheetName, reason: 'Missing Name', data: sourceObj });
          continue;
        }

        if (missingFields.length > 0) {
          summary.incompleteCount++;
          summary.incompleteRecords.push({
            row: r + 1,
            sheet: sheetName,
            name: fullName,
            missingFields,
            note: 'Imported with fallback/internal ID where applicable'
          });
        }

        // Determine candidate Employee ID
        let candidateCode = '';
        if (aadharCol && !/^\d{12}$/.test(aadharCol)) {
          candidateCode = aadharCol.replace(/\.$/, '').trim();
        } else if (rfidCol) {
          candidateCode = rfidCol.replace(/\.$/, '').trim();
        } else if (aadharCol) {
          candidateCode = aadharCol.trim();
        }

        // Check if same person already exists by reg_no or exact name+dob
        const existingByReg = regNo
          ? db.prepare('SELECT id, employee_code, full_name FROM employees WHERE reg_no = ?').get(regNo)
          : null;

        // Check duplicate person (e.g. JOY RITA NADAR appearing twice with same Aadhar/RFID or RegNo)
        const existingByAadhar = (aadharCol && /^\d{12}$/.test(aadharCol))
          ? db.prepare('SELECT id, employee_code, full_name FROM employees WHERE aadhar_or_staff_code = ?').get(aadharCol)
          : null;

        if (existingByReg || existingByAadhar) {
          const existingEmp = existingByReg || existingByAadhar;
          summary.duplicateCount++;
          summary.duplicates.push({
            row: r + 1,
            sheet: sheetName,
            name: fullName,
            regNo,
            matchedEmployeeCode: existingEmp.employee_code,
            matchedName: existingEmp.full_name,
            action: overwriteExisting ? 'updated' : 'skipped'
          });

          if (!overwriteExisting) {
            summary.skippedCount++;
            continue;
          }
        }

        // Resolve unique employee_code
        let employeeCode = candidateCode;
        if (!employeeCode) {
          internalCounter++;
          employeeCode = `SSVEHS-INT-${String(internalCounter).padStart(4, '0')}`;
        } else {
          const codeExistsInDb = db.prepare('SELECT id, full_name FROM employees WHERE employee_code = ?').get(employeeCode);
          if (codeExistsInDb || seenCodesInBatch.has(employeeCode)) {
            summary.duplicateEmployeeIds.push({
              row: r + 1,
              originalCode: employeeCode,
              name: fullName,
              existingName: codeExistsInDb ? codeExistsInDb.full_name : 'Earlier row in same file'
            });
            // Assign disambiguated code so record is preserved without collision
            let suffix = 2;
            while (
              db.prepare('SELECT id FROM employees WHERE employee_code = ?').get(`${employeeCode}-${suffix}`) ||
              seenCodesInBatch.has(`${employeeCode}-${suffix}`)
            ) {
              suffix++;
            }
            employeeCode = `${employeeCode}-${suffix}`;
          }
        }
        seenCodesInBatch.add(employeeCode);

        const deptId = getOrCreateLookup('departments', groupName || 'General');
        const desigId = getOrCreateLookup('designations', designationName || 'Staff');

        const empInfo = db.prepare(`
          INSERT INTO employees (
            employee_code, full_name, group_name, department_id, designation_id, shift_id,
            reg_no, alt_contact, gender, dob, joining_date,
            aadhar_or_staff_code, rfid_no, qualification, blood_group, payroll,
            resignation_date, reg_by_date, other_details, source_data_json,
            import_batch_id, employment_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          employeeCode,
          fullName,
          groupName || null,
          deptId,
          desigId,
          defaultShiftId,
          regNo || null,
          idCardNo || null,
          gender || null,
          dob || null,
          joinDate || null,
          aadharCol || null,
          rfidCol || null,
          parsedOther.qualification || null,
          parsedOther.bloodGroup || null,
          parsedOther.payroll || null,
          parsedOther.resignationDate || null,
          regByDate || null,
          otherDetails || null,
          JSON.stringify(sourceObj),
          batchId,
          employmentStatus
        );

        const employeeId = Number(empInfo.lastInsertRowid);
        summary.importedCount++;

        // Provision individual login credentials
        const tempPassword = generateTempPassword(10);
        const passwordHash = bcrypt.hashSync(tempPassword, 10);
        const isActive = employmentStatus === 'active' ? 1 : 0;

        db.prepare(`
          INSERT INTO employee_credentials (
            employee_id, username, password_hash, role, must_change_password, is_active
          ) VALUES (?, ?, ?, 'EMPLOYEE', 1, ?)
        `).run(employeeId, employeeCode, passwordHash, isActive);

        summary.accountsCreated++;
        summary.devCredentials.push({
          employeeCode,
          fullName,
          designation: designationName,
          department: groupName,
          employmentStatus,
          username: employeeCode,
          tempPassword
        });
      }
    }

    db.prepare(`
      UPDATE import_batches
      SET total_rows = ?, imported_count = ?, skipped_count = ?, duplicate_count = ?, incomplete_count = ?, report_json = ?
      WHERE id = ?
    `).run(
      summary.totalRows,
      summary.importedCount,
      summary.skippedCount,
      summary.duplicateCount,
      summary.incompleteCount,
      JSON.stringify({
        duplicates: summary.duplicates,
        duplicateEmployeeIds: summary.duplicateEmployeeIds,
        incompleteRecords: summary.incompleteRecords
      }),
      batchId
    );
  });

  // In development only, persist generated credentials for Admin testing export
  if (process.env.NODE_ENV !== 'production' && summary.devCredentials.length > 0) {
    const devCredPath = path.join(__dirname, '..', 'data', 'dev-credentials.json');
    let existing = [];
    if (fs.existsSync(devCredPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(devCredPath, 'utf8'));
      } catch (_) {
        existing = [];
      }
    }
    const merged = [...existing, ...summary.devCredentials];
    fs.writeFileSync(devCredPath, JSON.stringify(merged, null, 2), 'utf8');
  }

  return summary;
}

module.exports = {
  importEmployeesFromExcel
};

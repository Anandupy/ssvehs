require('dotenv').config();
const path = require('path');
const { initializeDatabase } = require('../db/database');
const { importEmployeesFromExcel } = require('../services/excelImport');

initializeDatabase();

const excelPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', '..', 'SHREE SIDDHI VINAYAGAR ENGLISH HIGH SCHOOL-Manage Staff.xlsx');

console.log('Importing staff from:', excelPath);
const result = importEmployeesFromExcel(excelPath, { importedBy: 'CLI_SEED', overwriteExisting: false });

console.log('\n=== IMPORT SUMMARY ===');
console.log('Filename:', result.filename);
console.log('Sheets Inspected:', result.sheetsInspected.join(', '));
console.log('Total Rows Scanned:', result.totalRows);
console.log('Employees Imported:', result.importedCount);
console.log('Accounts Created:', result.accountsCreated);
console.log('Duplicates Skipped:', result.duplicateCount);
console.log('Duplicate Employee IDs Disambiguated:', result.duplicateEmployeeIds.length);
console.log('Incomplete Records Flagged:', result.incompleteCount);
if (result.duplicates.length > 0) {
  console.log('\nDuplicate Person Records:', JSON.stringify(result.duplicates, null, 2));
}
if (result.duplicateEmployeeIds.length > 0) {
  console.log('\nDuplicate Employee IDs:', JSON.stringify(result.duplicateEmployeeIds, null, 2));
}

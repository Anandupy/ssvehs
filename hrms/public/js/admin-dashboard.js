function showToast(msg, type = 'success') {
  const c = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `hrms-toast ${type}`;
  el.innerHTML = `<i class="fa fa-${type === 'success' ? 'check-circle' : 'exclamation-circle'}"></i><span>${msg}</span>`;
  c.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) window.location.href = '/employee/login';
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

let livePage = 1;
let empPage = 1;
let defaultShiftId = 1;

function switchAdminTab(tab) {
  document.querySelectorAll('.hrms-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.admin-tab').forEach((s) => s.classList.toggle('d-none', s.id !== `tab-${tab}`));
  if (tab === 'dashboard') { loadStats(); loadLiveAttendance(); }
  if (tab === 'employees') loadEmployees();
  if (tab === 'attendance') { loadGpsLogs(); loadManualEmpSelect(); }
  if (tab === 'requests') loadRequests();
  if (tab === 'settings') { loadSettings(); loadAuditLogs(); }
}

document.querySelectorAll('.hrms-tab-btn').forEach((b) => {
  b.addEventListener('click', () => switchAdminTab(b.dataset.tab));
});

document.getElementById('adminLogoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  window.location.href = '/employee/login';
});

async function loadLookups() {
  const data = await api('/api/admin/lookups');
  const fill = (id, items, defaultLabel) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = (defaultLabel ? `<option value="">${defaultLabel}</option>` : '') +
      items.map((i) => `<option value="${i.id}">${i.name}</option>`).join('');
  };
  fill('liveDept', data.departments, 'All Depts');
  fill('liveDesig', data.designations, 'All Designations');
  fill('empDeptFilter', data.departments, 'All Depts');
  fill('repDept', data.departments, 'All');
  fill('newEmpDept', data.departments, '');
  fill('newEmpDesig', data.designations, '');
}

async function loadStats() {
  const date = document.getElementById('liveDate').value;
  const data = await api(`/api/admin/dashboard?date=${date}`);
  const s = data.stats;
  document.getElementById('stTotal').textContent = s.totalEmployees;
  document.getElementById('stPresent').textContent = s.presentToday;
  document.getElementById('stAbsent').textContent = s.absentToday;
  document.getElementById('stLate').textContent = s.lateArrivals;
  document.getElementById('stLeave').textContent = s.onLeave;
  document.getElementById('stPending').textContent = s.attendancePending;
  document.getElementById('stCheckedIn').textContent = s.currentlyCheckedIn;

  const pendingReq = (s.pendingCorrections || 0) + (s.pendingLeaves || 0);
  const badge = document.getElementById('reqCountBadge');
  badge.textContent = pendingReq;
  badge.classList.toggle('d-none', pendingReq === 0);
}

window.filterLiveByStatus = (status) => {
  document.getElementById('liveStatus').value = status;
  livePage = 1;
  loadLiveAttendance();
};

async function loadLiveAttendance() {
  const qs = new URLSearchParams({
    date: document.getElementById('liveDate').value,
    search: document.getElementById('liveSearch').value,
    departmentId: document.getElementById('liveDept').value,
    designationId: document.getElementById('liveDesig').value,
    status: document.getElementById('liveStatus').value,
    page: livePage,
    pageSize: 15
  });
  const data = await api(`/api/admin/attendance/live?${qs}`);
  const tbody = document.getElementById('liveTableBody');
  tbody.innerHTML = data.rows.length
    ? data.rows.map((r) => `
        <tr>
          <td><div class="fw-semibold">${r.full_name}</div><small class="text-muted">${r.designation_name || ''}</small></td>
          <td><code>${r.employee_code}</code></td>
          <td>${r.department_name || '-'}</td>
          <td>${r.check_in_time || '-'}</td>
          <td>${r.check_out_time || '-'}</td>
          <td>${r.working_hours ? `${Number(r.working_hours).toFixed(2)}h` : '-'}</td>
          <td>${r.checkin_distance_m != null ? `<span class="badge bg-light text-dark border">${r.checkin_distance_m}m</span>` : '-'}</td>
          <td><span class="badge-status badge-${r.status}">${r.status}</span></td>
        </tr>
      `).join('')
    : '<tr><td colspan="8" class="text-center text-muted py-4">No records matching filters.</td></tr>';

  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));
  document.getElementById('livePaginationInfo').textContent = `Page ${data.page} of ${totalPages} (${data.total} employees)`;
  document.getElementById('livePrevBtn').disabled = data.page <= 1;
  document.getElementById('liveNextBtn').disabled = data.page >= totalPages;
}

['liveDate', 'liveDept', 'liveDesig', 'liveStatus'].forEach((id) => {
  document.getElementById(id).addEventListener('change', () => { livePage = 1; loadStats(); loadLiveAttendance(); });
});
document.getElementById('liveSearch').addEventListener('input', () => { livePage = 1; loadLiveAttendance(); });
document.getElementById('livePrevBtn').addEventListener('click', () => { livePage--; loadLiveAttendance(); });
document.getElementById('liveNextBtn').addEventListener('click', () => { livePage++; loadLiveAttendance(); });
document.getElementById('exportLiveXlsx').addEventListener('click', () => {
  const d = document.getElementById('liveDate').value;
  window.location.href = `/api/admin/reports?type=daily&startDate=${d}&endDate=${d}&format=xlsx`;
});

// Employees Tab
async function loadEmployees() {
  const qs = new URLSearchParams({
    search: document.getElementById('empSearch').value,
    departmentId: document.getElementById('empDeptFilter').value,
    status: document.getElementById('empStatusFilter').value,
    page: empPage,
    pageSize: 20
  });
  const data = await api(`/api/admin/employees?${qs}`);
  const tbody = document.getElementById('empTableBody');
  tbody.innerHTML = data.rows.length
    ? data.rows.map((e) => `
        <tr>
          <td><code>${e.employee_code}</code></td>
          <td class="fw-semibold">${e.full_name}</td>
          <td>${e.department_name || '-'}</td>
          <td>${e.designation_name || '-'}</td>
          <td>${e.reg_no || '-'}</td>
          <td><span class="badge-status ${e.employment_status === 'active' ? 'badge-PRESENT' : 'badge-ABSENT'}">${e.employment_status}</span></td>
          <td class="d-flex gap-1">
            <button class="btn btn-outline-primary btn-sm" onclick="viewProfile(${e.id})" title="View Profile"><i class="fa fa-eye"></i></button>
            <button class="btn btn-outline-warning btn-sm" onclick="resetEmpPwd(${e.id})" title="Reset Password"><i class="fa fa-key"></i></button>
            <button class="btn btn-outline-${e.employment_status === 'active' ? 'danger' : 'success'} btn-sm" onclick="toggleEmpStatus(${e.id}, '${e.employment_status === 'active' ? 'inactive' : 'active'}')">
              ${e.employment_status === 'active' ? 'Deactivate' : 'Activate'}
            </button>
          </td>
        </tr>
      `).join('')
    : '<tr><td colspan="7" class="text-center text-muted py-4">No employees found.</td></tr>';

  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));
  document.getElementById('empPaginationInfo').textContent = `Page ${data.page} of ${totalPages} (${data.total} total)`;
  document.getElementById('empPrevBtn').disabled = data.page <= 1;
  document.getElementById('empNextBtn').disabled = data.page >= totalPages;
}

document.getElementById('empSearch').addEventListener('input', () => { empPage = 1; loadEmployees(); });
document.getElementById('empDeptFilter').addEventListener('change', () => { empPage = 1; loadEmployees(); });
document.getElementById('empStatusFilter').addEventListener('change', () => { empPage = 1; loadEmployees(); });
document.getElementById('empPrevBtn').addEventListener('click', () => { empPage--; loadEmployees(); });
document.getElementById('empNextBtn').addEventListener('click', () => { empPage++; loadEmployees(); });

window.viewProfile = async (id) => {
  const modal = new bootstrap.Modal(document.getElementById('empProfileModal'));
  modal.show();
  const data = await api(`/api/admin/employees/${id}`);
  const e = data.employee;
  document.getElementById('profModalTitle').textContent = `${e.full_name} (${e.employee_code})`;
  document.getElementById('profModalBody').innerHTML = `
    <div class="row g-2 small mb-3">
      <div class="col-md-4"><strong>Department:</strong> ${e.department_name || '-'}</div>
      <div class="col-md-4"><strong>Designation:</strong> ${e.designation_name || '-'}</div>
      <div class="col-md-4"><strong>Status:</strong> ${e.employment_status}</div>
      <div class="col-md-4"><strong>Reg.No:</strong> ${e.reg_no || '-'}</div>
      <div class="col-md-4"><strong>Alt Contact:</strong> ${e.alt_contact || '-'}</div>
      <div class="col-md-4"><strong>Joining Date:</strong> ${e.joining_date || '-'}</div>
      <div class="col-md-4"><strong>Qualification:</strong> ${e.qualification || '-'}</div>
      <div class="col-md-4"><strong>Blood Group:</strong> ${e.blood_group || '-'}</div>
      <div class="col-md-4"><strong>Last Login:</strong> ${e.last_login_at || 'Never'}</div>
    </div>
    <h6 class="fw-bold small">Recent Attendance (${data.attendanceHistory.length})</h6>
    <div class="table-responsive" style="max-height:180px; overflow:auto;">
      <table class="hrms-table"><thead><tr><th>Date</th><th>In</th><th>Out</th><th>Hours</th><th>Status</th></tr></thead>
      <tbody>${data.attendanceHistory.map((a) => `<tr><td>${a.attendance_date}</td><td>${a.check_in_time || '-'}</td><td>${a.check_out_time || '-'}</td><td>${a.working_hours}</td><td>${a.status}</td></tr>`).join('') || '<tr><td colspan="5">None</td></tr>'}</tbody></table>
    </div>
  `;
};

window.resetEmpPwd = async (id) => {
  if (!confirm('Generate a new temporary password for this employee?')) return;
  const res = await api(`/api/admin/employees/${id}/reset-password`, { method: 'POST' });
  alert(`Temporary Password for ${res.username}:\n\n${res.tempPassword}\n\nShare securely. Employee will be forced to change it on next login.`);
};

window.toggleEmpStatus = async (id, nextStatus) => {
  await api(`/api/admin/employees/${id}`, { method: 'PATCH', body: JSON.stringify({ employmentStatus: nextStatus }) });
  showToast(`Employee marked ${nextStatus}.`);
  loadEmployees();
};

document.getElementById('addEmpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/admin/employees', {
      method: 'POST',
      body: JSON.stringify({
        employeeCode: document.getElementById('newEmpCode').value,
        fullName: document.getElementById('newEmpName').value,
        departmentId: document.getElementById('newEmpDept').value,
        designationId: document.getElementById('newEmpDesig').value,
        regNo: document.getElementById('newEmpPhone').value,
        email: document.getElementById('newEmpEmail').value
      })
    });
    bootstrap.Modal.getInstance(document.getElementById('addEmployeeModal')).hide();
    alert(`Employee Created!\nUsername: ${res.username}\nTemp Password: ${res.tempPassword}`);
    e.target.reset();
    loadEmployees();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('importExcelForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = document.getElementById('excelFileInput').files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const base64Data = reader.result.split(',')[1];
    try {
      const res = await api('/api/admin/employees/import-excel', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          base64Data,
          overwriteExisting: document.getElementById('overwriteCheck').checked
        })
      });
      const box = document.getElementById('importResultBox');
      box.textContent = JSON.stringify(res.summary, null, 2);
      box.classList.remove('d-none');
      showToast('Excel import finished.');
      loadEmployees();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  reader.readAsDataURL(file);
});

document.getElementById('btnDevCreds').addEventListener('click', async () => {
  try {
    const data = await api('/api/admin/dev-credentials');
    const blob = new Blob([JSON.stringify(data.credentials, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ssvehs-dev-credentials.json';
    a.click();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Attendance & GPS Tab
async function loadManualEmpSelect() {
  const data = await api('/api/admin/employees?pageSize=200&status=active');
  document.getElementById('manEmpId').innerHTML = data.rows.map((e) => `<option value="${e.id}">${e.full_name} (${e.employee_code})</option>`).join('');
}

document.getElementById('manualAttForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/admin/attendance/manual', {
      method: 'POST',
      body: JSON.stringify({
        employeeId: document.getElementById('manEmpId').value,
        attendanceDate: document.getElementById('manDate').value,
        checkInTime: document.getElementById('manIn').value,
        checkOutTime: document.getElementById('manOut').value,
        status: document.getElementById('manStatus').value,
        reason: document.getElementById('manReason').value
      })
    });
    showToast(res.message);
    e.target.reset();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

async function loadGpsLogs() {
  const status = document.getElementById('gpsFilter').value;
  const data = await api(`/api/admin/location-verifications?status=${status}`);
  document.getElementById('gpsLogsBody').innerHTML = data.verifications.map((v) => `
    <tr>
      <td class="small">${v.server_timestamp}</td>
      <td>${v.full_name} <small class="text-muted">(${v.employee_code})</small></td>
      <td>${v.action_type} ${v.is_simulated ? '<span class="badge bg-warning text-dark">SIM</span>' : ''}</td>
      <td>${v.distance_meters != null ? `${v.distance_meters}m` : '-'}</td>
      <td>${v.gps_accuracy_meters != null ? `${Math.round(v.gps_accuracy_meters)}m` : '-'}</td>
      <td><span class="badge-status badge-${v.verification_status}">${v.verification_status}</span></td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="text-center text-muted py-4">No GPS verification logs.</td></tr>';
}
document.getElementById('gpsFilter').addEventListener('change', loadGpsLogs);

// Corrections & Leaves Tab
async function loadRequests() {
  const [corrData, leaveData] = await Promise.all([api('/api/admin/corrections'), api('/api/admin/leaves')]);
  document.getElementById('adminCorrBody').innerHTML = corrData.corrections.map((c) => `
    <tr>
      <td>${c.full_name}</td>
      <td>${c.attendance_date}</td>
      <td class="small">${c.requested_checkin || '-'} / ${c.requested_checkout || '-'}</td>
      <td class="small">${c.reason}</td>
      <td>
        ${c.status === 'PENDING' ? `
          <button class="btn btn-success btn-sm" onclick="reviewCorr(${c.id}, 'APPROVED')">Approve</button>
          <button class="btn btn-danger btn-sm" onclick="reviewCorr(${c.id}, 'REJECTED')">Reject</button>
        ` : `<span class="badge-status badge-${c.status}">${c.status}</span>`}
      </td>
    </tr>
  `).join('') || '<tr><td colspan="5" class="text-center text-muted py-3">None</td></tr>';

  document.getElementById('adminLeaveBody').innerHTML = leaveData.leaves.map((l) => `
    <tr>
      <td>${l.full_name}</td>
      <td>${l.leave_type_name}</td>
      <td class="small">${l.start_date} to ${l.end_date} (${l.total_days}d)</td>
      <td class="small">${l.reason}</td>
      <td>
        ${l.status === 'PENDING' ? `
          <button class="btn btn-success btn-sm" onclick="reviewLeave(${l.id}, 'APPROVED')">Approve</button>
          <button class="btn btn-danger btn-sm" onclick="reviewLeave(${l.id}, 'REJECTED')">Reject</button>
        ` : `<span class="badge-status badge-${l.status}">${l.status}</span>`}
      </td>
    </tr>
  `).join('') || '<tr><td colspan="5" class="text-center text-muted py-3">None</td></tr>';
}

window.reviewCorr = async (id, decision) => {
  const reviewNotes = decision === 'REJECTED' ? prompt('Rejection reason:') : 'Approved';
  await api(`/api/admin/corrections/${id}/review`, { method: 'POST', body: JSON.stringify({ decision, reviewNotes }) });
  showToast(`Correction ${decision.toLowerCase()}.`);
  loadRequests();
  loadStats();
};

window.reviewLeave = async (id, decision) => {
  const rejectionReason = decision === 'REJECTED' ? (prompt('Enter rejection reason:') || 'Not approved') : null;
  await api(`/api/admin/leaves/${id}/review`, { method: 'POST', body: JSON.stringify({ decision, rejectionReason }) });
  showToast(`Leave ${decision.toLowerCase()}.`);
  loadRequests();
  loadStats();
};

// Reports Tab
function getReportQuery(format) {
  return new URLSearchParams({
    type: document.getElementById('repType').value,
    startDate: document.getElementById('repStart').value,
    endDate: document.getElementById('repEnd').value,
    departmentId: document.getElementById('repDept').value,
    format
  }).toString();
}

document.getElementById('btnPreviewReport').addEventListener('click', async () => {
  const data = await api(`/api/admin/reports?${getReportQuery('json')}`);
  const head = document.getElementById('reportHead');
  const body = document.getElementById('reportBody');
  if (!data.rows.length) {
    head.innerHTML = '';
    body.innerHTML = '<tr><td class="text-center text-muted py-4">No records found for selected filters.</td></tr>';
    return;
  }
  const cols = Object.keys(data.rows[0]);
  head.innerHTML = `<tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr>`;
  body.innerHTML = data.rows.map((r) => `<tr>${cols.map((c) => `<td>${r[c] ?? '-'}</td>`).join('')}</tr>`).join('');
});

window.exportReport = (format) => {
  window.location.href = `/api/admin/reports?${getReportQuery(format)}`;
};

// Settings Tab
async function loadSettings() {
  const data = await api('/api/admin/settings');
  const s = data.settings;
  document.getElementById('setSchoolName').value = s.school_name;
  document.getElementById('setLat').value = s.school_lat;
  document.getElementById('setLng').value = s.school_lng;
  document.getElementById('setRadius').value = s.geofence_radius_m;
  document.getElementById('setMaxAcc').value = s.max_gps_accuracy_m;
  document.getElementById('setRecon').value = s.reconciliation_time;
  document.getElementById('setSim').checked = Boolean(s.allow_test_gps_simulation);

  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  document.getElementById('workingDaysGroup').innerHTML = days.map((d) => `
    <div class="form-check form-check-inline">
      <input class="form-check-input wd-cb" type="checkbox" value="${d}" id="wd-${d}" ${s.working_days.includes(d) ? 'checked' : ''}>
      <label class="form-check-label small" for="wd-${d}">${d}</label>
    </div>
  `).join('');

  if (data.shifts.length) {
    const sh = data.shifts[0];
    defaultShiftId = sh.id;
    document.getElementById('shIn').value = sh.expected_checkin;
    document.getElementById('shOut').value = sh.expected_checkout;
    document.getElementById('shGrace').value = sh.grace_period_minutes;
    document.getElementById('shHalf').value = sh.half_day_hours;
    document.getElementById('shMin').value = sh.min_working_hours;
  }

  document.getElementById('holidaysBody').innerHTML = data.holidays.map((h) => `
    <tr>
      <td>${h.holiday_date}</td>
      <td>${h.title}</td>
      <td><button class="btn btn-outline-danger btn-sm" onclick="delHoliday(${h.id})"><i class="fa fa-trash"></i></button></td>
    </tr>
  `).join('') || '<tr><td colspan="3" class="text-muted small">No holidays added.</td></tr>';
}

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const workingDays = Array.from(document.querySelectorAll('.wd-cb:checked')).map((c) => c.value);
  await api('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify({
      schoolName: document.getElementById('setSchoolName').value,
      schoolLat: parseFloat(document.getElementById('setLat').value),
      schoolLng: parseFloat(document.getElementById('setLng').value),
      geofenceRadiusM: parseFloat(document.getElementById('setRadius').value),
      maxGpsAccuracyM: parseFloat(document.getElementById('setMaxAcc').value),
      reconciliationTime: document.getElementById('setRecon').value,
      allowTestGpsSimulation: document.getElementById('setSim').checked,
      workingDays
    })
  });
  showToast('Geofence & school rules saved.');
});

document.getElementById('shiftForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api(`/api/admin/shifts/${defaultShiftId}`, {
    method: 'PUT',
    body: JSON.stringify({
      expectedCheckin: document.getElementById('shIn').value,
      expectedCheckout: document.getElementById('shOut').value,
      gracePeriodMinutes: Number(document.getElementById('shGrace').value),
      halfDayHours: Number(document.getElementById('shHalf').value),
      minWorkingHours: Number(document.getElementById('shMin').value)
    })
  });
  showToast('Shift timings updated.');
});

document.getElementById('holidayForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/holidays', {
      method: 'POST',
      body: JSON.stringify({ title: document.getElementById('holTitle').value, holidayDate: document.getElementById('holDate').value })
    });
    e.target.reset();
    loadSettings();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

window.delHoliday = async (id) => {
  await api(`/api/admin/holidays/${id}`, { method: 'DELETE' });
  loadSettings();
};

async function loadAuditLogs() {
  const data = await api('/api/admin/audit-logs');
  document.getElementById('auditLogsBody').innerHTML = data.logs.map((l) => `
    <tr>
      <td class="small">${l.created_at}</td>
      <td><span class="badge bg-light text-dark border">${l.action}</span></td>
      <td class="small">${l.employee_name || l.entity_type}</td>
      <td class="small text-muted">${l.reason || '-'}</td>
    </tr>
  `).join('');
}

// Init
(async function init() {
  const today = new Date().toISOString().slice(0, 10);
  document.getElementById('liveDate').value = today;
  document.getElementById('repStart').value = today;
  document.getElementById('repEnd').value = today;
  document.getElementById('manDate').value = today;
  await loadLookups();
  await loadStats();
  await loadLiveAttendance();

  const p = window.location.pathname;
  if (p.includes('/employees')) switchAdminTab('employees');
  else if (p.includes('/attendance')) switchAdminTab('attendance');
  else if (p.includes('/reports')) switchAdminTab('reports');
  else if (p.includes('/settings')) switchAdminTab('settings');
})();

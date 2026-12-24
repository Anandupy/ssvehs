function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `hrms-toast ${type}`;
  el.innerHTML = `<i class="fa fa-${type === 'success' ? 'check-circle' : type === 'error' ? 'exclamation-circle' : 'info-circle'}"></i><span>${message}</span>`;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) window.location.href = '/employee/login';
    const err = new Error(data.error || 'Request failed');
    err.data = data;
    throw err;
  }
  return data;
}

function updateClock() {
  const now = new Date();
  const h = now.getHours();
  const greeting = h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';
  if (window.__empName) {
    document.getElementById('greetingText').textContent = `${greeting}, ${window.__empName}`;
  }
  document.getElementById('liveClock').textContent = now.toLocaleTimeString('en-IN', { hour12: true });
  document.getElementById('liveDate').textContent = now.toLocaleDateString('en-IN', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
  });
}

setInterval(updateClock, 1000);

// Tab switching & URL path sync
function switchTab(tabName) {
  document.querySelectorAll('.hrms-tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-pane-custom').forEach((p) => {
    p.classList.toggle('d-none', p.id !== `tab-${tabName}`);
  });
  if (tabName === 'calendar') loadCalendar();
  if (tabName === 'corrections') loadCorrections();
  if (tabName === 'leaves') loadLeaves();
}

document.querySelectorAll('.hrms-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

document.getElementById('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' });
  window.location.href = '/employee/login';
});

// GPS Acquisition
function getLocationPayload(actionType) {
  return new Promise((resolve, reject) => {
    const useSim = document.getElementById('useSimGps')?.checked;
    if (useSim) {
      return resolve({
        lat: parseFloat(document.getElementById('simLat').value),
        lng: parseFloat(document.getElementById('simLng').value),
        accuracy: parseFloat(document.getElementById('simAcc').value),
        timestamp: new Date().toISOString(),
        isSimulated: true
      });
    }

    if (!navigator.geolocation) {
      return reject(new Error('Geolocation is not supported by your browser.'));
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: new Date(pos.timestamp).toISOString(),
          isSimulated: false
        });
      },
      async (err) => {
        if (err.code === 1) {
          await api('/api/employee/attendance/location-denied', {
            method: 'POST',
            body: JSON.stringify({ actionType })
          }).catch(() => {});
          reject(new Error('Location permission is required to mark attendance. Please enable location access in your browser settings.'));
        } else {
          reject(new Error('Unable to verify your precise location. Please try again from an area with a stronger GPS signal.'));
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}

async function handleAttendanceAction(actionType) {
  const btn = document.getElementById(actionType === 'CHECK_IN' ? 'btnCheckIn' : 'btnCheckOut');
  const alertBox = document.getElementById('geoAlert');
  alertBox.classList.add('d-none');
  btn.disabled = true;
  const origHtml = btn.innerHTML;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span> Verifying GPS...';

  try {
    const loc = await getLocationPayload(actionType);
    const endpoint = actionType === 'CHECK_IN' ? '/api/employee/attendance/check-in' : '/api/employee/attendance/check-out';
    const res = await api(endpoint, { method: 'POST', body: JSON.stringify(loc) });

    alertBox.className = 'alert alert-success small py-2 mb-3';
    alertBox.textContent = `${res.message} (Verified at ${res.verification.distanceMeters}m from school, GPS accuracy ${Math.round(res.verification.accuracyMeters)}m)`;
    alertBox.classList.remove('d-none');
    showToast(res.message, 'success');
    await loadDashboard();
  } catch (err) {
    alertBox.className = 'alert alert-danger small py-2 mb-3';
    alertBox.textContent = err.message;
    alertBox.classList.remove('d-none');
    showToast(err.message, 'error');
    await loadDashboard();
  } finally {
    btn.innerHTML = origHtml;
  }
}

document.getElementById('btnCheckIn').addEventListener('click', () => handleAttendanceAction('CHECK_IN'));
document.getElementById('btnCheckOut').addEventListener('click', () => handleAttendanceAction('CHECK_OUT'));

// Dev simulator controls
document.getElementById('useSimGps')?.addEventListener('change', (e) => {
  document.getElementById('simInputs').style.display = e.target.checked ? 'flex' : 'none';
});
document.getElementById('presetInside')?.addEventListener('click', () => {
  document.getElementById('simLat').value = '19.113670';
  document.getElementById('simLng').value = '72.934740';
  document.getElementById('simAcc').value = '6';
});
document.getElementById('presetOutside')?.addEventListener('click', () => {
  document.getElementById('simLat').value = '19.115000';
  document.getElementById('simLng').value = '72.936000';
  document.getElementById('simAcc').value = '10';
});
document.getElementById('presetPoorAcc')?.addEventListener('click', () => {
  document.getElementById('simLat').value = '19.113645';
  document.getElementById('simLng').value = '72.934721';
  document.getElementById('simAcc').value = '120';
});

async function loadDashboard() {
  const [me, dash] = await Promise.all([
    api('/api/auth/me'),
    api('/api/employee/dashboard')
  ]);

  const user = me.user;
  window.__empName = user.fullName;
  document.getElementById('navEmpName').textContent = user.fullName;
  document.getElementById('navEmpId').textContent = user.employeeCode;
  document.getElementById('empDeptDesig').textContent = `${user.profile?.department || '-'} • ${user.profile?.designation || '-'}`;
  document.getElementById('shiftTiming').textContent = `${dash.shift.expected_checkin} - ${dash.shift.expected_checkout}`;
  updateClock();

  // Profile fields
  if (user.profile) {
    document.getElementById('profName').value = user.profile.fullName || '';
    document.getElementById('profCode').value = user.profile.employeeCode || '';
    document.getElementById('profDept').value = user.profile.department || '';
    document.getElementById('profDesig').value = user.profile.designation || '';
    document.getElementById('profRegNo').value = user.profile.regNo || '';
    document.getElementById('profAltContact').value = user.profile.altContact || '';
    document.getElementById('profEmail').value = user.profile.email || '';
    document.getElementById('profBlood').value = user.profile.bloodGroup || '';
    document.getElementById('profQual').value = user.profile.qualification || '';
  }

  // Dev GPS panel
  if (dash.settings.allowTestGpsSimulation) {
    document.getElementById('devGpsPanel').classList.remove('d-none');
  }
  document.getElementById('locBadge').textContent = `${dash.settings.geofenceRadiusMeters}m Radius`;

  // Today's Attendance
  document.getElementById('attTodayDate').textContent = dash.today;
  const att = dash.todayAttendance;
  const btnIn = document.getElementById('btnCheckIn');
  const btnOut = document.getElementById('btnCheckOut');
  const statusBadge = document.getElementById('attStatusBadge');

  if (!att) {
    statusBadge.textContent = 'NOT CHECKED IN';
    statusBadge.className = 'badge-status badge-PENDING';
    document.getElementById('attCheckIn').textContent = '--:--';
    document.getElementById('attCheckOut').textContent = '--:--';
    document.getElementById('attHours').textContent = '0.00';
    btnIn.disabled = false;
    btnOut.disabled = true;
  } else {
    statusBadge.textContent = att.status;
    statusBadge.className = `badge-status badge-${att.status}`;
    document.getElementById('attCheckIn').textContent = att.check_in_time || '--:--';
    document.getElementById('attCheckOut').textContent = att.check_out_time || '--:--';
    document.getElementById('attHours').textContent = Number(att.working_hours || 0).toFixed(2);
    btnIn.disabled = Boolean(att.check_in_time);
    btnOut.disabled = !att.check_in_time || Boolean(att.check_out_time) || Boolean(att.is_locked);
  }

  if (dash.todayLocation) {
    document.getElementById('locDetailText').textContent =
      `Last verification: ${dash.todayLocation.verification_status} (${dash.todayLocation.distance_meters ?? '-'}m from school, accuracy ${Math.round(dash.todayLocation.gps_accuracy_meters || 0)}m)`;
  }

  // Monthly Summary
  document.getElementById('summaryMonthLabel').textContent = dash.today.slice(0, 7);
  document.getElementById('sumPresent').textContent = dash.monthlySummary.presentDays;
  document.getElementById('sumAbsent').textContent = dash.monthlySummary.absentDays;
  document.getElementById('sumLate').textContent = dash.monthlySummary.lateArrivals;
  document.getElementById('sumHalf').textContent = dash.monthlySummary.halfDays;
  document.getElementById('sumLeave').textContent = dash.monthlySummary.approvedLeaves;
  document.getElementById('sumHours').textContent = dash.monthlySummary.totalWorkingHours;

  // Recent Activity
  const tbody = document.getElementById('recentActivityBody');
  if (dash.recentActivity.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4">No attendance records yet.</td></tr>';
  } else {
    tbody.innerHTML = dash.recentActivity.map((r) => `
      <tr>
        <td class="fw-semibold">${r.attendance_date} ${r.is_test_record ? '<span class="badge bg-warning text-dark ms-1">SIM</span>' : ''}</td>
        <td>${r.check_in_time || '-'}</td>
        <td>${r.check_out_time || '-'}</td>
        <td>${Number(r.working_hours || 0).toFixed(2)} hrs</td>
        <td><span class="badge-status badge-${r.status}">${r.status}${r.is_late ? ` (+${r.late_minutes}m)` : ''}</span></td>
      </tr>
    `).join('');
  }

  // Notifications
  const unread = dash.notifications.filter((n) => !n.is_read).length;
  const notifBadge = document.getElementById('notifBadge');
  if (unread > 0) {
    notifBadge.textContent = unread;
    notifBadge.classList.remove('d-none');
  } else {
    notifBadge.classList.add('d-none');
  }
  const notifList = document.getElementById('notifList');
  notifList.innerHTML = dash.notifications.length
    ? dash.notifications.map((n) => `
        <div class="p-2 border-bottom small ${n.is_read ? 'opacity-75' : 'bg-light'}">
          <div class="fw-bold">${n.title}</div>
          <div class="text-muted">${n.message}</div>
        </div>
      `).join('')
    : '<div class="text-muted small text-center py-3">No notifications</div>';

  // Leave balances
  const balRow = document.getElementById('leaveBalancesRow');
  balRow.innerHTML = dash.leaveBalances.map((b) => `
    <div class="col-6 col-md-3">
      <div class="stat-card">
        <div class="stat-label">${b.name} (${b.code})</div>
        <div class="stat-value fs-4">${b.remaining} <span class="fs-6 text-muted fw-normal">/ ${b.annualQuota}</span></div>
      </div>
    </div>
  `).join('');
}

document.getElementById('notifBtn').addEventListener('click', () => {
  api('/api/employee/notifications/read', { method: 'POST' }).then(() => {
    document.getElementById('notifBadge').classList.add('d-none');
  }).catch(() => {});
});

async function loadCalendar() {
  const picker = document.getElementById('calendarMonthPicker');
  if (!picker.value) picker.value = new Date().toISOString().slice(0, 7);
  const data = await api(`/api/employee/attendance/history?month=${picker.value}`);
  const grid = document.getElementById('calendarGrid');
  grid.innerHTML = '';

  const [y, m] = picker.value.split('-').map(Number);
  const firstDay = new Date(y, m - 1, 1).getDay();

  for (let i = 0; i < firstDay; i++) {
    const empty = document.createElement('div');
    empty.className = 'calendar-cell empty';
    grid.appendChild(empty);
  }

  data.calendar.forEach((day) => {
    const cell = document.createElement('div');
    cell.className = 'calendar-cell';
    const dayNum = Number(day.date.split('-')[2]);
    cell.innerHTML = `
      <div class="d-flex justify-content-between align-items-center">
        <span class="calendar-cell-day">${dayNum}</span>
        ${day.workingHours > 0 ? `<span class="text-muted" style="font-size:0.68rem;">${day.workingHours}h</span>` : ''}
      </div>
      <div class="calendar-cell-tag badge-${day.status}" title="${day.holidayTitle || day.leaveType || day.status}">
        ${day.holidayTitle || day.status.replace('_', ' ')}
      </div>
    `;
    grid.appendChild(cell);
  });
}

document.getElementById('calendarMonthPicker').addEventListener('change', loadCalendar);

async function loadCorrections() {
  const data = await api('/api/employee/corrections');
  const tbody = document.getElementById('correctionsBody');
  tbody.innerHTML = data.corrections.length
    ? data.corrections.map((c) => `
        <tr>
          <td class="fw-semibold">${c.attendance_date}</td>
          <td>${c.requested_checkin || '-'} / ${c.requested_checkout || '-'}</td>
          <td class="small">${c.reason}</td>
          <td><span class="badge-status badge-${c.status}">${c.status}</span></td>
          <td class="small text-muted">${c.review_notes || '-'}</td>
        </tr>
      `).join('')
    : '<tr><td colspan="5" class="text-center text-muted py-4">No correction requests found.</td></tr>';
}

document.getElementById('correctionForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/employee/corrections', {
      method: 'POST',
      body: JSON.stringify({
        attendanceDate: document.getElementById('corrDate').value,
        requestedCheckin: document.getElementById('corrIn').value,
        requestedCheckout: document.getElementById('corrOut').value,
        reason: document.getElementById('corrReason').value
      })
    });
    showToast(res.message, 'success');
    e.target.reset();
    loadCorrections();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

async function loadLeaves() {
  const data = await api('/api/employee/leaves');
  const sel = document.getElementById('leaveTypeSelect');
  sel.innerHTML = data.leaveTypes.map((lt) => `<option value="${lt.id}">${lt.name} (${lt.code})</option>`).join('');

  const tbody = document.getElementById('leavesBody');
  tbody.innerHTML = data.requests.length
    ? data.requests.map((l) => `
        <tr>
          <td class="fw-semibold">${l.leave_type_name}</td>
          <td>${l.start_date} to ${l.end_date}</td>
          <td>${l.total_days}</td>
          <td><span class="badge-status badge-${l.status}">${l.status}</span></td>
          <td>
            ${l.status === 'PENDING'
              ? `<button class="btn btn-outline-danger btn-sm" onclick="cancelLeave(${l.id})">Cancel</button>`
              : `<span class="small text-muted">${l.rejection_reason || '-'}</span>`}
          </td>
        </tr>
      `).join('')
    : '<tr><td colspan="5" class="text-center text-muted py-4">No leave requests yet.</td></tr>';
}

window.cancelLeave = async (id) => {
  try {
    const res = await api(`/api/employee/leaves/${id}/cancel`, { method: 'POST' });
    showToast(res.message, 'success');
    loadLeaves();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

document.getElementById('leaveForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/employee/leaves', {
      method: 'POST',
      body: JSON.stringify({
        leaveTypeId: document.getElementById('leaveTypeSelect').value,
        startDate: document.getElementById('leaveStart').value,
        endDate: document.getElementById('leaveEnd').value,
        reason: document.getElementById('leaveReason').value
      })
    });
    showToast(res.message, 'success');
    e.target.reset();
    loadLeaves();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/employee/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        altContact: document.getElementById('profAltContact').value,
        email: document.getElementById('profEmail').value,
        bloodGroup: document.getElementById('profBlood').value,
        qualification: document.getElementById('profQual').value
      })
    });
    showToast(res.message, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('changePwdForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: document.getElementById('currPwd').value,
        newPassword: document.getElementById('newPwd').value
      })
    });
    showToast(res.message, 'success');
    e.target.reset();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Initial load & route-based tab selection
(async function init() {
  await loadDashboard();
  const p = window.location.pathname;
  if (p.includes('/attendance')) switchTab('calendar');
  else if (p.includes('/leave')) switchTab('leaves');
})();

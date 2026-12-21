// === AUTH & Client API Bridge ===
var AUTH = { token: '', user: null };
var PASSWORD_SETUP_TOKEN = '';
var CURRENT_PUNCH_CLOCKED_IN = false;
var CURRENT_PUNCH_TIME = '';
var ADMIN_JOBS = [];
var ADMIN_EMPLOYEES = [];
var ADMIN_EMPLOYEE_RATES = [];
var ADMIN_ASSIGNMENTS = [];
var PENDING_CLOCK_OUT_GPS = null;
var PENDING_CLOCK_OUT_SHIFTS = [];
var LAST_SESSION_REFRESH_AT = 0;

function isLikelyPersonalMobileDevice() {
  try {
    if (window.navigator && window.navigator.standalone === true) return true;
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia && window.matchMedia('(max-width: 959px)').matches) return true;
  } catch (e) {}
  return false;
}

function saveAuthToken(token, rememberDevice, expiresAt) {
  try { sessionStorage.setItem('AUTH_TOKEN', token); } catch (e) {}
  if (rememberDevice) {
    var clientExp = Number(expiresAt) || (Date.now() + 7 * 24 * 60 * 60 * 1000);
    // 預留 24 小時已上班寬限期交由後端判斷，避免客戶端時差提前清除
    var payload = JSON.stringify({ token: token, expiresAt: clientExp + 24 * 60 * 60 * 1000 });
    try { localStorage.setItem('AUTH_TOKEN', payload); } catch (e) {}
  } else {
    try { localStorage.removeItem('AUTH_TOKEN'); } catch (e) {}
  }
}

function loadSavedAuthToken() {
  try {
    var sessionTok = sessionStorage.getItem('AUTH_TOKEN');
    if (sessionTok) return sessionTok;
  } catch (e) {}
  try {
    var raw = localStorage.getItem('AUTH_TOKEN');
    if (!raw) return '';
    // 只接受新版 JSON 格式；舊版純文字直接清除
    if (raw.charAt(0) !== '{') {
      localStorage.removeItem('AUTH_TOKEN');
      return '';
    }
    var parsed = JSON.parse(raw);
    if (parsed && parsed.token && (!parsed.expiresAt || Number(parsed.expiresAt) > Date.now())) {
      try { sessionStorage.setItem('AUTH_TOKEN', parsed.token); } catch (e) {}
      return String(parsed.token);
    }
    localStorage.removeItem('AUTH_TOKEN');
  } catch (e) {
    try { localStorage.removeItem('AUTH_TOKEN'); } catch (err) {}
  }
  return '';
}

function clearAuthToken() {
  try { sessionStorage.removeItem('AUTH_TOKEN'); } catch (e) {}
  try { localStorage.removeItem('AUTH_TOKEN'); } catch (e) {}
}

function formatPunchPayCell(p) {
  if (p.pay === '' || p.pay === null || p.pay === undefined) return '-';
  var num = Number(p.pay);
  return isFinite(num) ? ('$' + escapeHtml(String(p.pay))) : escapeHtml(String(p.pay));
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, function (char) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
  });
}

function getApiBaseUrl() {
  return String((window.APP_CONFIG && window.APP_CONFIG.API_BASE_URL) || '').trim().replace(/\/+$/, '');
}

function callApi(fnName) {
  var args = Array.prototype.slice.call(arguments, 1);
  return new Promise(function(resolve, reject) {
    var apiUrl = getApiBaseUrl();
    if (!apiUrl) {
      var configErr = new Error('尚未設定 API_BASE_URL，請編輯 config.js。');
      alert('系統提示：' + configErr.message);
      reject(configErr);
      return;
    }

    fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: fnName, args: args })
    }).then(function(response) {
      return response.text().then(function(text) {
        var body;
        try {
          body = text ? JSON.parse(text) : {};
        } catch (e) {
          throw new Error('API 回應格式錯誤。');
        }
        if (!response.ok || !body || body.ok === false) {
          throw new Error((body && body.error) || ('HTTP ' + response.status));
        }
        resolve(body.data);
      });
    }).catch(function(err) {
      var msg = (err && err.message) ? String(err.message) : String(err || '');
      if (fnName !== 'checkSession' && fnName !== 'login' &&
          (msg.indexOf('UNAUTHORIZED') !== -1 || msg.indexOf('未登入') !== -1 || msg.indexOf('登入已過期') !== -1)) {
        AUTH.token = '';
        AUTH.user = null;
        clearAuthToken();
        showView('login');
      }
      if (fnName !== 'checkSession') {
        alert('系統提示：' + msg);
      }
      reject(err);
    });
  });
}

function getCurMonth() {
  var d = new Date();
  var m = ('0' + (d.getMonth() + 1)).slice(-2);
  return d.getFullYear() + '-' + m;
}

function updateClock() {
  var now = new Date();
  var clockNow = document.getElementById('clock-now');
  var clockDate = document.getElementById('clock-date');
  if (clockNow) {
    var hrs = ('0' + now.getHours()).slice(-2);
    var mins = ('0' + now.getMinutes()).slice(-2);
    var secs = ('0' + now.getSeconds()).slice(-2);
    clockNow.textContent = hrs + ':' + mins + ':' + secs;
  }
  if (clockDate) {
    var yyyy = now.getFullYear();
    var mm = ('0' + (now.getMonth() + 1)).slice(-2);
    var dd = ('0' + now.getDate()).slice(-2);
    clockDate.textContent = yyyy + '年' + mm + '月' + dd + '日';
  }
}

var VIEW_TITLES = {
  'clock': '⏱ 上班打卡',
  'schedule': '📅 我的排班',
  'history': '📋 打卡紀錄',
  'salary': '💰 本月薪金',
  'admin-employees': '👥 員工管理',
  'admin-employee-rates': '💵 員工專屬人工',
  'admin-jobs': '🗂️ 工作項目',
  'admin-assign': '🗓️ 工作排班',
  'admin-punches': '🧾 全部打卡紀錄',
  'admin-settle': '⚡ 月薪結算'
};

function initTheme() {
  var saved = '';
  try { saved = localStorage.getItem('RS_ATT_THEME') || ''; } catch (e) {}
  var theme = saved === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  var btn = document.getElementById('btn-theme-toggle');
  if (btn) btn.textContent = theme === 'light' ? '🌙' : '☀️';
}

function toggleTheme() {
  var current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  var next = current === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('RS_ATT_THEME', next); } catch (e) {}
  var btn = document.getElementById('btn-theme-toggle');
  if (btn) btn.textContent = next === 'light' ? '🌙' : '☀️';
}

function closeMobileAdminSheet() {
  var sheet = document.getElementById('mobile-admin-sheet');
  if (sheet) sheet.classList.add('hidden');
}

function openMobileAdminSheet() {
  var sheet = document.getElementById('mobile-admin-sheet');
  if (sheet) sheet.classList.remove('hidden');
}

function switchAppView(viewKey) {
  var targetId = 'page-' + viewKey;
  var targetEl = document.getElementById(targetId);
  if (!targetEl) return;

  document.querySelectorAll('.app-section').forEach(function(sec) {
    sec.classList.toggle('hidden', sec.id !== targetId);
  });
  document.querySelectorAll('[data-app-view]').forEach(function(btn) {
    btn.classList.toggle('active', btn.getAttribute('data-app-view') === viewKey);
  });
  var isAdminView = viewKey.indexOf('admin-') === 0;
  var bnavAdminBtn = document.getElementById('bnav-admin-btn');
  if (bnavAdminBtn) bnavAdminBtn.classList.toggle('active', isAdminView);

  var titleEl = document.getElementById('topbar-title');
  if (titleEl && VIEW_TITLES[viewKey]) titleEl.textContent = VIEW_TITLES[viewKey];

  closeMobileAdminSheet();
  try { window.scrollTo(0, 0); } catch (e) {}

  if (viewKey === 'clock') {
    loadPunchStatus();
  } else if (viewKey === 'schedule' || viewKey === 'history') {
    try { loadEmployeeHistory(); } catch (e) {}
  } else if (viewKey === 'salary') {
    try { loadMySalary(); } catch (e) {}
  } else if (viewKey === 'admin-employees') {
    loadAdminEmployees();
  } else if (viewKey === 'admin-employee-rates') {
    loadEmployeeRates();
  } else if (viewKey === 'admin-jobs') {
    loadAdminJobs();
  } else if (viewKey === 'admin-assign') {
    loadAdminAssignments();
  } else if (viewKey === 'admin-punches') {
    loadAdminPunches();
  } else if (viewKey === 'admin-settle') {
    loadAdminSettlements();
  }
}

function showView(viewOverride) {
  var viewLogin = document.getElementById('view-login');
  var appShell = document.getElementById('app-shell');

  if (viewOverride === 'login' || !AUTH.token) {
    if (viewLogin) viewLogin.classList.remove('hidden');
    if (appShell) appShell.classList.add('hidden');
    closeMobileAdminSheet();
    return;
  }

  if (viewLogin) viewLogin.classList.add('hidden');
  if (appShell) appShell.classList.remove('hidden');

  var isAdmin = !!(AUTH.user && AUTH.user.role === 'admin');
  document.querySelectorAll('.admin-only').forEach(function(el) {
    el.classList.toggle('hidden', !isAdmin);
  });

  var empLabel = document.getElementById('emp-name-display');
  if (empLabel) empLabel.textContent = AUTH.user ? (AUTH.user.name || (isAdmin ? '管理員' : '')) : '';
  var roleTag = document.getElementById('user-role-tag');
  if (roleTag) {
    var typeStr = AUTH.user && String(AUTH.user.type || '').toLowerCase() === 'parttime' ? '兼職' : '全職';
    roleTag.textContent = isAdmin ? '管理員' : typeStr;
  }

  if (isAdmin) {
    initAdminDefaultMonth();
    initAdminAssignmentDate();
    loadAssignmentEmployees();
  } else {
    initEmpDefaultMonth();
  }

  loadPunchStatus();
  try { loadEmployeeHistory(); } catch (e) {}
  try { loadMySalary(); } catch (e) {}
  switchAppView('clock');
}

function initAdminDefaultMonth() {
  var m = getCurMonth();
  ['settle-month-input', 'punch-month-input', 'my-salary-month-input'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el && !el.value) el.value = m;
  });
}

function initAdminAssignmentDate() {
  var el = document.getElementById('assign-date-input');
  if (!el) return;
  if (!el.value) {
    var d = new Date();
    el.value = d.getFullYear() + '-' +
      ('0' + (d.getMonth() + 1)).slice(-2) + '-' +
      ('0' + d.getDate()).slice(-2);
  }
}

function loadAssignmentEmployees() {
  var select = document.getElementById('assign-employee-name');
  if (!select) return;
  callApi('listEmployees', AUTH.token).then(function(res) {
    ADMIN_EMPLOYEES = res || [];
    var current = select.value;
    select.innerHTML = '<option value="">全部員工</option>';
    ADMIN_EMPLOYEES.filter(function(e) { return e.status === 'active'; }).forEach(function(e) {
      var selected = current && current === e.name ? ' selected' : '';
      select.innerHTML += '<option value="' + escapeHtml(e.name) + '"' + selected + '>' + escapeHtml(e.name) + '</option>';
    });
  });
}

function initEmpDefaultMonth() {
  var m = getCurMonth();
  ['my-punch-month-input', 'my-salary-month-input', 'punch-month-input'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el && !el.value) el.value = m;
  });
}

// === 管理員數據載入與渲染 ===
function loadAdminEmployees() {
  var el = document.getElementById('admin-employee-list');
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  Promise.all([
    callApi('listEmployees', AUTH.token),
    callApi('listJobs', AUTH.token)
  ]).then(function(results) {
    var res = results[0];
    ADMIN_EMPLOYEES = res || [];
    ADMIN_JOBS = results[1] || ADMIN_JOBS;
    populateEmployeeJobOptions();
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">查無員工資料</div>'; return; }
    var html = '<table><thead><tr><th>員工編號</th><th>姓名</th><th>登入電郵</th><th>角色</th><th>類型</th><th>預設工作編號</th><th>基本計薪</th><th>狀態</th><th>操作</th></tr></thead><tbody>';
    res.forEach(function(e) {
      var canSend = e.email && e.status === 'active';
      var isTargetSuperAdmin = String(e.email || '').trim().toLowerCase() === 'kc@roller-school.org';
      var isActorSuperAdmin = AUTH.user && String(AUTH.user.email || '').trim().toLowerCase() === 'kc@roller-school.org';
      var actionCell = (isTargetSuperAdmin && !isActorSuperAdmin)
        ? '<span style="color:var(--text-muted);font-size:12px;">🔒 系統管理員受保護</span>'
        : '<button type="button" class="btn small btn-edit-employee" data-emp-id="' +
          escapeHtml(e.empId) + '">編輯</button> <button type="button" class="btn small btn-send-password-setup" data-emp-id="' +
          escapeHtml(e.empId) + '"' + (canSend ? '' : ' disabled') + '>寄送設定連結</button>';
      html += '<tr><td>' + escapeHtml(e.empId) + '</td><td>' + escapeHtml(e.name) + '</td><td>' + escapeHtml(e.email) +
        '</td><td>' + escapeHtml(e.role) + '</td><td>' + escapeHtml(e.type) +
        '</td><td>' + escapeHtml(e.defaultJobId || '') +
        '</td><td>' + escapeHtml(e.basePayMode ? (e.basePayMode === 'per_hour' ? '時薪 $' : '按次 $') + e.basePay : '-') +
        '</td><td>' + escapeHtml(e.status) + '</td><td>' + actionCell + '</td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function populateEmployeeJobOptions() {
  var select = document.querySelector('#admin-employee-form select[name="defaultJobId"]');
  if (!select) return;
  select.innerHTML = '<option value="">不指定</option>' + ADMIN_JOBS
    .map(function(job) {
      return '<option value="' + escapeHtml(job.jobId) + '">' +
        escapeHtml(job.jobId + ' · ' + job.name +
          (job.status === 'active' ? '' : '（已停用）')) + '</option>';
    }).join('');
}

function showEmployeeForm(employee) {
  var form = document.getElementById('admin-employee-form');
  if (!form) return;
  populateEmployeeJobOptions();
  form.reset();
  form.elements.namedItem('empId').value = employee ? employee.empId : '';
  form.elements.namedItem('name').value = employee ? employee.name : '';
  form.elements.namedItem('email').value = employee ? employee.email : '';
  form.elements.namedItem('phone').value = employee ? employee.phone : '';
  form.elements.namedItem('role').value = employee ? employee.role : 'user';
  form.elements.namedItem('type').value = employee ? employee.type : 'fulltime';
  form.elements.namedItem('status').value = employee ? employee.status : 'active';
  form.elements.namedItem('defaultJobId').value = employee ? employee.defaultJobId : '';
  form.elements.namedItem('basePayMode').value = employee ? employee.basePayMode : '';
  form.elements.namedItem('basePay').value = employee && employee.basePay !== '' ? employee.basePay : '';
  form.elements.namedItem('note').value = employee ? employee.note : '';
  form.style.display = 'grid';
}

function hideEmployeeForm() {
  var form = document.getElementById('admin-employee-form');
  if (!form) return;
  form.reset();
  form.style.display = 'none';
}

function saveAdminEmployee(event) {
  event.preventDefault();
  var form = document.getElementById('admin-employee-form');
  var button = document.getElementById('btn-save-employee');
  if (!form) return;
  var data = {
    empId: form.elements.namedItem('empId').value,
    name: form.elements.namedItem('name').value.trim(),
    email: form.elements.namedItem('email').value.trim(),
    phone: form.elements.namedItem('phone').value.trim(),
    role: form.elements.namedItem('role').value,
    type: form.elements.namedItem('type').value,
    status: form.elements.namedItem('status').value,
    defaultJobId: form.elements.namedItem('defaultJobId').value,
    basePayMode: form.elements.namedItem('basePayMode').value,
    basePay: form.elements.namedItem('basePay').value,
    note: form.elements.namedItem('note').value.trim()
  };
  button.disabled = true;
  callApi('saveEmployee', AUTH.token, data).then(function(result) {
    alert(result.msg || '員工資料已儲存。');
    hideEmployeeForm();
    loadAdminEmployees();
  }).finally(function() {
    button.disabled = false;
  });
}

function sendEmployeePasswordSetup(button) {
  var empId = button.getAttribute('data-emp-id');
  if (!empId || !confirm('確定寄送限時密碼設定連結給此員工？')) return;
  button.disabled = true;
  callApi('sendPasswordSetupEmail', AUTH.token, empId).then(function(res) {
    alert(res.msg || '密碼設定連結已寄出。');
  }).catch(function() {
    button.disabled = false;
  }).finally(function() {
    button.disabled = false;
  });
}

function showPasswordSetup() {
  var loginForm = document.getElementById('login-form');
  var forgotForm = document.getElementById('forgot-password-form');
  var setupForm = document.getElementById('password-setup-form');
  if (loginForm) loginForm.style.display = 'none';
  if (forgotForm) forgotForm.style.display = 'none';
  if (setupForm) setupForm.style.display = 'block';
}

function toggleForgotPasswordForm(show) {
  var loginForm = document.getElementById('login-form');
  var forgotForm = document.getElementById('forgot-password-form');
  var setupForm = document.getElementById('password-setup-form');
  if (setupForm) setupForm.style.display = 'none';
  if (loginForm) loginForm.style.display = show ? 'none' : 'block';
  if (forgotForm) {
    forgotForm.style.display = show ? 'block' : 'none';
    if (show) {
      forgotForm.reset();
      var loginEmailEl = document.getElementById('login-email');
      var forgotEmailEl = document.getElementById('forgot-email');
      if (forgotEmailEl && loginEmailEl && loginEmailEl.value) {
        forgotEmailEl.value = loginEmailEl.value.trim();
      }
      if (forgotEmailEl) forgotEmailEl.focus();
    }
  }
}

function handleForgotPassword(e) {
  e.preventDefault();
  var form = document.getElementById('forgot-password-form');
  var btn = document.getElementById('btn-submit-forgot-password');
  var email = form && form.email ? String(form.email.value || '').trim() : '';
  if (!email) { alert('請輸入管理員電郵地址。'); return; }
  if (btn) btn.disabled = true;
  callApi('requestAdminPasswordReset', email).then(function(res) {
    alert((res && res.msg) || '如果此管理員電郵已登記並啟用，重設密碼連結已寄出。');
    toggleForgotPasswordForm(false);
  }).catch(function() {}).finally(function() {
    if (btn) btn.disabled = false;
  });
}

function openChangePasswordDialog() {
  var dialog = document.getElementById('change-password-dialog');
  var form = document.getElementById('change-password-form');
  if (!dialog || !form) return;
  form.reset();
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', 'open');
}

function closeChangePasswordDialog() {
  var dialog = document.getElementById('change-password-dialog');
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

function handleChangePassword(e) {
  e.preventDefault();
  if (!AUTH.token || !AUTH.user) return;
  var form = document.getElementById('change-password-form');
  var btn = document.getElementById('submit-change-password');
  var currentPass = form.currentPassword.value;
  var newPass = form.newPassword.value;
  var confirmPass = form.confirmPassword.value;
  if (newPass !== confirmPass) {
    alert('兩次輸入的新密碼不一致。');
    return;
  }
  if (newPass.length < 10) {
    alert('新密碼最少需要 10 個字元。');
    return;
  }
  if (btn) btn.disabled = true;
  callApi('changePassword', AUTH.token, AUTH.user.empId, newPass, currentPass).then(function(res) {
    alert((res && res.msg) || '密碼已修改。');
    closeChangePasswordDialog();
  }).catch(function() {}).finally(function() {
    if (btn) btn.disabled = false;
  });
}

function handlePasswordSetup(e) {
  e.preventDefault();
  var form = document.getElementById('password-setup-form');
  var newPassword = form.newPassword.value;
  if (newPassword !== form.confirmPassword.value) {
    alert('兩次輸入的密碼不一致。');
    return;
  }

  callApi('completePasswordSetup', PASSWORD_SETUP_TOKEN, newPassword).then(function(res) {
    alert(res.msg || '密碼已設定，請使用新密碼登入。');
    PASSWORD_SETUP_TOKEN = '';
    window.history.replaceState(null, document.title, window.location.pathname);
    form.reset();
    form.style.display = 'none';
    document.getElementById('login-form').style.display = 'block';
  });
}

function loadAdminJobs() {
  var el = document.getElementById('admin-job-list');
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('listJobs', AUTH.token).then(function(res) {
    ADMIN_JOBS = res || [];
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">查無工作項目</div>'; return; }
    var html = '<table><thead><tr><th>項目編號</th><th>名稱</th><th>計薪方式</th><th>人工 (HK$)</th><th>狀態</th><th>操作</th></tr></thead><tbody>';
    ADMIN_JOBS.forEach(function(j, index) {
      var modeName = j.mode === 'per_hour' ? '按小時' : (j.mode === 'per_job' ? '按次數' : '跟隨員工');
      var payDisplay = j.mode === 'follow_emp' ? '員工基本人工' :
        (typeof j.pay === 'number' ? '$' + j.pay : String(j.pay || '-'));
      html += '<tr><td>' + escapeHtml(j.jobId) + '</td><td>' + escapeHtml(j.name) + '</td><td>' + modeName +
        '</td><td>' + escapeHtml(payDisplay) + '</td><td>' + escapeHtml(j.status) +
        '</td><td><button type="button" class="btn small btn-edit-job" data-job-index="' + index + '">編輯</button></td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function showJobForm(job) {
  var form = document.getElementById('admin-job-form');
  if (!form) return;
  form.elements.namedItem('jobId').value = job ? job.jobId : '';
  form.elements.namedItem('name').value = job ? job.name : '';
  form.elements.namedItem('mode').value = job
    ? (job.mode === 'per_hour' || job.mode === 'follow_emp' ? job.mode : 'per_job')
    : 'per_hour';
  form.elements.namedItem('pay').value = (job && typeof job.pay === 'number' && isFinite(job.pay)) ? job.pay : '';
  form.style.display = 'grid';
  form.elements.namedItem('name').focus();
}

function hideJobForm() {
  var form = document.getElementById('admin-job-form');
  if (!form) return;
  form.reset();
  form.style.display = 'none';
}

function saveAdminJob(event) {
  event.preventDefault();
  var form = document.getElementById('admin-job-form');
  var saveButton = document.getElementById('btn-save-job');
  if (!form) return;
  var data = {
    jobId: form.elements.namedItem('jobId').value,
    name: form.elements.namedItem('name').value.trim(),
    mode: form.elements.namedItem('mode').value,
    pay: form.elements.namedItem('pay').value
  };
  if (data.mode === 'follow_emp' && !data.pay) data.pay = '0';
  saveButton.disabled = true;
  callApi('saveJob', AUTH.token, data).then(function(res) {
    alert(res.msg || '工作項目已儲存。');
    hideJobForm();
    loadAdminJobs();
  }).catch(function() {
    // callApi already shows the server error.
  }).finally(function() {
    saveButton.disabled = false;
  });
}

function loadEmployeeRates() {
  var list = document.getElementById('admin-employee-rate-list');
  var form = document.getElementById('admin-employee-rate-form');
  if (!list || !form) return;
  Promise.all([
    callApi('listEmployeeRates', AUTH.token),
    callApi('listEmployees', AUTH.token),
    callApi('listJobs', AUTH.token)
  ]).then(function(results) {
    ADMIN_EMPLOYEE_RATES = results[0] || [];
    ADMIN_EMPLOYEES = results[1] || [];
    ADMIN_JOBS = results[2] || [];
    var employeeSelect = form.elements.namedItem('empId');
    var jobSelect = form.elements.namedItem('jobId');
    employeeSelect.innerHTML = ADMIN_EMPLOYEES.map(function(employee) {
      return '<option value="' + escapeHtml(employee.empId) + '">' +
        escapeHtml(employee.name + ' (' + employee.empId + ')' +
          (employee.status === 'active' ? '' : '（已停用）')) + '</option>';
    }).join('');
    jobSelect.innerHTML = ADMIN_JOBS.map(function(job) {
      return '<option value="' + escapeHtml(job.jobId) + '">' +
        escapeHtml(job.jobId + ' · ' + job.name +
          (job.status === 'active' ? '' : '（已停用）')) + '</option>';
    }).join('');
    if (!ADMIN_EMPLOYEE_RATES.length) {
      list.innerHTML = '<div style="text-align:center;">尚未設定員工專屬人工</div>';
      return;
    }
    var html = '<table><thead><tr><th>員工</th><th>工作</th><th>計薪方式</th><th>人工</th><th>備註</th><th>操作</th></tr></thead><tbody>';
    ADMIN_EMPLOYEE_RATES.forEach(function(rate, index) {
      html += '<tr><td>' + escapeHtml(rate.empName + ' (' + rate.empId + ')') +
        '</td><td>' + escapeHtml(rate.jobName + ' (' + rate.jobId + ')') +
        '</td><td>' + (rate.mode === 'per_hour' ? '按小時' : '按次') +
        '</td><td>$' + Number(rate.pay).toFixed(2) +
        '</td><td>' + escapeHtml(rate.note) +
        '</td><td><button type="button" class="btn small btn-edit-employee-rate" data-rate-index="' + index +
        '">編輯</button> <button type="button" class="btn small btn-delete-employee-rate" data-rate-id="' +
        escapeHtml(rate.rateId) + '">刪除</button></td></tr>';
    });
    list.innerHTML = html + '</tbody></table>';
  });
}

function saveAdminEmployeeRate(event) {
  event.preventDefault();
  var form = document.getElementById('admin-employee-rate-form');
  var data = {
    rateId: form.elements.namedItem('rateId').value,
    empId: form.elements.namedItem('empId').value,
    jobId: form.elements.namedItem('jobId').value,
    mode: form.elements.namedItem('mode').value,
    pay: form.elements.namedItem('pay').value,
    note: form.elements.namedItem('note').value.trim()
  };
  callApi('saveEmployeeRate', AUTH.token, data).then(function(result) {
    alert(result.msg || '員工專屬人工已儲存。');
    resetEmployeeRateForm();
    loadEmployeeRates();
  });
}

function resetEmployeeRateForm() {
  var form = document.getElementById('admin-employee-rate-form');
  if (!form) return;
  form.reset();
  form.elements.namedItem('rateId').value = '';
}

function editEmployeeRate(index) {
  var rate = ADMIN_EMPLOYEE_RATES[index];
  var form = document.getElementById('admin-employee-rate-form');
  if (!rate || !form) return;
  form.elements.namedItem('rateId').value = rate.rateId;
  form.elements.namedItem('empId').value = rate.empId;
  form.elements.namedItem('jobId').value = rate.jobId;
  form.elements.namedItem('mode').value = rate.mode;
  form.elements.namedItem('pay').value = rate.pay;
  form.elements.namedItem('note').value = rate.note;
}

function deleteEmployeeRate(button) {
  var rateId = button.getAttribute('data-rate-id');
  if (!rateId || !confirm('確定刪除此員工專屬人工設定？')) return;
  button.disabled = true;
  callApi('deleteEmployeeRate', AUTH.token, rateId).then(function(result) {
    alert(result.msg || '設定已刪除。');
    loadEmployeeRates();
  }).finally(function() {
    button.disabled = false;
  });
}

function syncAdminAssignmentsToday() {
  var dateInput = document.getElementById('assign-date-input');
  var date = dateInput ? dateInput.value : '';
  if (!date) return alert('請先選擇日期！');
  var button = document.getElementById('btn-sync-assign-calendar');
  if (button) button.disabled = true;
  callApi('syncCalendarToAssignments', AUTH.token, date, '').then(function(res) {
    alert(res.msg || '日曆同步完成！');
    loadAdminAssignments();
  }).finally(function() {
    if (button) button.disabled = false;
  });
}

function loadAdminAssignments() {
  var el = document.getElementById('admin-assign-list');
  var dateInput = document.getElementById('assign-date-input');
  var employeeSelect = document.getElementById('assign-employee-name');
  var unmatchedToggle = document.getElementById('assign-unmatched-only');
  var unmatchedOnly = !!(unmatchedToggle && unmatchedToggle.checked);
  var date = unmatchedOnly ? '' : (dateInput ? dateInput.value : '');
  var employeeName = unmatchedOnly ? '' : (employeeSelect ? employeeSelect.value : '');
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  var empPromise = ADMIN_EMPLOYEES.length ? Promise.resolve(ADMIN_EMPLOYEES) : callApi('listEmployees', AUTH.token);
  Promise.all([
    callApi('listAssignments', AUTH.token, date, employeeName, unmatchedOnly),
    empPromise
  ]).then(function(results) {
    var res = results[0];
    ADMIN_EMPLOYEES = results[1] || ADMIN_EMPLOYEES;
    if (!res || !res.length) {
      el.innerHTML = '<div style="text-align:center;">' + (unmatchedOnly ? '目前沒有未配對員工行程 🎉' : '當日無排班記錄') + '</div>';
      return;
    }
    ADMIN_ASSIGNMENTS = res;
    var activeEmps = ADMIN_EMPLOYEES.filter(function(e) { return e.status === 'active'; });
    var html = '<table class="assignment-table"><thead><tr><th>日期</th><th>時間</th><th>員工</th><th>工作名稱</th><th>預計人工</th><th>單堂自訂</th><th>地點</th><th>操作</th></tr></thead><tbody>';
    res.forEach(function(a) {
      var empCellHtml;
      if (a.empId) {
        empCellHtml = escapeHtml(a.empName || a.empId);
      } else {
        var opts = '<option value="">選擇員工…</option>' + activeEmps.map(function(e) {
          return '<option value="' + escapeHtml(e.empId) + '">' + escapeHtml(e.name) + '</option>';
        }).join('');
        empCellHtml = '<div style="display:flex;gap:6px;align-items:center;">' +
          '<select class="assign-emp-select" data-assign-id="' + escapeHtml(a.assignId) + '" style="min-width:110px;">' + opts + '</select>' +
          '<button type="button" class="btn small primary btn-assign-emp" data-assign-id="' + escapeHtml(a.assignId) + '">派更</button></div>';
      }
      var customPay = a.customPay !== '' && a.customPay !== null
        ? (a.customPayMode === 'per_hour' ? '$' + a.customPay + '/小時' : '$' + a.customPay + '/次')
        : '-';
      html += '<tr><td>' + escapeHtml(a.date) + '</td><td>' + escapeHtml(a.start + ' - ' + a.end) + '</td><td>' + empCellHtml +
        '</td><td>' + escapeHtml(a.job) + '</td><td>' + escapeHtml(formatAssignmentPay(a)) +
        '</td><td>' + escapeHtml(customPay) + '</td><td>' + escapeHtml(a.location||'-') +
        '</td><td><button type="button" class="btn small btn-edit-assignment-pay" data-assign-id="' +
        escapeHtml(a.assignId) + '">修改人工</button></td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function showAssignmentPayDialog(assignment) {
  var dialog = document.getElementById('assignment-pay-dialog');
  var form = document.getElementById('assignment-pay-form');
  if (!dialog || !form || typeof dialog.showModal !== 'function') return;
  form.elements.namedItem('assignmentId').value = assignment.assignId;
  form.elements.namedItem('mode').value = assignment.customPayMode || assignment.payMode || 'per_hour';
  form.elements.namedItem('pay').value = assignment.customPay === '' ? '' : assignment.customPay;
  dialog.showModal();
}

function saveAssignmentPay(event) {
  event.preventDefault();
  var form = document.getElementById('assignment-pay-form');
  var dialog = document.getElementById('assignment-pay-dialog');
  var data = {
    mode: form.elements.namedItem('mode').value,
    pay: form.elements.namedItem('pay').value
  };
  callApi('updateAssignmentPay', AUTH.token,
    form.elements.namedItem('assignmentId').value, data).then(function(result) {
    alert(result.msg || '單堂人工已更新。');
    dialog.close();
    loadAdminAssignments();
  });
}

function formatAssignmentPay(item) {
  if (item && (item.paySource === 'private_commission' || item.isPrivate)) {
    return '私人班（套票出佣 $0）';
  }
  if (typeof item.estimatedPay === 'number' && isFinite(item.estimatedPay)) {
    return '$' + item.estimatedPay.toFixed(2) +
      (item.payMode === 'per_hour' ? '（預計）' : '');
  }
  if (typeof item.payRate === 'number' && isFinite(item.payRate)) {
    return '$' + item.payRate.toFixed(2) +
      (item.payMode === 'per_hour' ? '/小時' : '/次');
  }
  return '-';
}

function loadAdminPunches() {
  var el = document.getElementById('admin-punch-list');
  var nameInput = document.getElementById('punch-employee-name');
  var monthInput = document.getElementById('punch-month-input');
  var employeeName = nameInput ? nameInput.value : '';
  var month = monthInput && monthInput.value ? monthInput.value : getCurMonth();
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('listAllPunches', AUTH.token, month, employeeName).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">所選月份無打卡紀錄</div>'; return; }
    var html = '<table><thead><tr><th>時間</th><th>員工</th><th>類型</th><th>工作項目</th><th>工時(h)</th><th>人工(元)</th><th>GPS</th></tr></thead><tbody>';
    res.forEach(function(p) {
      var gpsText = p.hasGps ? '<a href="' + p.mapsUrl + '" target="_blank">📍 定位</a>' : '-';
      html += '<tr><td>' + p.time + '</td><td>' + p.empName + '</td><td>' + p.type + '</td><td>' + p.job + '</td><td>' + (p.hours||'-') + '</td><td>' + formatPunchPayCell(p) + '</td><td>' + gpsText + '</td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function loadAdminSettlements() {
  var el = document.getElementById('admin-settle-list');
  var m = document.getElementById('settle-month-input').value;
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('listSettlements', AUTH.token, m).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">本月尚未結算</div>'; return; }
    var html = '<table><thead><tr><th>月份</th><th>員工</th><th>工作次數</th><th>總時數(h)</th><th>常規課堂人工</th><th>私人班佣金</th><th>總薪金</th><th>狀態</th></tr></thead><tbody>';
    res.forEach(function(s) {
      html += '<tr><td>' + escapeHtml(s.month) + '</td><td>' + escapeHtml(s.empName) + '</td><td>' +
        s.jobCount + '</td><td>' + s.totalHours + '</td><td>$' + s.regularPay.toFixed(2) +
        '</td><td>$' + s.privateCommission.toFixed(2) + '</td><td>$' + s.totalPay.toFixed(2) +
        '</td><td>' + escapeHtml(s.status) + '</td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function doSettleMonth() {
  var m = document.getElementById('settle-month-input').value;
  if (!m) return alert('請選擇要結算的月份！');
  if (!confirm('確定要執行 ' + m + ' 月份的薪金結算嗎？')) return;
  callApi('settleMonth', AUTH.token, m).then(function(res) {
    alert(res.msg || '結算完成！');
    loadAdminSettlements();
  });
}

// === 員工數據載入與渲染 ===
function loadMyPunches() {
  var el = document.getElementById('my-punch-list');
  if (!el) return;
  var monthInput = document.getElementById('my-punch-month-input');
  var m = monthInput ? monthInput.value : getCurMonth();
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('getMyPunches', AUTH.token, m).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">本月無打卡紀錄</div>'; return; }
    var html = '<table><thead><tr><th>時間</th><th>類型</th><th>工作名稱</th><th>工時(h)</th><th>人工(元)</th></tr></thead><tbody>';
    res.forEach(function(p) {
      html += '<tr><td>' + p.time + '</td><td>' + p.type + '</td><td>' + p.job + '</td><td>' + (p.hours||'-') + '</td><td>' + formatPunchPayCell(p) + '</td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function loadMySalary() {
  var el = document.getElementById('my-salary-display');
  var m = document.getElementById('my-salary-month-input').value;
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('getMySalary', AUTH.token, m).then(function(res) {
    if (!res || !res.ok) { el.innerHTML = '<div style="text-align:center;">無資料</div>'; return; }
    var html = '<div class="summary-cards">' +
      '<div class="summary-card"><div class="summary-value primary">$' + res.totalPay.toFixed(2) + '</div><div>本月薪金預覽</div></div>' +
      '<div class="summary-card"><div class="summary-value">$' + res.regularPay.toFixed(2) + '</div><div>常規課堂人工</div></div>' +
      '<div class="summary-card"><div class="summary-value">$' + res.privateCommission.toFixed(2) + '</div><div>私人班佣金（已結算）</div></div>' +
      '<div class="summary-card"><div class="summary-value">' + res.totalHours + ' h</div><div>總累計工時</div></div>' +
      '<div class="summary-card"><div class="summary-value">' + (res.settled ? '已結算' : '未結算') + '</div><div>結算狀態</div></div>' +
      '</div>';
    el.innerHTML = html;
  });
}

function handleLogin(e) {
  if (e) e.preventDefault();
  var form = document.getElementById('login-form');
  if (!form) return;
  var email = form.email ? form.email.value : '';
  var p = form.password ? form.password.value : '';
  var rememberEl = document.getElementById('login-remember');
  var rememberDevice = Boolean(rememberEl && rememberEl.checked);

  callApi('login', email, p, rememberDevice).then(function(res) {
    if (res && res.ok) {
      AUTH.token = res.token;
      AUTH.user = res.employee;
      LAST_SESSION_REFRESH_AT = Date.now();
      saveAuthToken(res.token, rememberDevice, res.expiresAt);
      showView();
    } else {
      alert((res && res.error) ? res.error : '登入失敗');
    }
  });
}

function handleLogout() {
  if (AUTH.token) callApi('logout', AUTH.token);
  AUTH.token = '';
  AUTH.user = null;
  LAST_SESSION_REFRESH_AT = 0;
  clearAuthToken();
  showView('login');
}

function doClockIn() {
  if (AUTH.user && String(AUTH.user.type || '').toLowerCase() === 'parttime') {
    setPunchButtonsDisabled(true);
    callApi('getTodayWork', AUTH.token).then(function(workItems) {
      var pending = (workItems || []).filter(function(item) { return !item.completed; });
      if (pending.length > 0) {
        beginClockIn('', '');
        return;
      }
      showAdhocClockInDialog('今日沒有未完成的日曆排班，請選擇臨時頂更或代課工作項目（可留空使用預設工作）：');
    }).catch(function() {
      setPunchButtonsDisabled(false);
      showPunchMessage('未能載入今日排班，請重試。');
    });
    return;
  }

  var jobName = prompt('請輸入今日工作項目（可留空）：') || '';
  beginClockIn(jobName, '');
}

function showAdhocClockInDialog(customHelpText) {
  var dialog = document.getElementById('clock-in-job-dialog');
  var select = document.getElementById('clock-in-assignment');
  var confirmButton = document.getElementById('confirm-clock-in-job');
  var help = document.getElementById('clock-in-job-help');
  if (!dialog || !select || !confirmButton) {
    setPunchButtonsDisabled(false);
    showPunchMessage('工作選擇介面未能載入，請重新載入頁面。');
    return;
  }

  setPunchButtonsDisabled(true);
  callApi('listActiveJobs', AUTH.token).then(function(jobs) {
    var list = Array.isArray(jobs) ? jobs : [];
    select.dataset.hasOptions = 'false';
    select.disabled = false;
    select.innerHTML = '<option value="">使用員工預設工作／不指定工種</option>';
    list.forEach(function(j) {
      var rateLabel = j.pay > 0 ? (' ($' + j.pay + (j.mode === 'per_hour' ? '/h' : '/次') + ')') : '';
      select.innerHTML += '<option value="' + escapeHtml(j.name) + '">' +
        escapeHtml(j.name + rateLabel) + '</option>';
    });
    confirmButton.disabled = false;
    if (help) {
      help.textContent = customHelpText || '適用於日曆無寫名嘅臨時頂更或額外代課；如今日有日曆排班直接按上方「上班打卡」即可。';
    }

    if (typeof dialog.showModal !== 'function') {
      setPunchButtonsDisabled(false);
      showPunchMessage('此瀏覽器不支援工作選擇視窗，請更新瀏覽器後重試。');
      return;
    }
    dialog.returnValue = '';
    dialog.showModal();
    setPunchButtonsDisabled(false);
  }).catch(function() {
    setPunchButtonsDisabled(false);
    showPunchMessage('未能載入工作項目清單，請重試。');
  });
}

function beginClockIn(jobName, assignmentId) {
  setPunchButtonsDisabled(true);
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(function(pos) {
      sendClockIn(jobName, pos.coords.latitude, pos.coords.longitude, assignmentId);
    }, function() {
      sendClockIn(jobName, '', '', assignmentId);
    });
  } else {
    sendClockIn(jobName, '', '', assignmentId);
  }
}

function sendClockIn(jobName, latitude, longitude, assignmentId) {
  showPunchMessage('正在傳送上班打卡…');
  callApi('clockIn', AUTH.token, jobName, latitude, longitude, '', assignmentId).then(function(res) {
    var okMsg = res.note === '每日排班自動分段'
      ? '上班打卡成功（轉堂免再打卡，放工按一次下班即自動分段結算）。'
      : '上班打卡成功，已切換為下班打卡。';
    setPunchUi(true, res.time, okMsg);
    loadEmployeeHistory();
  }).catch(function() {
    loadPunchStatus();
  });
}

function doClockOut() {
  setPunchButtonsDisabled(true);
  showPunchMessage('正在取得 GPS 定位並讀取今日課堂…');
  if (!navigator.geolocation) {
    setPunchButtonsDisabled(false);
    showPunchMessage('此裝置無法提供 GPS 定位，未完成下班打卡。');
    return;
  }
  navigator.geolocation.getCurrentPosition(function(position) {
    var latitude = Number(position.coords.latitude);
    var longitude = Number(position.coords.longitude);
    if (!isFinite(latitude) || !isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      setPunchButtonsDisabled(false);
      showPunchMessage('定位服務未回傳有效座標，未完成下班打卡。');
      return;
    }
    var latStr = String(latitude);
    var lngStr = String(longitude);
    callApi('previewClockOut', AUTH.token).then(function(preview) {
      if (preview && preview.mode === 'scheduled' && Array.isArray(preview.shifts) && preview.shifts.length > 0) {
        showClockOutConfirmDialog(latStr, lngStr, preview);
        return;
      }
      sendClockOut(latStr, lngStr, null);
    }).catch(function() {
      setPunchButtonsDisabled(false);
      loadPunchStatus();
    });
  }, function() {
    setPunchButtonsDisabled(false);
    showPunchMessage('未能取得 GPS 定位，請允許定位後重試；尚未完成下班打卡。');
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
}

function updateClockOutDialogTotal() {
  var totalEl = document.getElementById('clock-out-total');
  var listEl = document.getElementById('clock-out-shift-list');
  if (!totalEl || !listEl) return;
  var checkedBoxes = Array.prototype.slice.call(listEl.querySelectorAll('input[type="checkbox"]:checked'));
  var count = 0;
  var hours = 0;
  var pay = 0;
  var privCount = 0;
  checkedBoxes.forEach(function(cb) {
    var s = PENDING_CLOCK_OUT_SHIFTS[Number(cb.dataset.shiftIndex)];
    if (!s) return;
    count++;
    hours += Number(s.scheduledHours) || 0;
    pay += Number(s.estimatedPay) || 0;
    if (s.isPrivate) privCount++;
  });
  totalEl.textContent = '已選擇 ' + count + ' 堂 · 合共 ' + (Math.round(hours * 100) / 100) +
    ' 小時 · 常規人工 $' + (Math.round(pay * 100) / 100) +
    (privCount ? '（另含 ' + privCount + ' 堂私人班套票出佣）' : '');
}

function showClockOutConfirmDialog(latitude, longitude, preview) {
  var dialog = document.getElementById('clock-out-confirm-dialog');
  var summaryEl = document.getElementById('clock-out-summary');
  var listEl = document.getElementById('clock-out-shift-list');
  if (!dialog || !listEl || typeof dialog.showModal !== 'function') {
    sendClockOut(latitude, longitude, null);
    return;
  }

  PENDING_CLOCK_OUT_GPS = { lat: latitude, lng: longitude };
  PENDING_CLOCK_OUT_SHIFTS = preview.shifts || [];
  if (summaryEl) {
    summaryEl.textContent = '上班：' + preview.inTime + ' ｜ 下班：' + preview.nowTime +
      '（實時經過 ' + preview.actualHours + ' 小時）。已按時段自動剔選今日課堂，如個別堂取消請取消勾選：';
  }
  listEl.innerHTML = PENDING_CLOCK_OUT_SHIFTS.map(function(s, idx) {
    var payText = s.isPrivate
      ? '私人班 · 套票出佣 $0'
      : ('預計 $' + Number(s.estimatedPay || 0).toFixed(2));
    var checkedAttr = s.checked ? ' checked' : '';
    return '<label style="display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--card-raised);cursor:pointer;">' +
      '<input type="checkbox" data-shift-index="' + idx + '" value="' + escapeHtml(s.assignId) + '"' + checkedAttr + ' style="margin-top:4px;">' +
      '<span><strong>' + escapeHtml(s.start + ' - ' + s.end + ' · ' + s.jobName) + '</strong><br>' +
      '<small style="color:var(--muted);">排班 ' + s.scheduledHours + ' 小時 · ' + escapeHtml(payText) +
      (s.location ? ' @' + escapeHtml(s.location) : '') + '</small></span></label>';
  }).join('');
  updateClockOutDialogTotal();

  dialog.returnValue = '';
  dialog.showModal();
  setPunchButtonsDisabled(false);
}

function sendClockOut(latitude, longitude, selectedAssignmentIds) {
  showPunchMessage('正在傳送下班打卡…');
  var callArgs = ['clockOut', AUTH.token, latitude, longitude, ''];
  if (Array.isArray(selectedAssignmentIds)) callArgs.push(selectedAssignmentIds);
  callApi.apply(null, callArgs).then(function(res) {
    setPunchUi(false, res.time, res.msg || '下班打卡成功，已完成今日打卡。');
    loadEmployeeHistory();
    loadMySalary();
  }).catch(function() {
    loadPunchStatus();
  });
}

function loadPunchStatus() {
  callApi('getPunchStatus', AUTH.token).then(function(res) {
    if (!res || !res.ok) throw new Error('無法讀取打卡狀態。');
    setPunchUi(res.clockedIn, res.lastTime, '');
  }).catch(function() {
    var status = document.getElementById('punch-status');
    if (status) {
      status.dataset.state = 'error';
      status.textContent = '暫時無法確認打卡狀態，請重新載入頁面。';
    }
  });
}

function setPunchUi(clockedIn, time, message) {
  CURRENT_PUNCH_CLOCKED_IN = !!clockedIn;
  CURRENT_PUNCH_TIME = time || '';
  var clockInButton = document.getElementById('btn-clock-in');
  var clockOutButton = document.getElementById('btn-clock-out');
  var adhocButton = document.getElementById('btn-adhoc-clock-in');
  var status = document.getElementById('punch-status');
  var isPartTime = !!(AUTH.user && String(AUTH.user.type || '').toLowerCase() === 'parttime');
  if (clockInButton) {
    clockInButton.style.display = clockedIn ? 'none' : '';
    clockInButton.disabled = false;
  }
  if (clockOutButton) {
    clockOutButton.style.display = clockedIn ? '' : 'none';
    clockOutButton.disabled = false;
  }
  if (adhocButton) {
    adhocButton.style.display = (!clockedIn && isPartTime) ? 'inline-block' : 'none';
    adhocButton.disabled = false;
  }
  if (status) {
    status.dataset.state = clockedIn ? 'clocked-in' : 'clocked-out';
    var stateText = clockedIn ? '目前狀態：已上班打卡' : '目前狀態：未上班打卡';
    status.textContent = stateText + (time ? ' · ' + time : '') + (message ? '；' + message : '');
  }
}

function showPunchMessage(message) {
  var status = document.getElementById('punch-status');
  if (!status) return;
  status.dataset.state = 'error';
  var stateText = CURRENT_PUNCH_CLOCKED_IN ? '目前狀態：已上班打卡' : '目前狀態：未上班打卡';
  status.textContent = stateText + (CURRENT_PUNCH_TIME ? ' · ' + CURRENT_PUNCH_TIME : '') + '；' + message;
}

function setPunchButtonsDisabled(disabled) {
  ['btn-clock-in', 'btn-clock-out', 'btn-adhoc-clock-in'].forEach(function(id) {
    var button = document.getElementById(id);
    if (button) button.disabled = disabled;
  });
}

function loadTodayWork() {
  callApi('getTodayWork', AUTH.token).then(function(res) {
    var el = document.getElementById('today-work-list');
    if (!el) return;
    if (!res || !res.length) { el.innerHTML = '<div style="color:var(--muted);text-align:center;">今日無安排工作。</div>'; return; }
    var html = res.map(function(item) {
      var badge = item.completed ? '✅ 已打卡 · ' : '';
      return '<div class="today-work-item">' + badge + '<strong>' + escapeHtml(item.job) + '</strong> (' +
        escapeHtml(item.start) + ' - ' + escapeHtml(item.end) + ') ' +
        escapeHtml(formatAssignmentPay(item)) + ' ' + (item.location?'@'+escapeHtml(item.location):'') + '</div>';
    }).join('');
    el.innerHTML = html;
  });
}

function renderEmployeeAssignmentWeeks(el, assignments, emptyText, descending) {
  if (!el) return;
  if (!assignments || !assignments.length) {
    el.innerHTML = '<div style="color:var(--muted);text-align:center;">' + escapeHtml(emptyText) + '</div>';
    return;
  }

  var weekGroups = {};
  assignments.forEach(function(item) {
    var date = new Date(item.date + 'T00:00:00');
    var monday = new Date(date);
    monday.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    var sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    var key = monday.getFullYear() + '-' +
      ('0' + (monday.getMonth() + 1)).slice(-2) + '-' +
      ('0' + monday.getDate()).slice(-2);
    if (!weekGroups[key]) weekGroups[key] = { start: monday, end: sunday, items: [] };
    weekGroups[key].items.push(item);
  });

  var keys = Object.keys(weekGroups).sort(function(a, b) {
    return descending ? b.localeCompare(a) : a.localeCompare(b);
  });
  el.innerHTML = keys.map(function(key) {
    var group = weekGroups[key];
    var endKey = group.end.getFullYear() + '-' +
      ('0' + (group.end.getMonth() + 1)).slice(-2) + '-' +
      ('0' + group.end.getDate()).slice(-2);
    var items = group.items.slice().sort(function(a, b) {
      var dateOrder = descending ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
      return dateOrder || (descending ? b.start.localeCompare(a.start) : a.start.localeCompare(b.start));
    });
    var details = items.map(function(item) {
      var detail = item.job ? '<strong>' + escapeHtml(item.job) + '</strong>' : '<strong>未填工作名稱</strong>';
      var time = item.start || item.end ? '（' + escapeHtml(item.start || '--') + ' - ' + escapeHtml(item.end || '--') + '）' : '';
      var pay = '；預計人工 ' + escapeHtml(formatAssignmentPay(item));
      var location = item.location ? ' @' + escapeHtml(item.location) : '';
      var note = item.note ? '；' + escapeHtml(item.note) : '';
      return '<div class="today-work-item">' + escapeHtml(item.date) + '　' + detail + ' ' + time + pay + location + note + '</div>';
    }).join('');
    return '<details class="history-week"><summary>' + escapeHtml(key) + ' 至 ' + escapeHtml(endKey) +
      '（共 ' + group.items.length + ' 項）</summary><div class="history-week-details">' + details + '</div></details>';
  }).join('');
}

function loadEmployeeHistory() {
  callApi('getEmployeeHistory', AUTH.token).then(function(res) {
    var pastRangeEl = document.getElementById('employee-past-range');
    var futureRangeEl = document.getElementById('employee-future-range');
    var pastWeeksEl = document.getElementById('employee-past-weeks');
    var futureWeeksEl = document.getElementById('employee-future-weeks');
    var punchEl = document.getElementById('employee-punch-list');

    if (!res || !res.ok) {
      if (pastRangeEl) pastRangeEl.textContent = '';
      if (futureRangeEl) futureRangeEl.textContent = '';
      if (pastWeeksEl) pastWeeksEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入工作安排。</div>';
      if (futureWeeksEl) futureWeeksEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入工作安排。</div>';
      if (punchEl) punchEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入打卡記錄。</div>';
      return;
    }

    var todayKey = res.today || '';
    var todayWorkEl = document.getElementById('today-work-list');
    var todayAssignments = res.todayAssignments || (res.assignments || []).filter(function(item) { return item.date === todayKey; });
    if (todayWorkEl) {
      if (!todayAssignments.length) {
        todayWorkEl.innerHTML = '<div style="color:var(--muted);text-align:center;">今日無安排工作。</div>';
      } else {
        todayWorkEl.innerHTML = todayAssignments.map(function(item) {
          var detail = item.job ? '<strong>' + escapeHtml(item.job) + '</strong>' : '<strong>未填工作名稱</strong>';
          var time = item.start || item.end ? '（' + escapeHtml(item.start || '--') + ' - ' + escapeHtml(item.end || '--') + '）' : '';
          var pay = '；預計人工 ' + escapeHtml(formatAssignmentPay(item));
          var badge = item.completed ? '✅ ' : '';
          var location = item.location ? ' @' + escapeHtml(item.location) : '';
          var note = item.note ? '；' + escapeHtml(item.note) : '';
          return '<div class="today-work-item">' + badge + detail + ' ' + time + pay + location + note + '</div>';
        }).join('');
      }
    }

    if (pastRangeEl) pastRangeEl.textContent = '顯示範圍：' + (res.pastStart || res.start) + ' 至 ' + (res.yesterday || '');
    if (futureRangeEl) futureRangeEl.textContent = '顯示範圍：' + (res.tomorrow || '') + ' 至 ' + (res.futureEnd || '');

    renderEmployeeAssignmentWeeks(pastWeeksEl, res.pastAssignments || [], '過去三個月內沒有工作安排。', true);
    renderEmployeeAssignmentWeeks(futureWeeksEl, res.futureAssignments || [], '未來三個月內沒有工作安排。', false);

    if (punchEl) {
      if (!res.punches || !res.punches.length) {
        punchEl.innerHTML = '<div style="color:var(--muted);text-align:center;padding:14px;">此範圍內沒有打卡記錄。</div>';
      } else {
        var html = '<table><thead><tr><th>時間</th><th>類型</th><th>工作名稱</th><th>工時(h)</th><th>人工(元)</th><th>地圖</th></tr></thead><tbody>';
        res.punches.forEach(function(p) {
          var maps = p.mapsUrl ? '<a href="' + escapeHtml(p.mapsUrl) + '" target="_blank" rel="noopener">查看</a>' : '-';
          html += '<tr><td>' + escapeHtml(p.time) +
            '</td><td>' + escapeHtml(p.type) +
            '</td><td>' + escapeHtml(p.job) +
            '</td><td>' + (p.hours || '-') +
            '</td><td>' + formatPunchPayCell(p) +
            '</td><td>' + maps + '</td></tr>';
        });
        html += '</tbody></table>';
        punchEl.innerHTML = html;
      }
    }
  }).catch(function() {
    var workEl = document.getElementById('today-work-list');
    var pastWeeksEl = document.getElementById('employee-past-weeks');
    var futureWeeksEl = document.getElementById('employee-future-weeks');
    var punchEl = document.getElementById('employee-punch-list');
    if (workEl) workEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入工作安排。</div>';
    if (pastWeeksEl) pastWeeksEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入工作安排。</div>';
    if (futureWeeksEl) futureWeeksEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入工作安排。</div>';
    if (punchEl) punchEl.innerHTML = '<div style="color:var(--muted);text-align:center;">暫時無法載入打卡記錄。</div>';
  });
}

// DOM 事件綁定（僅在瀏覽器環境執行；避免被誤推送至 GAS 伺服器時執行）
if (typeof document !== 'undefined') {
document.addEventListener('DOMContentLoaded', function() {
  initTheme();
  updateClock();
  setInterval(updateClock, 1000);

  var btnTheme = document.getElementById('btn-theme-toggle');
  if (btnTheme) btnTheme.addEventListener('click', toggleTheme);

  document.querySelectorAll('[data-app-view]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      switchAppView(btn.getAttribute('data-app-view'));
    });
  });

  var bnavAdminBtn = document.getElementById('bnav-admin-btn');
  if (bnavAdminBtn) bnavAdminBtn.addEventListener('click', openMobileAdminSheet);
  var adminSheet = document.getElementById('mobile-admin-sheet');
  var adminSheetBox = document.getElementById('mobile-admin-sheet-box');
  var btnCloseAdminSheet = document.getElementById('btn-close-admin-sheet');
  if (adminSheet) adminSheet.addEventListener('click', closeMobileAdminSheet);
  if (adminSheetBox) adminSheetBox.addEventListener('click', function(e) { e.stopPropagation(); });
  if (btnCloseAdminSheet) btnCloseAdminSheet.addEventListener('click', closeMobileAdminSheet);

  var loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.addEventListener('submit', handleLogin);

  var btnShowForgot = document.getElementById('btn-show-forgot-password');
  if (btnShowForgot) btnShowForgot.addEventListener('click', function() { toggleForgotPasswordForm(true); });
  var btnBackLogin = document.getElementById('btn-back-to-login');
  if (btnBackLogin) btnBackLogin.addEventListener('click', function() { toggleForgotPasswordForm(false); });
  var forgotForm = document.getElementById('forgot-password-form');
  if (forgotForm) forgotForm.addEventListener('submit', handleForgotPassword);

  var btnChangePw = document.getElementById('btn-change-password');
  if (btnChangePw) btnChangePw.addEventListener('click', openChangePasswordDialog);
  var btnCancelChangePw = document.getElementById('cancel-change-password');
  if (btnCancelChangePw) btnCancelChangePw.addEventListener('click', closeChangePasswordDialog);
  var changePwForm = document.getElementById('change-password-form');
  if (changePwForm) changePwForm.addEventListener('submit', handleChangePassword);

  var passwordSetupForm = document.getElementById('password-setup-form');
  if (passwordSetupForm) passwordSetupForm.addEventListener('submit', handlePasswordSetup);

  var employeeList = document.getElementById('admin-employee-list');
  if (employeeList) {
    employeeList.addEventListener('click', function(event) {
      var button = event.target.closest('button');
      if (button && button.classList.contains('btn-edit-employee')) {
        var employee = ADMIN_EMPLOYEES.filter(function(item) {
          return item.empId === button.getAttribute('data-emp-id');
        })[0];
        showEmployeeForm(employee);
        return;
      }
      if (button && !button.disabled) sendEmployeePasswordSetup(button);
    });
  }

  var btnNewEmployee = document.getElementById('btn-new-employee');
  if (btnNewEmployee) btnNewEmployee.addEventListener('click', function() { showEmployeeForm(null); });
  var employeeForm = document.getElementById('admin-employee-form');
  if (employeeForm) employeeForm.addEventListener('submit', saveAdminEmployee);
  var btnCancelEmployee = document.getElementById('btn-cancel-employee-edit');
  if (btnCancelEmployee) btnCancelEmployee.addEventListener('click', hideEmployeeForm);

  var employeeRateForm = document.getElementById('admin-employee-rate-form');
  if (employeeRateForm) employeeRateForm.addEventListener('submit', saveAdminEmployeeRate);
  var btnCancelRate = document.getElementById('btn-cancel-rate-edit');
  if (btnCancelRate) btnCancelRate.addEventListener('click', resetEmployeeRateForm);
  var employeeRateList = document.getElementById('admin-employee-rate-list');
  if (employeeRateList) {
    employeeRateList.addEventListener('click', function(event) {
      var editButton = event.target.closest('.btn-edit-employee-rate');
      var deleteButton = event.target.closest('.btn-delete-employee-rate');
      if (editButton) editEmployeeRate(Number(editButton.dataset.rateIndex));
      if (deleteButton) deleteEmployeeRate(deleteButton);
    });
  }

  ['btn-emp-logout', 'btn-admin-logout'].forEach(function(id) {
    var btn = document.getElementById(id);
    if (btn) btn.addEventListener('click', handleLogout);
  });

  var btnIn = document.getElementById('btn-clock-in');
  if (btnIn) btnIn.addEventListener('click', doClockIn);
  var btnAdhocIn = document.getElementById('btn-adhoc-clock-in');
  if (btnAdhocIn) btnAdhocIn.addEventListener('click', function() { showAdhocClockInDialog(); });
  var clockInDialog = document.getElementById('clock-in-job-dialog');
  var clockInForm = document.getElementById('clock-in-job-form');
  var clockInAssignment = document.getElementById('clock-in-assignment');
  var confirmClockInJob = document.getElementById('confirm-clock-in-job');
  var cancelClockInJob = document.getElementById('cancel-clock-in-job');
  if (clockInAssignment && confirmClockInJob) {
    clockInAssignment.addEventListener('change', function() {
      confirmClockInJob.disabled =
        clockInAssignment.dataset.hasOptions === 'true' && !clockInAssignment.value;
    });
  }
  if (clockInForm && clockInDialog && clockInAssignment) {
    clockInForm.addEventListener('submit', function(event) {
      event.preventDefault();
      var selectedVal = clockInAssignment.value || '';
      clockInDialog.close('submit');
      beginClockIn(selectedVal, '');
    });
  }
  if (cancelClockInJob && clockInDialog) {
    cancelClockInJob.addEventListener('click', function() {
      clockInDialog.close('cancel');
    });
  }
  if (clockInDialog) {
    clockInDialog.addEventListener('close', function() {
      if (clockInDialog.returnValue !== 'submit') setPunchButtonsDisabled(false);
    });
  }
  var btnOut = document.getElementById('btn-clock-out');
  if (btnOut) btnOut.addEventListener('click', doClockOut);
  var clockOutDialog = document.getElementById('clock-out-confirm-dialog');
  var clockOutForm = document.getElementById('clock-out-confirm-form');
  var clockOutList = document.getElementById('clock-out-shift-list');
  var cancelClockOutConfirm = document.getElementById('cancel-clock-out-confirm');
  if (clockOutList) {
    clockOutList.addEventListener('change', updateClockOutDialogTotal);
  }
  if (clockOutForm && clockOutDialog) {
    clockOutForm.addEventListener('submit', function(event) {
      event.preventDefault();
      var gps = PENDING_CLOCK_OUT_GPS;
      if (!gps) return;
      var selectedIds = Array.prototype.slice.call(
        clockOutList.querySelectorAll('input[type="checkbox"]:checked')
      ).map(function(cb) { return cb.value; });
      clockOutDialog.close('submit');
      setPunchButtonsDisabled(true);
      sendClockOut(gps.lat, gps.lng, selectedIds);
    });
  }
  if (cancelClockOutConfirm && clockOutDialog) {
    cancelClockOutConfirm.addEventListener('click', function() {
      clockOutDialog.close('cancel');
    });
  }
  if (clockOutDialog) {
    clockOutDialog.addEventListener('close', function() {
      if (clockOutDialog.returnValue !== 'submit') setPunchButtonsDisabled(false);
    });
  }

  // 管理員分頁切換
  document.querySelectorAll('.admin-tab').forEach(function(tabBtn) {
    tabBtn.addEventListener('click', function() {
      document.querySelectorAll('.admin-tab').forEach(function(b){ b.classList.remove('active'); });
      document.querySelectorAll('.admin-panel').forEach(function(p){ p.style.display = 'none'; });
      tabBtn.classList.add('active');
      var targetTab = tabBtn.dataset.tab;
      var targetPanel = document.getElementById('admin-tab-' + targetTab);
      if (targetPanel) targetPanel.style.display = 'block';

      if (targetTab === 'employees') loadAdminEmployees();
      else if (targetTab === 'employee-rates') loadEmployeeRates();
      else if (targetTab === 'jobs') loadAdminJobs();
      else if (targetTab === 'assign') loadAdminAssignments();
      else if (targetTab === 'punches') loadAdminPunches();
      else if (targetTab === 'settle') loadAdminSettlements();
    });
  });

  // 員工分頁切換
  document.querySelectorAll('.emp-tab').forEach(function(tabBtn) {
    tabBtn.addEventListener('click', function() {
      document.querySelectorAll('.emp-tab').forEach(function(b){ b.classList.remove('active'); });
      document.querySelectorAll('.emp-panel').forEach(function(p){ p.style.display = 'none'; });
      tabBtn.classList.add('active');
      var targetTab = tabBtn.dataset.tab;
      var targetPanel = document.getElementById('emp-tab-' + targetTab);
      if (targetPanel) targetPanel.style.display = 'block';

      if (targetTab === 'today') loadTodayWork();
      else if (targetTab === 'punches') loadMyPunches();
      else if (targetTab === 'salary') loadMySalary();
    });
  });

  // 查詢與執行按鈕事件
  var btnRefEmp = document.getElementById('btn-refresh-employees');
  if (btnRefEmp) btnRefEmp.addEventListener('click', loadAdminEmployees);

  var btnRefJob = document.getElementById('btn-refresh-jobs');
  if (btnRefJob) btnRefJob.addEventListener('click', loadAdminJobs);

  var btnNewJob = document.getElementById('btn-new-job');
  if (btnNewJob) btnNewJob.addEventListener('click', function() { showJobForm(null); });

  var jobForm = document.getElementById('admin-job-form');
  if (jobForm) jobForm.addEventListener('submit', saveAdminJob);

  var btnCancelJobEdit = document.getElementById('btn-cancel-job-edit');
  if (btnCancelJobEdit) btnCancelJobEdit.addEventListener('click', hideJobForm);

  var jobList = document.getElementById('admin-job-list');
  if (jobList) {
    jobList.addEventListener('click', function(event) {
      var button = event.target.closest('.btn-edit-job');
      if (button) showJobForm(ADMIN_JOBS[Number(button.dataset.jobIndex)]);
    });
  }

  var btnRefAssign = document.getElementById('btn-refresh-assign');
  if (btnRefAssign) btnRefAssign.addEventListener('click', loadAdminAssignments);
  var adminAssignList = document.getElementById('admin-assign-list');
  if (adminAssignList) {
    adminAssignList.addEventListener('click', function(event) {
      var assignBtn = event.target.closest('.btn-assign-emp');
      if (assignBtn) {
        var aid = assignBtn.getAttribute('data-assign-id');
        var sel = adminAssignList.querySelector('.assign-emp-select[data-assign-id="' + aid + '"]');
        var empId = sel ? sel.value : '';
        if (!empId) return alert('請先選擇員工！');
        assignBtn.disabled = true;
        callApi('assignEmployeeToAssignment', AUTH.token, aid, empId).then(function(result) {
          alert(result.msg || '已指派員工。');
          loadAdminAssignments();
        }).finally(function() {
          assignBtn.disabled = false;
        });
        return;
      }
      var button = event.target.closest('.btn-edit-assignment-pay');
      if (!button) return;
      var assignment = ADMIN_ASSIGNMENTS.filter(function(item) {
        return item.assignId === button.getAttribute('data-assign-id');
      })[0];
      if (assignment) showAssignmentPayDialog(assignment);
    });
  }
  var assignUnmatchedToggle = document.getElementById('assign-unmatched-only');
  if (assignUnmatchedToggle) assignUnmatchedToggle.addEventListener('change', loadAdminAssignments);
  var assignmentPayForm = document.getElementById('assignment-pay-form');
  if (assignmentPayForm) assignmentPayForm.addEventListener('submit', saveAssignmentPay);
  var cancelAssignmentPay = document.getElementById('cancel-assignment-pay');
  if (cancelAssignmentPay) cancelAssignmentPay.addEventListener('click', function() {
    document.getElementById('assignment-pay-dialog').close();
  });

  var btnSyncAssign = document.getElementById('btn-sync-assign-calendar');
  if (btnSyncAssign) btnSyncAssign.addEventListener('click', syncAdminAssignmentsToday);

  var assignDateInput = document.getElementById('assign-date-input');
  if (assignDateInput) assignDateInput.addEventListener('change', loadAdminAssignments);

  var assignEmployeeSelect = document.getElementById('assign-employee-name');
  if (assignEmployeeSelect) assignEmployeeSelect.addEventListener('change', loadAdminAssignments);

  var btnRefPunch = document.getElementById('btn-refresh-punches');
  if (btnRefPunch) btnRefPunch.addEventListener('click', loadAdminPunches);

  var punchNameInput = document.getElementById('punch-employee-name');
  if (punchNameInput) {
    punchNameInput.addEventListener('keydown', function(event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        loadAdminPunches();
      }
    });
  }
  var punchMonthInput = document.getElementById('punch-month-input');
  if (punchMonthInput) punchMonthInput.addEventListener('change', loadAdminPunches);

  var btnRefSettle = document.getElementById('btn-refresh-settle');
  if (btnRefSettle) btnRefSettle.addEventListener('click', loadAdminSettlements);

  var btnDoSettle = document.getElementById('btn-do-settle');
  if (btnDoSettle) btnDoSettle.addEventListener('click', doSettleMonth);

  var btnRefMyPunch = document.getElementById('btn-refresh-my-punches');
  if (btnRefMyPunch) btnRefMyPunch.addEventListener('click', loadMyPunches);

  var btnRefMySalary = document.getElementById('btn-refresh-my-salary');
  if (btnRefMySalary) btnRefMySalary.addEventListener('click', loadMySalary);
  var salaryMonthInput = document.getElementById('my-salary-month-input');
  if (salaryMonthInput) salaryMonthInput.addEventListener('change', loadMySalary);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(function(error) {
      console.error('Service worker registration failed:', error);
    });
  }

  // 手機／PWA 預設剔選「個人裝置保持登入」，電腦版預設不剔（保護門市共用電腦）
  var rememberCheckbox = document.getElementById('login-remember');
  if (rememberCheckbox) rememberCheckbox.checked = isLikelyPersonalMobileDevice();

  // 手機切回前景時自動靜默續期並更新打卡狀態
  document.addEventListener('visibilitychange', function() {
    if (document.visibilityState !== 'visible' || !AUTH.token) return;
    if (Date.now() - LAST_SESSION_REFRESH_AT < 15 * 60 * 1000) return;
    LAST_SESSION_REFRESH_AT = Date.now();
    callApi('checkSession', AUTH.token).then(function(res) {
      if (res && res.ok) {
        AUTH.user = res.employee;
        loadPunchStatus();
      } else {
        AUTH.token = '';
        AUTH.user = null;
        clearAuthToken();
        showView('login');
      }
    }).catch(function() {});
  });

  var setupTokenMeta = document.querySelector('meta[name="password-setup-token"]');
  PASSWORD_SETUP_TOKEN = (setupTokenMeta && setupTokenMeta.content) ||
    new URLSearchParams(window.location.search).get('setupToken') || '';
  if (PASSWORD_SETUP_TOKEN) {
    clearAuthToken();
    showPasswordSetup();
    return;
  }

  // 檢查登入 Session（優先 sessionStorage，其次個人裝置保持登入之 localStorage）
  var savedToken = loadSavedAuthToken();
  if (savedToken) {
    callApi('checkSession', savedToken).then(function(res) {
      if (res && res.ok) {
        AUTH.token = savedToken;
        AUTH.user = res.employee;
        LAST_SESSION_REFRESH_AT = Date.now();
        showView();
      } else {
        clearAuthToken();
        showView('login');
      }
    }).catch(function() {
      clearAuthToken();
      showView('login');
    });
  } else { showView('login'); }
});
}

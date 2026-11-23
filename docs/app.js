// === AUTH & Client API Bridge ===
var AUTH = { token: '', user: null };
var PASSWORD_SETUP_TOKEN = '';
var CURRENT_PUNCH_CLOCKED_IN = false;
var CURRENT_PUNCH_TIME = '';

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
      alert('系統提示：' + (err.message || err));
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

function showView(viewOverride) {
  var viewLogin = document.getElementById('view-login');
  var viewEmployee = document.getElementById('view-employee');
  var viewAdmin = document.getElementById('view-admin');

  if (viewLogin) viewLogin.style.display = 'none';
  if (viewEmployee) viewEmployee.style.display = 'none';
  if (viewAdmin) viewAdmin.style.display = 'none';

  if (viewOverride === 'login' || !AUTH.token) {
    if (viewLogin) viewLogin.style.display = 'block';
    return;
  }

  if (AUTH.user && AUTH.user.role === 'admin') {
    if (viewAdmin) viewAdmin.style.display = 'block';
    if (viewEmployee) viewEmployee.style.display = 'block';
    var adminLabel = document.getElementById('admin-name-display');
    if (adminLabel) adminLabel.textContent = AUTH.user.name || '管理員';
    var empLabel = document.getElementById('emp-name-display');
    if (empLabel) empLabel.textContent = AUTH.user.name || '管理員';
    initAdminDefaultMonth();
    initAdminAssignmentDate();
    loadAssignmentEmployees();
    loadAdminPunches();
    loadPunchStatus();
    try { loadEmployeeHistory(); } catch(e) {}
  } else {
    if (viewEmployee) viewEmployee.style.display = 'block';
    var empLabel = document.getElementById('emp-name-display');
    if (empLabel) empLabel.textContent = AUTH.user ? (AUTH.user.name || '') : '';
    initEmpDefaultMonth();
    loadPunchStatus();
    try { loadEmployeeHistory(); } catch(e) {}
  }
}

function initAdminDefaultMonth() {
  var m = getCurMonth();
  ['settle-month-input'].forEach(function(id) {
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
    var current = select.value;
    select.innerHTML = '<option value="">全部員工</option>';
    (res || []).filter(function(e) { return e.status === 'active'; }).forEach(function(e) {
      var selected = current && current === e.name ? ' selected' : '';
      select.innerHTML += '<option value="' + escapeHtml(e.name) + '"' + selected + '>' + escapeHtml(e.name) + '</option>';
    });
  });
}

function initEmpDefaultMonth() {
  var m = getCurMonth();
  ['my-punch-month-input', 'my-salary-month-input'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el && !el.value) el.value = m;
  });
}

// === 管理員數據載入與渲染 ===
function loadAdminEmployees() {
  var el = document.getElementById('admin-employee-list');
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('listEmployees', AUTH.token).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">查無員工資料</div>'; return; }
    var html = '<table><thead><tr><th>員工編號</th><th>姓名</th><th>登入電郵</th><th>角色</th><th>類型</th><th>狀態</th><th>密碼設定</th></tr></thead><tbody>';
    res.forEach(function(e) {
      var canSend = e.email && e.status === 'active';
      html += '<tr><td>' + escapeHtml(e.empId) + '</td><td>' + escapeHtml(e.name) + '</td><td>' + escapeHtml(e.email) +
        '</td><td>' + escapeHtml(e.role) + '</td><td>' + escapeHtml(e.type) +
        '</td><td>' + escapeHtml(e.status) + '</td><td><button type="button" class="btn small btn-send-password-setup" data-emp-id="' +
        escapeHtml(e.empId) + '"' + (canSend ? '' : ' disabled') + '>寄送設定連結</button></td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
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
  var setupForm = document.getElementById('password-setup-form');
  if (loginForm) loginForm.style.display = 'none';
  if (setupForm) setupForm.style.display = 'block';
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
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">查無工作項目</div>'; return; }
    var html = '<table><thead><tr><th>項目編號</th><th>名稱</th><th>計薪方式</th><th>人工 (元)</th><th>狀態</th></tr></thead><tbody>';
    res.forEach(function(j) {
      var modeName = j.mode === 'per_hour' ? '按時薪' : '按次數';
      html += '<tr><td>' + j.jobId + '</td><td>' + j.name + '</td><td>' + modeName + '</td><td>$' + j.pay + '</td><td>' + j.status + '</td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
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
  var date = dateInput ? dateInput.value : '';
  var employeeName = employeeSelect ? employeeSelect.value : '';
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('listAssignments', AUTH.token, date, employeeName).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">當日無排班記錄</div>'; return; }
    var html = '<table class="assignment-table"><thead><tr><th>時間</th><th>員工</th><th>工作名稱</th><th>地點</th></tr></thead><tbody>';
    res.forEach(function(a) {
      var employeeName = a.empName ? a.empName : '未指定員工';
      html += '<tr><td>' + escapeHtml(a.start + ' - ' + a.end) + '</td><td>' + escapeHtml(employeeName) + '</td><td>' + escapeHtml(a.job) + '</td><td>' + escapeHtml(a.location||'-') + '</td></tr>';
    });
    html += '</tbody></table>';
    el.innerHTML = html;
  });
}

function loadAdminPunches() {
  var el = document.getElementById('admin-punch-list');
  var nameInput = document.getElementById('punch-employee-name');
  var employeeName = nameInput ? nameInput.value : '';
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('listAllPunches', AUTH.token, 'recent', employeeName).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">過去三日內無打卡紀錄</div>'; return; }
    var html = '<table><thead><tr><th>時間</th><th>員工</th><th>類型</th><th>工作項目</th><th>工時(h)</th><th>人工(元)</th><th>GPS</th></tr></thead><tbody>';
    res.forEach(function(p) {
      var gpsText = p.hasGps ? '<a href="' + p.mapsUrl + '" target="_blank">📍 定位</a>' : '-';
      html += '<tr><td>' + p.time + '</td><td>' + p.empName + '</td><td>' + p.type + '</td><td>' + p.job + '</td><td>' + (p.hours||'-') + '</td><td>' + (p.pay?'$'+p.pay:'-') + '</td><td>' + gpsText + '</td></tr>';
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
    var html = '<table><thead><tr><th>月份</th><th>員工</th><th>工作次數</th><th>總時數(h)</th><th>總薪金(元)</th><th>狀態</th></tr></thead><tbody>';
    res.forEach(function(s) {
      html += '<tr><td>' + s.month + '</td><td>' + s.empName + '</td><td>' + s.jobCount + '</td><td>' + s.totalHours + '</td><td>$' + s.totalPay + '</td><td>' + s.status + '</td></tr>';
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
  var m = document.getElementById('my-punch-month-input').value;
  if (!el) return;
  el.innerHTML = '<div style="color:var(--muted);text-align:center;">載入中…</div>';
  callApi('getMyPunches', AUTH.token, m).then(function(res) {
    if (!res || !res.length) { el.innerHTML = '<div style="text-align:center;">本月無打卡紀錄</div>'; return; }
    var html = '<table><thead><tr><th>時間</th><th>類型</th><th>工作名稱</th><th>工時(h)</th><th>人工(元)</th></tr></thead><tbody>';
    res.forEach(function(p) {
      html += '<tr><td>' + p.time + '</td><td>' + p.type + '</td><td>' + p.job + '</td><td>' + (p.hours||'-') + '</td><td>' + (p.pay?'$'+p.pay:'-') + '</td></tr>';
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
      '<div class="summary-card"><div class="summary-value primary">$' + res.totalPay + '</div><div>本月預估薪金</div></div>' +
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

  callApi('login', email, p).then(function(res) {
    if (res && res.ok) {
      AUTH.token = res.token;
      AUTH.user = res.employee;
      localStorage.setItem('AUTH_TOKEN', res.token);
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
  localStorage.removeItem('AUTH_TOKEN');
  showView('login');
}

function doClockIn() {
  if (AUTH.user && String(AUTH.user.type || '').toLowerCase() === 'parttime') {
    showPartTimeClockInDialog();
    return;
  }

  var jobName = prompt('請輸入今日工作項目（可留空）：') || '';
  beginClockIn(jobName, '');
}

function showPartTimeClockInDialog() {
  var dialog = document.getElementById('clock-in-job-dialog');
  var select = document.getElementById('clock-in-assignment');
  var confirmButton = document.getElementById('confirm-clock-in-job');
  var help = document.getElementById('clock-in-job-help');
  if (!dialog || !select || !confirmButton) {
    showPunchMessage('工作選擇介面未能載入，請重新載入頁面。');
    return;
  }

  setPunchButtonsDisabled(true);
  callApi('getTodayWork', AUTH.token).then(function(workItems) {
    var hasAssignments = Array.isArray(workItems) && workItems.length > 0;
    select.dataset.hasOptions = hasAssignments ? 'true' : 'false';
    select.disabled = !hasAssignments;
    confirmButton.disabled = false;

    if (!hasAssignments) {
      select.innerHTML = '<option value="">今日沒有已安排工作（仍可不選工作打卡）</option>';
      if (help) help.textContent = '如今日臨時有工作，仍可打卡；工作項目會留空。';
    } else {
      select.innerHTML = '<option value="" selected disabled>請選擇今日工作</option>';
      workItems.forEach(function(item) {
        var details = [item.start + ' - ' + item.end, item.job, item.location ? '@' + item.location : '']
          .filter(Boolean).join(' · ');
        select.innerHTML += '<option value="' + escapeHtml(item.assignmentId) + '">' +
          escapeHtml(details) + '</option>';
      });
      confirmButton.disabled = true;
      if (help) help.textContent = '請選擇你今天實際進行的排班工作。';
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
    showPunchMessage('未能載入今日排班，請重試。');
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
  callApi('clockIn', AUTH.token, jobName, latitude, longitude, '', assignmentId).then(function(res) {
    setPunchUi(true, res.time, '上班打卡成功，已切換為下班打卡。');
    loadEmployeeHistory();
  }).catch(function() {
    loadPunchStatus();
  });
}

function doClockOut() {
  setPunchButtonsDisabled(true);
  showPunchMessage('正在取得 GPS 定位…');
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
    sendClockOut(String(latitude), String(longitude));
  }, function() {
    setPunchButtonsDisabled(false);
    showPunchMessage('未能取得 GPS 定位，請允許定位後重試；尚未完成下班打卡。');
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
}

function sendClockOut(latitude, longitude) {
  callApi('clockOut', AUTH.token, latitude, longitude, '').then(function(res) {
    setPunchUi(false, res.time, '下班打卡成功，已完成今日打卡。');
    loadEmployeeHistory();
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
  var status = document.getElementById('punch-status');
  if (clockInButton) {
    clockInButton.style.display = clockedIn ? 'none' : '';
    clockInButton.disabled = false;
  }
  if (clockOutButton) {
    clockOutButton.style.display = clockedIn ? '' : 'none';
    clockOutButton.disabled = false;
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
  ['btn-clock-in', 'btn-clock-out'].forEach(function(id) {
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
      return '<div class="today-work-item"><strong>' + item.job + '</strong> (' + item.start + ' - ' + item.end + ') ' + (item.location?'@'+item.location:'') + '</div>';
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
      var location = item.location ? ' @' + escapeHtml(item.location) : '';
      var note = item.note ? '；' + escapeHtml(item.note) : '';
      return '<div class="today-work-item">' + escapeHtml(item.date) + '　' + detail + ' ' + time + location + note + '</div>';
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
          var location = item.location ? ' @' + escapeHtml(item.location) : '';
          var note = item.note ? '；' + escapeHtml(item.note) : '';
          return '<div class="today-work-item">' + detail + ' ' + time + location + note + '</div>';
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
            '</td><td>' + (p.pay ? '$' + escapeHtml(p.pay) : '-') +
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
  updateClock();
  setInterval(updateClock, 1000);

  var loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.addEventListener('submit', handleLogin);

  var passwordSetupForm = document.getElementById('password-setup-form');
  if (passwordSetupForm) passwordSetupForm.addEventListener('submit', handlePasswordSetup);

  var employeeList = document.getElementById('admin-employee-list');
  if (employeeList) {
    employeeList.addEventListener('click', function(event) {
      var button = event.target.closest('.btn-send-password-setup');
      if (button && !button.disabled) sendEmployeePasswordSetup(button);
    });
  }

  ['btn-emp-logout', 'btn-admin-logout'].forEach(function(id) {
    var btn = document.getElementById(id);
    if (btn) btn.addEventListener('click', handleLogout);
  });

  var btnIn = document.getElementById('btn-clock-in');
  if (btnIn) btnIn.addEventListener('click', doClockIn);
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
      var hasAssignments = clockInAssignment.dataset.hasOptions === 'true';
      var assignmentId = clockInAssignment.value;
      if (hasAssignments && !assignmentId) return;
      clockInDialog.close('submit');
      beginClockIn('', assignmentId);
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

  var btnRefAssign = document.getElementById('btn-refresh-assign');
  if (btnRefAssign) btnRefAssign.addEventListener('click', loadAdminAssignments);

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

  var btnRefSettle = document.getElementById('btn-refresh-settle');
  if (btnRefSettle) btnRefSettle.addEventListener('click', loadAdminSettlements);

  var btnDoSettle = document.getElementById('btn-do-settle');
  if (btnDoSettle) btnDoSettle.addEventListener('click', doSettleMonth);

  var btnRefMyPunch = document.getElementById('btn-refresh-my-punches');
  if (btnRefMyPunch) btnRefMyPunch.addEventListener('click', loadMyPunches);

  var btnRefMySalary = document.getElementById('btn-refresh-my-salary');
  if (btnRefMySalary) btnRefMySalary.addEventListener('click', loadMySalary);

  var setupTokenMeta = document.querySelector('meta[name="password-setup-token"]');
  PASSWORD_SETUP_TOKEN = (setupTokenMeta && setupTokenMeta.content) ||
    new URLSearchParams(window.location.search).get('setupToken') || '';
  if (PASSWORD_SETUP_TOKEN) {
    localStorage.removeItem('AUTH_TOKEN');
    showPasswordSetup();
    return;
  }

  // 檢查登入 Session
  var savedToken = localStorage.getItem('AUTH_TOKEN');
  if (savedToken) {
    callApi('checkSession', savedToken).then(function(res) {
      if (res && res.ok) {
        AUTH.token = savedToken;
        AUTH.user = res.employee;
        showView();
      } else { showView('login'); }
    }).catch(function() { showView('login'); });
  } else { showView('login'); }
});
}

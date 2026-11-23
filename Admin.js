/**
 * Admin.js — 管理員後台邏輯 (完整版)
 */

// ==================== 1. 員工管理 ====================
function listEmployees(token) {
  requireAdmin_(token);
  return readAll_('Employees')
    .sort(function (a, b) { return String(a['員工編號']).localeCompare(String(b['員工編號'])); })
    .map(function (e) {
      return {
        empId: String(e['員工編號'] || ''),
        name: String(e['姓名'] || ''),
        username: String(e['登入帳號'] || ''),
        email: String(e['電郵'] || ''),
        phone: String(e['電話'] || ''),
        role: String(e['角色'] || 'user'),
        type: String(e['類型'] || 'fulltime'),
        status: String(e['狀態'] || 'active'),
        note: String(e['備註'] || '')
      };
    });
}

function saveEmployee(token, data) {
  requireAdmin_(token);
  if (!data.name) throw new Error('姓名為必填項。');

  var existing = data.empId ? findRow_('Employees', '員工編號', data.empId) : null;
  var email = String(data.email || (existing && existing['電郵']) || '').trim().toLowerCase();
  if (!email) throw new Error('電郵地址為必填項，員工會使用電郵登入。');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('請輸入有效的電郵地址。');

  var duplicateEmail = readAll_('Employees').some(function (employee) {
    return String(employee['電郵'] || '').trim().toLowerCase() === email &&
      String(employee['員工編號']) !== String(data.empId || '');
  });
  if (duplicateEmail) throw new Error('此電郵地址已被其他員工使用。');

  if (existing) {
    var patch = {
      '姓名': data.name,
      '登入帳號': email,
      '電郵': email,
      '電話': data.phone || '',
      '角色': data.role || 'user',
      '類型': data.type || 'fulltime',
      '狀態': data.status || existing['狀態'] || 'active',
      '備註': data.note || ''
    };
    if (data.newPassword) patch['密碼'] = hashPassword_(data.newPassword);
    updateRow_('Employees', existing.__row, patch);
    return { ok: true, msg: '員工資料已更新' };
  }

  var emps = readAll_('Employees');
  appendRow_('Employees', {
    '員工編號': genId_('E', emps.map(function (e) { return e['員工編號']; })),
    '姓名': data.name,
    '登入帳號': email,
    '密碼': data.password ? hashPassword_(data.password) : '',
    '電郵': email,
    '電話': data.phone || '',
    '角色': data.role || 'user',
    '類型': data.type || 'fulltime',
    '備註': data.note || '',
    '狀態': 'active',
    '建立時間': getNowStr_()
  });
  return { ok: true, msg: data.password ? '新員工已建立。' : '新員工已建立；請寄送密碼設定連結。' };
}

function deleteEmployee(token, empId) {
  requireAdmin_(token);
  var row = findRow_('Employees', '員工編號', empId);
  if (!row) return { ok: false, error: '找不到員工' };
  updateRow_('Employees', row.__row, { '狀態': 'inactive' });
  return { ok: true, msg: '已停用該員工' };
}

// ==================== 2. 工作項目管理 ====================
// listJobs 已移至 Payroll.js 作為 canonical 實作（供後台與 JSON API 共用），避免重複全域定義。

// ==================== 3. 工作排班管理 ====================
function listAssignments(token, date, empName) {
  requireAdmin_(token);
  var targetDate = date || getToday_();
  var nameQuery = String(empName || '').trim().toLowerCase();
  var rows = readAll_('Assignments');

  var filtered = rows.filter(function (a) {
    var matchDate = fmtDate_(a['日期']) === targetDate;
    var matchName = !nameQuery ||
      String(a['員工姓名'] || '').trim().toLowerCase().indexOf(nameQuery) !== -1;
    return matchDate && matchName;
  });

  filtered.sort(function (a, b) {
    return formatAssignmentTime_(a['開始時間']).localeCompare(formatAssignmentTime_(b['開始時間']));
  });

  return filtered.map(function (a) {
    return {
      assignId: String(a['指派編號'] || ''),
      empId: String(a['員工編號'] || ''),
      empName: String(a['員工姓名'] || ''),
      date: fmtDate_(a['日期']),
      job: String(a['工作名稱'] || ''),
      start: formatAssignmentTime_(a['開始時間']),
      end: formatAssignmentTime_(a['結束時間']),
      location: String(a['地點'] || ''),
      note: String(a['備註'] || '')
    };
  });
}

function formatAssignmentTime_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'HH:mm');
  }

  var time = String(value || '').trim();
  var match = time.match(/(?:^|\s)(\d{1,2}):(\d{2})(?::\d{2})?(?:\s|$)/);
  return match ? ('0' + match[1]).slice(-2) + ':' + match[2] : time;
}

// ==================== 4. 打卡紀錄查詢 ====================
function listAllPunches(token, month, empName) {
  requireAdmin_(token);
  var rows = readAll_('Attendance');
  var nameQuery = String(empName || '').trim().toLowerCase();
  var filtered;

  if (month === 'recent') {
    var today = getToday_();
    var startDate = new Date(today + 'T00:00:00');
    startDate.setDate(startDate.getDate() - 2);
    var start = fmtDate_(startDate);
    filtered = rows.filter(function (p) {
      var date = fmtDate_(p['日期']);
      var matchName = !nameQuery ||
        String(p['員工姓名'] || '').trim().toLowerCase().indexOf(nameQuery) !== -1;
      return date >= start && date <= today && matchName;
    });
  } else {
    var targetMonth = month || getMonth_(getToday_());
    filtered = rows.filter(function (p) {
      var rowMonth = getMonth_(p['日期']);
      var matchName = !nameQuery ||
        String(p['員工姓名'] || '').trim().toLowerCase().indexOf(nameQuery) !== -1;
      return rowMonth === targetMonth && matchName;
    });
  }

  filtered.sort(function (a, b) {
    var dateDiff = fmtDate_(b['日期']).localeCompare(fmtDate_(a['日期']));
    if (dateDiff) return dateDiff;
    var aTime = getPunchDateTime_(a).getTime();
    var bTime = getPunchDateTime_(b).getTime();
    if (aTime !== bTime) return bTime - aTime;
    return Number(b.__row || 0) - Number(a.__row || 0);
  });

  return filtered.map(function (p) {
    var timeStr = (p['時間'] instanceof Date) 
      ? Utilities.formatDate(p['時間'], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') 
      : String(p['時間'] || '');

    return {
      time: timeStr,
      empName: String(p['員工姓名'] || ''),
      empId: String(p['員工編號'] || ''),
      type: String(p['打卡類型'] || ''),
      job: String(p['工作名稱'] || ''),
      hours: String(p['時長(小時)'] || ''),
      pay: String(p['人工(元)'] || ''),
      mapsUrl: (p['經度'] && p['緯度']) ? ('https://www.google.com/maps?q=' + p['緯度'] + ',' + p['經度']) : '',
      hasGps: !!(p['經度'] && p['緯度'])
    };
  });
}

// ==================== 5. 月薪結算管理 ====================
function listSettlements(token, month) {
  requireAdmin_(token);
  var targetMonth = month || getMonth_(getToday_());
  var rows = readAll_('Settlements');

  var filtered = rows.filter(function (s) {
    return String(s['月份']) === targetMonth;
  });

  return filtered.map(function (s) {
    return {
      settleId: String(s['結算編號'] || ''),
      month: String(s['月份'] || ''),
      empId: String(s['員工編號'] || ''),
      empName: String(s['員工姓名'] || ''),
      jobCount: Number(s['工作次數'] || 0),
      totalHours: Number(s['總時數'] || 0),
      totalPay: Number(s['總薪金'] || 0),
      status: String(s['狀態'] || 'draft')
    };
  });
}

// settleMonth 已移至 Payroll.js 作為 canonical 實作（含實際結算計算與寫入），避免 stub 覆蓋。

// ==================== 6. 工具函式 ====================
function getSpreadsheetUrl(token) {
  requireAdmin_(token);
  return { ok: true, url: SpreadsheetApp.getActiveSpreadsheet().getUrl() };
}
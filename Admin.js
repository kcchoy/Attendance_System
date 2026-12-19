/**
 * Admin.js — 管理員後台邏輯 (完整版)
 */

// ==================== 1. 員工管理 ====================
function listEmployees(token) {
  requireAdmin_(token);
  return readAll_('Employees')
    .sort(function (a, b) { return String(a['員工編號']).localeCompare(String(b['員工編號'])); })
    .map(function (e) {
      var parsedBasePay = parseJobPay_(e['基本人工']);
      return {
        empId: String(e['員工編號'] || ''),
        name: String(e['姓名'] || ''),
        username: String(e['登入帳號'] || ''),
        email: String(e['電郵'] || ''),
        phone: String(e['電話'] || ''),
        role: String(e['角色'] || 'user'),
        type: String(e['類型'] || 'fulltime'),
        status: String(e['狀態'] || 'active'),
        defaultJobId: String(e['預設工作編號'] || ''),
        basePayMode: String(e['基本計薪方式'] || ''),
        basePay: isFinite(parsedBasePay) ? parsedBasePay : '',
        note: String(e['備註'] || '')
      };
    });
}

function saveEmployee(token, data) {
  var actor = requireAdmin_(token);
  data = data || {};
  if (!data.name) throw new Error('姓名為必填項。');

  var existing = data.empId ? findRow_('Employees', '員工編號', data.empId) : null;
  var email = String(data.email || (existing && existing['電郵']) || '').trim().toLowerCase();
  if (!email) throw new Error('電郵地址為必填項，員工會使用電郵登入。');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('請輸入有效的電郵地址。');

  // 保護超級系統管理員（kc@roller-school.org）：其他人不可修改，亦不可建立／冒用該電郵
  var targetIsSuperAdmin = (existing && isSuperAdmin_(existing)) || email === SUPER_ADMIN_EMAIL_;
  if (targetIsSuperAdmin && !isSuperAdmin_(actor)) {
    writeAuditLog_('ACCESS_DENIED', String((existing && existing['員工編號']) || email), '企圖修改或操作受保護系統管理員資料', actor);
    throw new Error('權限不足：其他人不可修改系統管理員（' + SUPER_ADMIN_EMAIL_ + '）的資料。');
  }
  if (existing && isSuperAdmin_(existing)) {
    if (email !== SUPER_ADMIN_EMAIL_) {
      throw new Error('系統管理員主電郵受保護，不可變更。');
    }
    if ((data.role || 'admin') !== 'admin') {
      throw new Error('系統管理員角色受保護，不可降級。');
    }
    if ((data.status || 'active') !== 'active') {
      throw new Error('系統管理員狀態受保護，不可停用。');
    }
  }

  var duplicateEmail = readAll_('Employees').some(function (employee) {
    return String(employee['電郵'] || '').trim().toLowerCase() === email &&
      String(employee['員工編號']) !== String(data.empId || '');
  });
  if (duplicateEmail) throw new Error('此電郵地址已被其他員工使用。');

  var defaultJobId = String(data.defaultJobId === undefined
    ? (existing && existing['預設工作編號'] || '')
    : data.defaultJobId).trim();
  if (defaultJobId && !findRow_('Jobs', '工作編號', defaultJobId)) {
    throw new Error('預設工作編號不存在於 Jobs。');
  }
  var basePayMode = String(data.basePayMode === undefined
    ? (existing && existing['基本計薪方式'] || '')
    : data.basePayMode).trim();
  var basePayInput = data.basePay === undefined
    ? (existing && existing['基本人工'])
    : data.basePay;
  var hasBasePay = basePayInput !== '' && basePayInput !== null && basePayInput !== undefined;
  var basePay = hasBasePay ? parseJobPay_(basePayInput) : '';
  if (basePayMode && !validPayMode_(basePayMode)) {
    throw new Error('基本計薪方式只支援按小時或按次。');
  }
  if (basePayMode && (!isFinite(basePay) || basePay < 0)) {
    throw new Error('請輸入有效的基本人工。');
  }
  if (!basePayMode && hasBasePay) throw new Error('請先選擇基本計薪方式。');

  if (existing) {
    var patch = {
      '姓名': data.name,
      '登入帳號': email,
      '電郵': email,
      '電話': data.phone || '',
      '角色': data.role || 'user',
      '類型': data.type || 'fulltime',
      '狀態': data.status || existing['狀態'] || 'active',
      '備註': data.note || '',
      '預設工作編號': defaultJobId,
      '基本計薪方式': basePayMode,
      '基本人工': basePay
    };
    if (data.newPassword) {
      validateNewPassword_(data.newPassword);
      patch['密碼'] = hashPassword_(data.newPassword);
    }
    updateRow_('Employees', existing.__row, patch);
    if (typeof writeAuditLog_ === 'function') {
      writeAuditLog_('EMPLOYEE_UPDATED', String(existing['員工編號']), '更新員工資料：' + data.name + '（角色=' + patch['角色'] + '、狀態=' + patch['狀態'] + '）' + (data.newPassword ? '，含重設密碼' : ''), actor);
    }
    return { ok: true, msg: '員工資料已更新' };
  }

  if (data.password) validateNewPassword_(data.password);
  var emps = readAll_('Employees');
  var newEmpId = genId_('E', emps.map(function (e) { return e['員工編號']; }));
  appendRow_('Employees', {
    '員工編號': newEmpId,
    '姓名': data.name,
    '登入帳號': email,
    '密碼': data.password ? hashPassword_(data.password) : '',
    '電郵': email,
    '電話': data.phone || '',
    '角色': data.role || 'user',
    '類型': data.type || 'fulltime',
    '備註': data.note || '',
    '狀態': 'active',
    '建立時間': getNowStr_(),
    '預設工作編號': defaultJobId,
    '基本計薪方式': basePayMode,
    '基本人工': basePay
  });
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_('EMPLOYEE_CREATED', newEmpId, '新增員工：' + data.name + '（' + email + '，角色=' + (data.role || 'user') + '）', actor);
  }
  return { ok: true, msg: data.password ? '新員工已建立。' : '新員工已建立；請寄送密碼設定連結。' };
}

function deleteEmployee(token, empId) {
  var actor = requireAdmin_(token);
  var row = findRow_('Employees', '員工編號', empId);
  if (!row) return { ok: false, error: '找不到員工' };
  if (isSuperAdmin_(row)) {
    writeAuditLog_('ACCESS_DENIED', String(empId), '企圖停用受保護系統管理員帳號', actor);
    throw new Error('權限不足：系統管理員（' + SUPER_ADMIN_EMAIL_ + '）帳號受保護，不可停用。');
  }
  updateRow_('Employees', row.__row, { '狀態': 'inactive' });
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_('EMPLOYEE_DISABLED', String(empId), '停用員工：' + (row['姓名'] || ''), actor);
  }
  return { ok: true, msg: '已停用該員工' };
}

// ==================== 2. 工作項目管理 ====================
// listJobs 已移至 Payroll.js 作為 canonical 實作（供後台與 JSON API 共用），避免重複全域定義。

// ==================== 3. 工作排班管理 ====================
function listAssignments(token, date, empName, unmatchedOnly) {
  requireAdmin_(token);
  var targetDate = date || getToday_();
  var nameQuery = String(empName || '').trim().toLowerCase();
  var onlyUnmatched = unmatchedOnly === true || unmatchedOnly === 'true' || unmatchedOnly === 1 || unmatchedOnly === '1';
  var today = getToday_();
  var rows = readAll_('Assignments');

  var filtered = rows.filter(function (a) {
    if (String(a['狀態'] || 'active') === 'cancelled') return false;
    var rowDate = fmtDate_(a['日期']);
    if (onlyUnmatched) {
      if (date ? (rowDate !== date) : (rowDate < today)) return false;
      if (String(a['員工編號'] || '').trim()) return false;
    } else {
      if (rowDate !== targetDate) return false;
    }
    var matchName = !nameQuery ||
      String(a['員工姓名'] || '').trim().toLowerCase().indexOf(nameQuery) !== -1;
    return matchName;
  });

  filtered.sort(function (a, b) {
    var dDiff = fmtDate_(a['日期']).localeCompare(fmtDate_(b['日期']));
    return dDiff || formatAssignmentTime_(a['開始時間']).localeCompare(formatAssignmentTime_(b['開始時間']));
  });

  var context = getPayrollContext_();
  return filtered.map(function (a) {
    var empId = String(a['員工編號'] || '');
    var employee = (context.employeeById[empId] || [])[0];
    var jobId = String(a['工作編號'] || (employee && employee['預設工作編號']) || '');
    var pay = getAssignmentPayByJobId_(
      jobId,
      a['開始時間'],
      a['結束時間'],
      empId,
      a,
      context
    );
    if (isPrivateCommissionAssignment_(a, jobId)) {
      pay = { payMode: '', payRate: 0, estimatedPay: 0, paySource: 'private_commission' };
    }
    var parsedCustomPay = parseJobPay_(a['自訂人工']);
    return {
      assignId: String(a['指派編號'] || ''),
      empId: String(a['員工編號'] || ''),
      empName: String(a['員工姓名'] || ''),
      date: fmtDate_(a['日期']),
      job: String(a['工作名稱'] || ''),
      jobId: jobId,
      start: formatAssignmentTime_(a['開始時間']),
      end: formatAssignmentTime_(a['結束時間']),
      payMode: pay.payMode,
      payRate: pay.payRate,
      estimatedPay: pay.estimatedPay,
      paySource: pay.paySource,
      customPayMode: String(a['自訂計薪方式'] || ''),
      customPay: isFinite(parsedCustomPay) ? parsedCustomPay : '',
      location: String(a['地點'] || ''),
      note: String(a['備註'] || '')
    };
  });
}

function assignEmployeeToAssignment(token, assignmentId, empId) {
  var actor = requireAdmin_(token);
  var assignment = findRow_('Assignments', '指派編號', assignmentId);
  if (!assignment) throw new Error('找不到該筆排班。');

  var targetEmpId = String(empId || '').trim();
  if (!targetEmpId) {
    updateRow_('Assignments', assignment.__row, {
      '員工編號': '',
      '員工姓名': ''
    });
    if (typeof writeAuditLog_ === 'function') {
      writeAuditLog_('ASSIGNMENT_UNASSIGNED', String(assignmentId), '清除排班指派員工', actor);
    }
    return { ok: true, msg: '已清除該筆排班的指派員工。' };
  }

  var employee = findRow_('Employees', '員工編號', targetEmpId);
  if (!employee || String(employee['狀態'] || 'active') !== 'active') {
    throw new Error('找不到有效的在職員工。');
  }
  updateRow_('Assignments', assignment.__row, {
    '員工編號': String(employee['員工編號']),
    '員工姓名': String(employee['姓名'] || '')
  });
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_('ASSIGNMENT_ASSIGNED', String(assignmentId), '指派給 ' + employee['員工編號'] + ' ' + (employee['姓名'] || ''), actor);
  }
  return { ok: true, msg: '已將排班指派給「' + employee['姓名'] + '」。' };
}

function updateAssignmentPay(token, assignmentId, data) {
  var actor = requireAdmin_(token);
  var assignment = findRow_('Assignments', '指派編號', assignmentId);
  if (!assignment) throw new Error('找不到該筆排班。');
  data = data || {};
  var payInput = data.pay === null || data.pay === undefined ? '' : String(data.pay).trim();
  if (!payInput) {
    updateRow_('Assignments', assignment.__row, {
      '自訂計薪方式': '',
      '自訂人工': ''
    });
    if (typeof writeAuditLog_ === 'function') {
      writeAuditLog_('ASSIGNMENT_PAY_CLEARED', String(assignmentId), '清除單堂自訂人工', actor);
    }
    return { ok: true, msg: '已清除該筆排班的單堂自訂人工。' };
  }
  var mode = normalizePayMode_(data.mode);
  var pay = parseJobPay_(payInput);
  if (!validPayMode_(mode)) throw new Error('單堂自訂計薪方式只支援按小時或按次。');
  if (!isFinite(pay) || pay < 0) throw new Error('請輸入有效的非負人工。');
  updateRow_('Assignments', assignment.__row, {
    '自訂計薪方式': mode,
    '自訂人工': pay
  });
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_('ASSIGNMENT_PAY_UPDATED', String(assignmentId), '更新單堂自訂人工：' + mode + ' $' + pay, actor);
  }
  return { ok: true, msg: '單堂自訂人工已更新。' };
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
      regularPay: Number(s['常規課堂人工(元)'] || 0),
      privateCommission: Number(s['私人班佣金(元)'] || 0),
      totalPay: Number(s['總薪金(元)'] || s['總薪金'] || 0),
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
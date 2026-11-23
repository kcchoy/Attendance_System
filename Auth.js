/**
 * Auth.gs — 登入與 Session 管理
 */

function getSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('AUTH_SECRET');
  if (!s) {
    s = Utilities.getUuid();
    props.setProperty('AUTH_SECRET', s);
  }
  return s;
}

function hashPassword_(pw, secret) {
  secret = secret || getSecret_();
  var signature = Utilities.computeHmacSignature(
    Utilities.MacAlgorithm.HMAC_SHA_256,
    String(pw),
    secret
  );
  return Utilities.base64Encode(signature);
}

function getEmployeeByUsername_(username) {
  var emps = readAll_('Employees');
  for (var i = 0; i < emps.length; i++) {
    if (String(emps[i]['登入帳號']) === String(username)) return emps[i];
  }
  return null;
}

function getEmployeeByEmail_(email) {
  var normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) return null;
  var employees = readAll_('Employees');
  var match = null;
  for (var i = 0; i < employees.length; i++) {
    if (String(employees[i]['電郵'] || '').trim().toLowerCase() !== normalizedEmail) continue;
    if (match) return null;
    match = employees[i];
  }
  return match;
}

function getEmployeeById_(empId) {
  return findRow_('Employees', '員工編號', empId);
}

function getActiveEmployees_() {
  return readAll_('Employees').filter(function (e) { return e['狀態'] === 'active'; });
}

function login(email, password) {
  var loginValue = String(email || '').trim();
  var emp = getEmployeeByEmail_(loginValue);
  if (!emp) {
    var legacyEmployee = getEmployeeByUsername_(loginValue);
    if (legacyEmployee && !String(legacyEmployee['電郵'] || '').trim()) emp = legacyEmployee;
  }
  if (!emp) return { ok: false, error: '帳號或密碼錯誤' };
  if (emp['狀態'] !== 'active') return { ok: false, error: '此帳號已被停用' };
  if (hashPassword_(password) !== emp['密碼']) return { ok: false, error: '帳號或密碼錯誤' };
  
  var token = Utilities.getUuid();
  var expires = new Date(Date.now() + 1000 * 60 * 60 * 8); // 8 小時有效
  appendRow_('Sessions', { token: token, empId: emp['員工編號'], expiresAt: expires });
  return { ok: true, token: token, employee: sanitizeEmployee_(emp) };
}

function checkSession(token) {
  var emp = validateSession_(token);
  return emp ? { ok: true, employee: sanitizeEmployee_(emp) } : { ok: false };
}

function validateSession_(token) {
  if (!token) return null;
  var rows = readAll_('Sessions');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i]['token']) === String(token)) {
      var exp = new Date(rows[i]['expiresAt']);
      if (exp.getTime() < Date.now()) {
        deleteRow_('Sessions', rows[i].__row);
        return null;
      }
      var emp = findRow_('Employees', '員工編號', rows[i]['empId']);
      if (emp && emp['狀態'] === 'active') return emp;
    }
  }
  return null;
}

function logout(token) {
  if (!token) return;
  var rows = readAll_('Sessions');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i]['token']) === String(token)) deleteRow_('Sessions', rows[i].__row);
  }
}

function requireAuth_(token) {
  var emp = validateSession_(token);
  if (!emp) throw new Error('未登入或登入已過期。');
  return emp;
}

function requireAdmin_(token) {
  var emp = requireAuth_(token);
  if (emp['角色'] !== 'admin') throw new Error('權限不足。');
  return emp;
}

function changePassword(token, empId, newPass) {
  var actor = requireAuth_(token);
  if (actor['員工編號'] !== empId && actor['角色'] !== 'admin') {
    throw new Error('無權修改此密碼。');
  }
  var row = findRow_('Employees', '員工編號', empId);
  if (!row) throw new Error('找不到該員工。');
  if (!newPass || String(newPass).length < 4) throw new Error('密碼最少 4 個字元。');
  updateRow_('Employees', row.__row, { '密碼': hashPassword_(newPass) });
  return '密碼已修改。';
}

function sendPasswordSetupEmail(token, empId) {
  requireAdmin_(token);
  var employee = findRow_('Employees', '員工編號', empId);
  if (!employee) throw new Error('找不到該員工。');
  if (employee['狀態'] !== 'active') throw new Error('員工帳號已停用，不能發送設定連結。');
  if (!employee['電郵']) throw new Error('員工尚未設定電郵地址。');

  var properties = PropertiesService.getScriptProperties();
  var frontendUrl = String(properties.getProperty('FRONTEND_URL') || '').trim();
  var webAppUrl = String(ScriptApp.getService().getUrl() || '').trim();
  var baseUrl = frontendUrl || webAppUrl;
  if (!baseUrl) throw new Error('找不到前端或 Web App 網址，請先部署 Web App 或設定 FRONTEND_URL。');

  var setupToken = Utilities.getUuid();
  var propertyKey = getPasswordSetupPropertyKey_(empId);
  var tokenHash = hashPassword_(setupToken);
  var expiresAt = Date.now() + 60 * 60 * 1000;
  var separator = baseUrl.indexOf('?') === -1 ? '?' : '&';
  var setupUrl = baseUrl + separator + 'setupToken=' + encodeURIComponent(setupToken);

  properties.setProperty(propertyKey, JSON.stringify({
    tokenHash: tokenHash,
    expiresAt: expiresAt
  }));

  try {
    MailApp.sendEmail({
      to: String(employee['電郵']),
      subject: '【員工打卡系統】設定登入密碼',
      body: '你好 ' + employee['姓名'] + '：\n\n請在一小時內使用以下連結設定登入密碼：\n' +
        setupUrl + '\n\n此連結只能使用一次。如非你本人要求，請忽略此郵件並聯絡管理員。'
    });
  } catch (error) {
    var saved = properties.getProperty(propertyKey);
    if (saved && JSON.parse(saved).tokenHash === tokenHash) {
      properties.deleteProperty(propertyKey);
    }
    throw new Error('設定連結電郵未能發送：' + error.message);
  }

  return { ok: true, msg: '密碼設定連結已寄到 ' + employee['電郵'] + '，一小時內有效。' };
}

function completePasswordSetup(setupToken, newPassword) {
  if (!setupToken) throw new Error('設定連結無效或已過期，請聯絡管理員重新發送。');
  if (!newPassword || String(newPassword).length < 10) {
    throw new Error('密碼最少需要 10 個字元。');
  }
  if (String(newPassword).length > 128) throw new Error('密碼不可超過 128 個字元。');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('密碼設定正在處理中，請稍後再試。');

  try {
    var properties = PropertiesService.getScriptProperties();
    var employees = readAll_('Employees');
    var matches = [];

    employees.forEach(function (employee) {
      var propertyKey = getPasswordSetupPropertyKey_(employee['員工編號']);
      var savedToken = properties.getProperty(propertyKey);
      if (!savedToken) return;

      var tokenData = JSON.parse(savedToken);
      if (tokenData.expiresAt < Date.now()) {
        properties.deleteProperty(propertyKey);
      } else if (tokenData.tokenHash === hashPassword_(setupToken)) {
        matches.push({ employee: employee, propertyKey: propertyKey });
      }
    });

    if (matches.length !== 1) throw new Error('設定連結無效或已過期，請聯絡管理員重新發送。');
    var match = matches[0];
    if (match.employee['狀態'] !== 'active') {
      properties.deleteProperty(match.propertyKey);
      throw new Error('此員工帳號已停用，不能設定密碼。');
    }

    updateRow_('Employees', match.employee.__row, { '密碼': hashPassword_(newPassword) });
    properties.deleteProperty(match.propertyKey);
    return { ok: true, msg: '密碼已設定，請使用新密碼登入。' };
  } finally {
    lock.releaseLock();
  }
}

function getPasswordSetupPropertyKey_(empId) {
  return 'PASSWORD_SETUP_' + String(empId || '');
}

/**
 * 臨時重置 Admin 密碼函式
 * 請將此段程式碼貼在 Auth.gs 最下方，並於上方點擊「執行」
 */
function resetAdminPassword() {
  var row = findRow_('Employees', '登入帳號', 'admin');
  if (!row) {
    appendRow_('Employees', {
      '員工編號': 'E0001',
      '姓名': '系統管理員',
      '登入帳號': 'admin',
      '密碼': hashPassword_('admin123'),
      '電郵': '', '電話': '', '角色': 'admin', '類型': 'fulltime',
      '備註': '重置管理員', '狀態': 'active', '建立時間': getNowStr_()
    });
    Logger.log('已建立 admin 帳號，加密密碼為：admin123');
  } else {
    updateRow_('Employees', row.__row, { '密碼': hashPassword_('admin123') });
    Logger.log('已成功將 admin 密碼重置並哈希加密為：admin123');
  }
}
function testLogin() {
  var result = login('admin', 'admin123');
  Logger.log('測試結果：' + JSON.stringify(result));
}

function forceFixAdmin() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('Employees');
  
  // 如果工作表不存在則重新初始化
  if (!sheet) {
    setupSheets();
    sheet = ss.getSheetByName('Employees');
  }

  var data = sheet.getDataRange().getValues();
  var targetHash = hashPassword_('admin123');
  var foundRow = -1;

  // 尋找登入帳號為 admin 的資料列（第 3 欄索引 2 為「登入帳號」）
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][2]).trim() === 'admin') {
      foundRow = i + 1;
      break;
    }
  }

  if (foundRow > 0) {
    // 直接更新該列的密碼 (第 4 欄 D) 與狀態 (第 10 欄 J)
    sheet.getRange(foundRow, 4).setValue(targetHash);
    sheet.getRange(foundRow, 10).setValue('active');
    Logger.log('已修復現有 admin 的密碼 Hash：' + targetHash);
  } else {
    // 新增 admin 資料列
    sheet.appendRow(['E0001', '系統管理員', 'admin', targetHash, '', '', 'admin', 'fulltime', '初始化', 'active', getNowStr_()]);
    Logger.log('已重新建立 admin 帳號，Hash：' + targetHash);
  }
}
/**
 * 全面診斷與一鍵重置腳本
 * 請將此段程式碼貼在 Auth.gs 最下方並執行 diagnoseAndFix
 */
function diagnoseAndFix() {
  Logger.log("=== 開始診斷員工打卡系統 ===");
  
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    Logger.log("❌ 錯誤：找不到綁定的 Google 試算表！");
    return;
  }
  
  // 1. 列出目前所有工作表名稱
  var sheetNames = ss.getSheets().map(function(s) { return s.getName(); });
  Logger.log("目前試算表內的工作表：" + sheetNames.join(", "));
  
  // 2. 取得或新建 Employees 工作表
  var sheet = ss.getSheetByName("Employees");
  if (!sheet) {
    sheet = ss.insertSheet("Employees");
  }
  
  // 3. 清空舊資料並重置標準欄位
  sheet.clear();
  
  var headers = ['員工編號', '姓名', '登入帳號', '密碼', '電郵', '電話', '角色', '類型', '備註', '狀態', '建立時間'];
  sheet.appendRow(headers);
  
  sheet.getRange(1, 1, 1, headers.length)
       .setBackground("#1a73e8")
       .setFontColor("#ffffff")
       .setFontWeight("bold");
  sheet.setFrozenRows(1);
  
  // 4. 計算當前密鑰與加密 Hash
  var cleanPassword = "admin123";
  var secret = getSecret_();
  var passHash = hashPassword_(cleanPassword, secret);
  
  Logger.log("AUTH_SECRET: " + secret);
  Logger.log("admin123 加密 Hash: " + passHash);
  
  // 5. 寫入乾淨的 admin 數據
  var adminRow = [
    "E0001", "系統管理員", "admin", passHash,
    "admin@company.com", "12345678", "admin", "fulltime",
    "系統預設", "active", getNowStr_()
  ];
  sheet.appendRow(adminRow);
  Logger.log("✅ 已成功重置 Employees 工作表並寫入 admin 帳號！");
  
  // 6. 執行登入測試
  var testResult = login("admin", "admin123");
  Logger.log("=== 登入測試結果 ===");
  Logger.log(JSON.stringify(testResult));
}
/**
 * seedTestData - 自動填入打卡系統測試數據
 */
function seedTestData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    Logger.log("錯誤：找不到綁定的 Google Sheet。");
    return;
  }

  // 確保基礎表格已建立
  setupSheets();

  var secret = getSecret_();
  var defaultPassHash = hashPassword_("123456", secret);
  var today = getToday_();

  // 1. 寫入測試員工 (Employees)
  var empSheet = ss.getSheetByName("Employees");
  var employees = [
    ["E0002", "張小明 (全職教練)", "staff01", defaultPassHash, "staff01@company.com", "91234567", "user", "fulltime", "全職測試帳號", "active", getNowStr_()],
    ["E0003", "李美麗 (兼職助教)", "staff02", defaultPassHash, "staff02@company.com", "98765432", "user", "parttime", "兼職按時薪測試", "active", getNowStr_()],
    ["E0004", "陳大文 (賽事裁判)", "staff03", defaultPassHash, "staff03@company.com", "96543210", "user", "parttime", "兼職按次計薪測試", "active", getNowStr_()]
  ];

  employees.forEach(function(emp) {
    if (!findRow_("Employees", "登入帳號", emp[2])) {
      empSheet.appendRow(emp);
    }
  });

  // 2. 寫入工作項目 (Jobs)
  var jobSheet = ss.getSheetByName("Jobs");
  var jobs = [
    ["J0001", "主教練", "per_hour", 200, "active", "按小時計算 HK$200/hr"],
    ["J0002", "助理教練", "per_hour", 120, "active", "按小時計算 HK$120/hr"],
    ["J0003", "賽事工作人員", "per_time", 500, "active", "按次計算 HK$500/次"],
    ["J0004", "行政後勤", "per_hour", 80, "active", "按小時計算 HK$80/hr"]
  ];

  jobs.forEach(function(job) {
    if (!findRow_("Jobs", "工作編號", job[0])) {
      jobSheet.appendRow(job);
    }
  });

  // 3. 寫入今日工作指派 (Assignments)
  var assignSheet = ss.getSheetByName("Assignments");
  var assignments = [
    ["A0001", "E0002", "張小明 (全職教練)", today, "主教練", "09:00", "12:00", "九龍場館 A區", "", "active", "上午常規班"],
    ["A0002", "E0003", "李美麗 (兼職助教)", today, "助理教練", "14:00", "18:00", "九龍場館 B區", "", "active", "下午特訓班"]
  ];

  assignments.forEach(function(ass) {
    if (!findRow_("Assignments", "指派編號", ass[0])) {
      assignSheet.appendRow(ass);
    }
  });

  // 4. 寫入示範打卡紀錄 (Attendance)
  var attSheet = ss.getSheetByName("Attendance");
  var punches = [
    ["P0001", today + " 08:58", today, "E0002", "張小明 (全職教練)", "入", "J0001", "主教練", "22.3193", "114.1694", "九龍公園場館", "", "", "準時上班"],
    ["P0002", today + " 12:02", today, "E0002", "張小明 (全職教練)", "出", "J0001", "主教練", "", "", "", 3.07, 614, "正常下班"],
    ["P0003", today + " 13:55", today, "E0003", "李美麗 (兼職助教)", "入", "J0002", "助理教練", "22.3193", "114.1694", "九龍公園場館", "", "", "準時上班"],
    ["P0004", today + " 17:58", today, "E0003", "李美麗 (兼職助教)", "出", "J0002", "助理教練", "", "", "", 4.05, 486, "正常下班"]
  ];

  punches.forEach(function(p) {
    if (!findRow_("Attendance", "記錄編號", p[0])) {
      attSheet.appendRow(p);
    }
  });

  Logger.log("✅ 測試數據自動生成完畢！");
}
/**
 * 重置並修復 Attendance 工作表欄位錯位問題
 */
function fixAttendanceSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("Attendance");
  if (!sheet) {
    sheet = ss.insertSheet("Attendance");
  }

  // 1. 清空舊的錯位資料
  sheet.clear();

  // 2. 寫入標準 14 個欄位標頭
  var correctHeaders = [
    '記錄編號', '時間', '日期', '員工編號', '員工姓名', 
    '打卡類型', '工作編號', '工作名稱', '經度', '緯度', 
    '地址', '時長(小時)', '人工(元)', '備註'
  ];
  sheet.appendRow(correctHeaders);

  // 3. 標頭美化（藍底白字、置中、凍結首行）
  var headerRange = sheet.getRange(1, 1, 1, correctHeaders.length);
  headerRange.setBackground("#1a73e8")
             .setFontColor("#ffffff")
             .setFontWeight("bold")
             .setHorizontalAlignment("center");
  sheet.setFrozenRows(1);

  // 4. 重新寫入正確對齊的測試打卡數據
  var today = getToday_();
  var punches = [
    ["P0001", today + " 08:58", today, "E0002", "張小明 (全職教練)", "入", "J0001", "主教練", "22.3193", "114.1694", "九龍公園場館", "", "", "準時上班"],
    ["P0002", today + " 12:02", today, "E0002", "張小明 (全職教練)", "出", "J0001", "主教練", "", "", "", 3.07, 614, "正常下班"],
    ["P0003", today + " 13:55", today, "E0003", "李美麗 (兼職助教)", "入", "J0002", "助理教練", "22.3193", "114.1694", "九龍公園場館", "", "", "準時上班"],
    ["P0004", today + " 17:58", today, "E0003", "李美麗 (兼職助教)", "出", "J0002", "助理教練", "", "", "", 4.05, 486, "正常下班"]
  ];

  punches.forEach(function(p) {
    sheet.appendRow(p);
  });

  // 5. 自動調整欄寬
  for (var col = 1; col <= correctHeaders.length; col++) {
    sheet.autoResizeColumn(col);
  }

  Logger.log("✅ Attendance 工作表已成功修復並對齊欄位！");
}

/**
 * 測試打卡紀錄讀取
 */
function testListPunches() {
  var data = readAll_('Attendance');
  Logger.log('Attendance 總筆數：' + data.length);
  if (data.length > 0) {
    Logger.log('第一筆日期原始值：' + data[0]['日期']);
    Logger.log('getMonth_ 解析月份：' + getMonth_(data[0]['日期']));
  }
  var res = listAllPunches(null, '2026-11', '');
  Logger.log('2026-11 查詢結果筆數：' + res.length);
  Logger.log('回傳結果：' + JSON.stringify(res));
}
/**
 * 測試發送日曆邀請
 */
function testSendInvite() {
  // 測試 A0001 排班紀錄
  var res = sendCalendarInviteToEmployee(null, 'A0001');
  Logger.log('測試結果：' + JSON.stringify(res));
}
/**
 * 測試從 Google 日曆同步行程至 Assignments
 */
function testSyncCalendar() {
  // 同步已設定日曆未來 3 個月的行程
  var res = syncCalendarToAssignments_(null, null);
  Logger.log('同步測試結果：' + JSON.stringify(res));
}
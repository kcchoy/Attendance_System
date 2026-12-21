/**
 * Auth.gs — 登入、密碼雜湊（SHA-256 + Salt + Pepper）、防爆破鎖定與 Session 管理
 */

var SESSION_TTL_SECONDS_ = 12 * 60 * 60; // 一般登入 12 小時滾動過期
var SESSION_REMEMBER_TTL_SECONDS_ = 7 * 24 * 60 * 60; // 記住此裝置 7 天滾動過期
var CACHE_MAX_TTL_SECONDS_ = 6 * 60 * 60; // GAS CacheService 單次上限 6 小時
var SESSION_SHEET_REFRESH_MS_ = 15 * 60 * 1000; // 減少 Sessions 表寫入頻率
var SESSION_CLOCKED_IN_GRACE_MS_ = 24 * 60 * 60 * 1000; // 已上班打卡未收工寬限期（24 小時內不踢登出）
var SSO_TICKET_TTL_SECONDS_ = 180; // 一次性 SSO 交換碼 180 秒有效（用完即毀，支援背景預載）
var SSO_ALLOWED_APPS_ = {
  students: { fullTimeOnly: true },
  receipt:  { fullTimeOnly: true },
  sales:    { fullTimeOnly: true },
  skatelog: { fullTimeOnly: false }
};
var LOGIN_MAX_ATTEMPTS_ = 5;
var LOGIN_LOCK_SECONDS_ = 15 * 60; // 15 分鐘鎖定
var PASSWORD_MIN_LENGTH_ = 10;
var PASSWORD_MAX_LENGTH_ = 128;
var DEFAULT_FRONTEND_URL_ = 'https://attendance.roller-school.org/';
var SUPER_ADMIN_EMAIL_ = 'kc@roller-school.org';

function isFullTimeEmployee_(emp) {
  if (!emp) return false;
  var t = String(emp['類型'] || emp.type || '').trim().toLowerCase();
  return t === 'fulltime' || t === 'full-time' || t === 'full_time' || t === 'ft' || t === '全職';
}

function isSuperAdmin_(emp) {
  if (!emp) return false;
  var email = String(emp['電郵'] || emp.email || '').trim().toLowerCase();
  var username = String(emp['登入帳號'] || emp.username || '').trim().toLowerCase();
  return email === SUPER_ADMIN_EMAIL_ || username === SUPER_ADMIN_EMAIL_;
}

function revokeEmployeeSessions_(empId, keepTokenHash) {
  var targetId = String(empId || '');
  if (!targetId) return;
  var cache = getScriptCacheSafe_();
  var rows = readAll_('Sessions');
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i]['empId']) !== targetId) continue;
    var storedHash = String(rows[i]['token'] || '');
    if (keepTokenHash && storedHash === keepTokenHash) continue;
    if (cache && storedHash) {
      try { cache.remove('SESSION_' + storedHash); } catch (e) {}
    }
    deleteRow_('Sessions', rows[i].__row);
  }
}

function getFrontendUrl_() {
  var configured = '';
  try {
    configured = String(PropertiesService.getScriptProperties().getProperty('FRONTEND_URL') || '').trim();
  } catch (e) {}
  if (configured && configured.indexOf('script.google.com') === -1) {
    return configured;
  }
  return DEFAULT_FRONTEND_URL_;
}

function getSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('AUTH_SECRET');
  if (!s) {
    s = Utilities.getUuid();
    props.setProperty('AUTH_SECRET', s);
  }
  return s;
}

function getPepper_() {
  var props = PropertiesService.getScriptProperties();
  var p = props.getProperty('AUTH_PEPPER');
  if (!p) {
    p = sha256Hex_(Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now());
    props.setProperty('AUTH_PEPPER', p);
  }
  return p;
}

function generateSalt_() {
  return sha256Hex_(Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Math.random() + ':' + Date.now()).slice(0, 32);
}

function hashPasswordLegacy_(pw, secret) {
  secret = secret || getSecret_();
  var signature = Utilities.computeHmacSignature(
    Utilities.MacAlgorithm.HMAC_SHA_256,
    String(pw),
    secret
  );
  return Utilities.base64Encode(signature);
}

function hashPasswordWithSaltPepper_(plainText, salt, pepper) {
  var usePepper = pepper || getPepper_();
  return sha256Hex_(usePepper + ':' + String(salt) + ':' + String(plainText));
}

function hashPassword_(plainText) {
  var salt = generateSalt_();
  var digest = hashPasswordWithSaltPepper_(plainText, salt);
  return 'v2$' + salt + '$' + digest;
}

function verifyPassword_(plainText, storedHash) {
  var stored = String(storedHash || '');
  if (!stored || plainText === null || plainText === undefined) {
    return { valid: false, needsUpgrade: false };
  }
  if (stored.indexOf('v2$') === 0) {
    var parts = stored.split('$');
    if (parts.length !== 3 || !parts[1] || !parts[2]) {
      return { valid: false, needsUpgrade: false };
    }
    var expected = hashPasswordWithSaltPepper_(String(plainText), parts[1]);
    return { valid: constantTimeEqual_(expected, parts[2]), needsUpgrade: false };
  }
  // 向下相容舊版 HMAC-SHA-256（登入成功後自動無痛升級為 v2）
  var legacy = hashPasswordLegacy_(String(plainText));
  if (constantTimeEqual_(legacy, stored)) {
    return { valid: true, needsUpgrade: true };
  }
  return { valid: false, needsUpgrade: false };
}

function hashSetupToken_(setupToken) {
  return sha256Hex_(getPepper_() + ':setup:' + String(setupToken || ''));
}

function validateNewPassword_(pw) {
  var str = pw === null || pw === undefined ? '' : String(pw);
  if (str.length < PASSWORD_MIN_LENGTH_) {
    throw new Error('密碼最少需要 ' + PASSWORD_MIN_LENGTH_ + ' 個字元。');
  }
  if (str.length > PASSWORD_MAX_LENGTH_) {
    throw new Error('密碼不可超過 ' + PASSWORD_MAX_LENGTH_ + ' 個字元。');
  }
}

function getScriptCacheSafe_() {
  try {
    if (typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
      return CacheService.getScriptCache();
    }
  } catch (e) {}
  return null;
}

function getLoginRateKey_(prefix, identifier) {
  var normalized = String(identifier || '').trim().toLowerCase();
  return prefix + '_' + sha256Hex_(normalized).slice(0, 48);
}

function isLoginLocked_(identifier) {
  var cache = getScriptCacheSafe_();
  if (!cache) return false;
  try {
    return !!cache.get(getLoginRateKey_('LOGIN_LOCK', identifier));
  } catch (e) {
    return false;
  }
}

function recordLoginFailure_(identifier) {
  var cache = getScriptCacheSafe_();
  if (!cache) return { count: 1, locked: false };
  try {
    var failKey = getLoginRateKey_('LOGIN_FAIL', identifier);
    var count = Number(cache.get(failKey) || 0) + 1;
    cache.put(failKey, String(count), LOGIN_LOCK_SECONDS_);
    if (count >= LOGIN_MAX_ATTEMPTS_) {
      cache.put(getLoginRateKey_('LOGIN_LOCK', identifier), '1', LOGIN_LOCK_SECONDS_);
      return { count: count, locked: true };
    }
    return { count: count, locked: false };
  } catch (e) {
    return { count: 1, locked: false };
  }
}

function clearLoginFailures_(identifier) {
  var cache = getScriptCacheSafe_();
  if (!cache) return;
  try {
    cache.removeAll([
      getLoginRateKey_('LOGIN_FAIL', identifier),
      getLoginRateKey_('LOGIN_LOCK', identifier)
    ]);
  } catch (e) {}
}

function generateSessionToken_() {
  return sha256Hex_(
    Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now() + ':' + Math.random()
  );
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

function login(email, password, rememberDevice) {
  var loginValue = String(email || '').trim();
  var rateId = loginValue.toLowerCase();
  if (!loginValue || password === null || password === undefined || String(password) === '') {
    return { ok: false, error: '帳號或密碼錯誤' };
  }

  if (isLoginLocked_(rateId)) {
    writeAuditLog_('LOGIN_LOCKED', loginValue, '帳號處於 15 分鐘鎖定期內，已拒絕登入嘗試', null);
    return { ok: false, error: '登入失敗次數過多，請於 15 分鐘後再試' };
  }

  var emp = getEmployeeByEmail_(loginValue);
  if (!emp) {
    var legacyEmployee = getEmployeeByUsername_(loginValue);
    if (legacyEmployee && !String(legacyEmployee['電郵'] || '').trim()) emp = legacyEmployee;
  }

  var failReason = '';
  var check = { valid: false, needsUpgrade: false };
  if (!emp) {
    failReason = '查無帳號';
  } else if (emp['狀態'] !== 'active') {
    failReason = '帳號已停用';
  } else {
    check = verifyPassword_(password, emp['密碼']);
    if (!check.valid) failReason = '密碼錯誤';
  }

  if (failReason) {
    var failState = recordLoginFailure_(rateId);
    writeAuditLog_(
      failState.locked ? 'LOGIN_LOCKED' : 'LOGIN_FAILED',
      loginValue,
      failReason + '（連續失敗 ' + failState.count + ' 次）',
      emp || { email: loginValue, role: 'anonymous' }
    );
    if (failState.locked) {
      return { ok: false, error: '登入失敗次數過多，帳號已鎖定 15 分鐘' };
    }
    return { ok: false, error: '帳號或密碼錯誤' };
  }

  clearLoginFailures_(rateId);

  // 無痛將舊版 HMAC-SHA-256 密碼雜湊升級為 v2（獨立 Salt + Pepper）
  if (check.needsUpgrade) {
    try {
      updateRow_('Employees', emp.__row, { '密碼': hashPassword_(String(password)) });
    } catch (e) {}
  }

  var remember = Boolean(rememberDevice);
  var ttlSec = remember ? SESSION_REMEMBER_TTL_SECONDS_ : SESSION_TTL_SECONDS_;
  var cacheTtl = Math.min(ttlSec, CACHE_MAX_TTL_SECONDS_);
  var token = generateSessionToken_();
  var tokenHash = sha256Hex_(token);
  var expiresAtMs = Date.now() + ttlSec * 1000;
  var cache = getScriptCacheSafe_();
  if (cache) {
    try {
      cache.put('SESSION_' + tokenHash, JSON.stringify({
        empId: String(emp['員工編號']),
        expiresAt: expiresAtMs,
        ttlSec: ttlSec,
        remember: remember
      }), cacheTtl);
    } catch (e) {}
  }
  // Sessions 表僅儲存 Token Hash（不存明文 Token），作為跨 6 小時與快取驅逐的持久備援
  appendRow_('Sessions', {
    token: tokenHash,
    empId: emp['員工編號'],
    expiresAt: new Date(expiresAtMs)
  });

  writeAuditLog_(
    'LOGIN_SUCCESS',
    String(emp['員工編號']),
    '登入成功' + (remember ? '（記住此裝置 7 天）' : '（12 小時）') + (check.needsUpgrade ? '（密碼雜湊已自動升級）' : ''),
    emp
  );
  return {
    ok: true,
    token: token,
    expiresAt: expiresAtMs,
    rememberDevice: remember,
    employee: sanitizeEmployee_(emp),
    ssoTickets: issueAllSsoTicketsForEmployee_(emp)
  };
}

function checkSession(token) {
  var emp = validateSession_(token);
  return emp ? {
    ok: true,
    employee: sanitizeEmployee_(emp),
    ssoTickets: issueAllSsoTicketsForEmployee_(emp)
  } : { ok: false };
}

/**
 * 一次為該員工權限內所有子系統簽發一次性 SSO Ticket（單次 cache.putAll 零額外延遲）
 */
function issueAllSsoTicketsForEmployee_(emp) {
  var tickets = {};
  if (!emp) return tickets;
  var cache = getScriptCacheSafe_();
  if (!cache) return tickets;
  var isFt = isFullTimeEmployee_(emp);
  var empId = String(emp['員工編號']);
  var now = Date.now();
  var batch = {};
  var keys = Object.keys(SSO_ALLOWED_APPS_);
  for (var i = 0; i < keys.length; i++) {
    var appKey = keys[i];
    var rule = SSO_ALLOWED_APPS_[appKey];
    if (rule.fullTimeOnly && !isFt) continue;
    var t = generateSessionToken_();
    tickets[appKey] = t;
    batch['SSO_TKT_' + sha256Hex_(t)] = JSON.stringify({
      empId: empId,
      targetApp: appKey,
      createdAt: now
    });
  }
  try {
    if (Object.keys(batch).length > 0) {
      cache.putAll(batch, SSO_TICKET_TTL_SECONDS_);
    }
  } catch (e) {
    return {};
  }
  return tickets;
}

/**
 * 簽發一次性短效 SSO 交換碼（60 秒有效、用完即毀，供 work.roller-school.org 單一登入切換子系統）
 */
function issueSsoTicket(token, targetApp) {
  var emp = requireAuth_(token);
  var appKey = String(targetApp || '').trim().toLowerCase();
  var rule = SSO_ALLOWED_APPS_[appKey];
  if (!rule) {
    return { ok: false, error: '不支援的目標系統' };
  }
  if (rule.fullTimeOnly && !isFullTimeEmployee_(emp)) {
    writeAuditLog_('ACCESS_DENIED', appKey, '兼職員工嘗試 SSO 進入僅限全職系統：' + appKey, emp);
    return { ok: false, error: '本系統只限全職（full-time）職員登入' };
  }

  var cache = getScriptCacheSafe_();
  if (!cache) {
    return { ok: false, error: '認證快取暫時無法使用，請稍後再試' };
  }
  var ticket = generateSessionToken_();
  var ticketHash = sha256Hex_(ticket);
  cache.put('SSO_TKT_' + ticketHash, JSON.stringify({
    empId: String(emp['員工編號']),
    targetApp: appKey,
    createdAt: Date.now()
  }), SSO_TICKET_TTL_SECONDS_);

  return {
    ok: true,
    ticket: ticket,
    targetApp: appKey,
    expiresIn: SSO_TICKET_TTL_SECONDS_
  };
}

/**
 * 兌換一次性 SSO 交換碼（原子讀取並立即銷毀，絕不可重複使用）
 */
function redeemSsoTicket(ticket, targetApp) {
  var ticketStr = String(ticket || '').trim();
  var appKey = String(targetApp || '').trim().toLowerCase();
  var rule = SSO_ALLOWED_APPS_[appKey];
  if (!ticketStr || ticketStr.length < 32 || !rule) {
    return { ok: false, error: '單一登入憑證無效或已過期，請重新整理入口頁' };
  }

  var cache = getScriptCacheSafe_();
  if (!cache) {
    return { ok: false, error: '認證快取暫時無法使用，請稍後再試' };
  }

  var key = 'SSO_TKT_' + sha256Hex_(ticketStr);
  var raw = null;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    return { ok: false, error: '驗證繁忙，請稍後再試' };
  }
  try {
    raw = cache.get(key);
    if (raw) cache.remove(key);
  } finally {
    lock.releaseLock();
  }

  if (!raw) {
    return { ok: false, error: '單一登入憑證已過期或已被使用，請重新點選系統' };
  }

  var data = null;
  try { data = JSON.parse(raw); } catch (e) {}
  if (!data || !data.empId || data.targetApp !== appKey) {
    return { ok: false, error: '單一登入憑證與目標系統不符' };
  }

  var emp = findRow_('Employees', '員工編號', data.empId);
  if (!emp || emp['狀態'] !== 'active') {
    return { ok: false, error: '此員工帳號已停用，請聯絡管理員' };
  }
  if (rule.fullTimeOnly && !isFullTimeEmployee_(emp)) {
    writeAuditLog_('ACCESS_DENIED', appKey, '兼職員工嘗試兌換僅限全職系統憑證：' + appKey, emp);
    return { ok: false, error: '本系統只限全職（full-time）職員登入' };
  }

  writeAuditLog_('SSO_LOGIN', appKey, '透過單一登入進入系統：' + appKey, emp);
  return { ok: true, employee: sanitizeEmployee_(emp) };
}

function isEmployeeCurrentlyClockedIn_(empId) {
  try {
    if (typeof getLastEmployeePunch_ !== 'function') return false;
    var lastPunch = getLastEmployeePunch_(empId, readAll_('Attendance'));
    return !!(lastPunch && String(lastPunch['打卡類型'] || '').trim() === '入');
  } catch (e) {
    return false;
  }
}

function validateSession_(token) {
  if (!token) return null;
  var tokenStr = String(token);
  var tokenHash = sha256Hex_(tokenStr);
  var now = Date.now();
  var cache = getScriptCacheSafe_();

  if (cache) {
    try {
      var cached = cache.get('SESSION_' + tokenHash);
      if (cached) {
        var data = JSON.parse(cached);
        if (data && data.empId && Number(data.expiresAt) > now) {
          var cachedEmp = findRow_('Employees', '員工編號', data.empId);
          if (cachedEmp && cachedEmp['狀態'] === 'active') {
            var ttlSec = Number(data.ttlSec) || SESSION_TTL_SECONDS_;
            var nextExp = Math.max(Number(data.expiresAt), now + ttlSec * 1000);
            cache.put('SESSION_' + tokenHash, JSON.stringify({
              empId: String(data.empId),
              expiresAt: nextExp,
              ttlSec: ttlSec,
              remember: !!data.remember
            }), Math.min(ttlSec, CACHE_MAX_TTL_SECONDS_));
            return cachedEmp;
          }
          cache.remove('SESSION_' + tokenHash);
          return null;
        }
      }
    } catch (e) {}
  }

  var rows = readAll_('Sessions');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i]['token']) === tokenHash) {
      var exp = new Date(rows[i]['expiresAt']);
      var emp = findRow_('Employees', '員工編號', rows[i]['empId']);
      var isExpired = isNaN(exp.getTime()) || exp.getTime() < now;
      if (isExpired) {
        var withinGrace = !isNaN(exp.getTime()) && (now - exp.getTime()) <= SESSION_CLOCKED_IN_GRACE_MS_;
        if (withinGrace && emp && emp['狀態'] === 'active' && isEmployeeCurrentlyClockedIn_(emp['員工編號'])) {
          var extendedExpMs = now + SESSION_TTL_SECONDS_ * 1000;
          try { updateRow_('Sessions', rows[i].__row, { expiresAt: new Date(extendedExpMs) }); } catch (e) {}
          if (cache) {
            try {
              cache.put('SESSION_' + tokenHash, JSON.stringify({
                empId: String(emp['員工編號']),
                expiresAt: extendedExpMs,
                ttlSec: SESSION_TTL_SECONDS_,
                remember: false
              }), Math.min(SESSION_TTL_SECONDS_, CACHE_MAX_TTL_SECONDS_));
            } catch (e) {}
          }
          return emp;
        }
        deleteRow_('Sessions', rows[i].__row);
        return null;
      }
      if (emp && emp['狀態'] === 'active') {
        var isRemember = (exp.getTime() - now) > (SESSION_TTL_SECONDS_ * 1000);
        var sheetTtlSec = isRemember ? SESSION_REMEMBER_TTL_SECONDS_ : SESSION_TTL_SECONDS_;
        var newExpMs = Math.max(exp.getTime(), now + sheetTtlSec * 1000);
        if (newExpMs - exp.getTime() > SESSION_SHEET_REFRESH_MS_) {
          try { updateRow_('Sessions', rows[i].__row, { expiresAt: new Date(newExpMs) }); } catch (e) {}
        }
        if (cache) {
          try {
            cache.put('SESSION_' + tokenHash, JSON.stringify({
              empId: String(emp['員工編號']),
              expiresAt: newExpMs,
              ttlSec: sheetTtlSec,
              remember: isRemember
            }), Math.min(sheetTtlSec, CACHE_MAX_TTL_SECONDS_));
          } catch (e) {}
        }
        return emp;
      }
    }
  }
  return null;
}

function logout(token) {
  if (!token) return;
  var tokenStr = String(token);
  var tokenHash = sha256Hex_(tokenStr);
  var actor = validateSession_(tokenStr);
  var cache = getScriptCacheSafe_();
  if (cache) {
    try { cache.remove('SESSION_' + tokenHash); } catch (e) {}
  }
  var rows = readAll_('Sessions');
  for (var i = rows.length - 1; i >= 0; i--) {
    var stored = String(rows[i]['token']);
    if (stored === tokenHash || stored === tokenStr) {
      deleteRow_('Sessions', rows[i].__row);
    }
  }
  if (actor) {
    writeAuditLog_('LOGOUT', String(actor['員工編號']), '使用者登出', actor);
  }
}

function requireAuth_(token) {
  var emp = validateSession_(token);
  if (!emp) throw new Error('UNAUTHORIZED: 未登入或登入已過期。');
  return emp;
}

function requireAdmin_(token) {
  var emp = requireAuth_(token);
  if (emp['角色'] !== 'admin') throw new Error('權限不足。');
  return emp;
}

function changePassword(token, empId, newPass, currentPass) {
  var actor = requireAuth_(token);
  var targetId = String(empId || actor['員工編號'] || '');
  var isSelf = String(actor['員工編號']) === targetId;
  if (!isSelf && actor['角色'] !== 'admin') {
    throw new Error('無權修改此密碼。');
  }
  var row = findRow_('Employees', '員工編號', targetId);
  if (!row) throw new Error('找不到該員工。');
  if (isSuperAdmin_(row) && !isSuperAdmin_(actor)) {
    writeAuditLog_('ACCESS_DENIED', targetId, '企圖修改受保護系統管理員密碼', actor);
    throw new Error('權限不足：只有系統管理員本人可以修改此帳號密碼。');
  }
  if (isSelf && row['密碼']) {
    if (!currentPass || !verifyPassword_(currentPass, row['密碼']).valid) {
      throw new Error('目前密碼不正確。');
    }
  }
  validateNewPassword_(newPass);
  updateRow_('Employees', row.__row, { '密碼': hashPassword_(newPass) });
  revokeEmployeeSessions_(targetId, isSelf ? sha256Hex_(String(token)) : '');
  writeAuditLog_('PASSWORD_CHANGED', targetId, isSelf ? '自行修改密碼' : '管理員修改密碼', actor);
  return { ok: true, msg: '密碼已修改。' };
}

function issuePasswordSetupEmail_(employee, subjectText) {
  var properties = PropertiesService.getScriptProperties();
  var baseUrl = getFrontendUrl_();
  if (!baseUrl) throw new Error('找不到前端網址，請先設定 FRONTEND_URL。');

  var empId = String(employee['員工編號']);
  var setupToken = generateSessionToken_();
  var propertyKey = getPasswordSetupPropertyKey_(empId);
  var tokenHash = hashSetupToken_(setupToken);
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
      subject: subjectText || '【員工打卡系統】設定登入密碼',
      body: '你好 ' + employee['姓名'] + '：\n\n請在一小時內使用以下連結設定登入密碼：\n' +
        setupUrl + '\n\n此連結只能使用一次。如非你本人要求，請忽略此郵件並聯絡系統管理員。'
    });
  } catch (error) {
    var saved = properties.getProperty(propertyKey);
    if (saved && JSON.parse(saved).tokenHash === tokenHash) {
      properties.deleteProperty(propertyKey);
    }
    throw new Error('設定連結電郵未能發送：' + error.message);
  }
}

function sendPasswordSetupEmail(token, empId) {
  var actor = requireAdmin_(token);
  var employee = findRow_('Employees', '員工編號', empId);
  if (!employee) throw new Error('找不到該員工。');
  if (isSuperAdmin_(employee) && !isSuperAdmin_(actor)) {
    writeAuditLog_('ACCESS_DENIED', String(empId), '企圖對受保護系統管理員發送密碼設定連結', actor);
    throw new Error('權限不足：只有系統管理員本人可以發送此帳號的密碼設定連結。');
  }
  if (employee['狀態'] !== 'active') throw new Error('員工帳號已停用，不能發送設定連結。');
  if (!employee['電郵']) throw new Error('員工尚未設定電郵地址。');

  issuePasswordSetupEmail_(employee, '【員工打卡系統】設定登入密碼');
  writeAuditLog_('PASSWORD_SETUP_SENT', String(empId), '已寄送密碼設定連結至 ' + employee['電郵'], actor);
  return { ok: true, msg: '密碼設定連結已寄到 ' + employee['電郵'] + '，一小時內有效。' };
}

function requestAdminPasswordReset(email) {
  var normalizedEmail = String(email || '').trim().toLowerCase();
  var genericResponse = {
    ok: true,
    msg: '如果此管理員電郵已登記並啟用，重設密碼連結已寄出（1 小時內有效）。普通員工請聯絡系統管理員重設密碼。'
  };
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('請輸入有效的管理員電郵地址。');
  }

  var throttleKey = 'ADMIN_PW_RESET_' + sha256Hex_(normalizedEmail).slice(0, 32);
  if (!acquireThrottle_(throttleKey, 300)) {
    writeAuditLog_('ADMIN_PASSWORD_RESET_THROTTLED', normalizedEmail, '5 分鐘內重複要求重設管理員密碼（已節流）', { email: normalizedEmail, role: 'anonymous' });
    return genericResponse;
  }

  var employee = getEmployeeByEmail_(normalizedEmail);
  var isEligibleAdmin = employee &&
    employee['狀態'] === 'active' &&
    (String(employee['角色'] || '').toLowerCase() === 'admin' || isSuperAdmin_(employee));

  if (!isEligibleAdmin) {
    writeAuditLog_('ADMIN_PASSWORD_RESET_IGNORED', normalizedEmail, '非有效管理員電郵，已忽略重設請求', employee || { email: normalizedEmail, role: 'anonymous' });
    return genericResponse;
  }

  issuePasswordSetupEmail_(employee, '【員工打卡系統】管理員重設登入密碼');
  writeAuditLog_('ADMIN_PASSWORD_RESET_SENT', String(employee['員工編號']), '管理員自助請求重設密碼連結，已寄至 ' + employee['電郵'], employee);
  return genericResponse;
}

function completePasswordSetup(setupToken, newPassword) {
  if (!setupToken) throw new Error('設定連結無效或已過期，請聯絡管理員重新發送。');
  validateNewPassword_(newPassword);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('密碼設定正在處理中，請稍後再試。');

  try {
    var properties = PropertiesService.getScriptProperties();
    var employees = readAll_('Employees');
    var matches = [];
    var incomingHash = hashSetupToken_(setupToken);
    var incomingLegacyHash = hashPasswordLegacy_(setupToken);

    employees.forEach(function (employee) {
      var propertyKey = getPasswordSetupPropertyKey_(employee['員工編號']);
      var savedToken = properties.getProperty(propertyKey);
      if (!savedToken) return;

      var tokenData = JSON.parse(savedToken);
      if (tokenData.expiresAt < Date.now()) {
        properties.deleteProperty(propertyKey);
      } else if (
        constantTimeEqual_(tokenData.tokenHash, incomingHash) ||
        constantTimeEqual_(tokenData.tokenHash, incomingLegacyHash)
      ) {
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
    revokeEmployeeSessions_(match.employee['員工編號'], '');
    writeAuditLog_('PASSWORD_SETUP_DONE', String(match.employee['員工編號']), '完成首次／重設密碼設定', match.employee);
    return { ok: true, msg: '密碼已設定，請使用新密碼登入。' };
  } finally {
    lock.releaseLock();
  }
}

function getPasswordSetupPropertyKey_(empId) {
  return 'PASSWORD_SETUP_' + String(empId || '');
}

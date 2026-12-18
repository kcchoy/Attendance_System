/**
 * Utils.gs — 工具函數（修復 Date 物件月份解析問題）
 */

function getToday_() {
  return fmtDate_(new Date());
}

/**
 * 將 Date 物件或日期字串格式化為 yyyy-MM-dd
 */
function fmtDate_(d) {
  if (!d) return '';
  if (d instanceof Date) {
    var y = d.getFullYear();
    var m = ('0' + (d.getMonth() + 1)).slice(-2);
    var day = ('0' + d.getDate()).slice(-2);
    return y + '-' + m + '-' + day;
  }
  var str = String(d).trim();
  if (str.match(/^\d{4}-\d{2}-\d{2}/)) {
    return str.slice(0, 10);
  }
  var parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    var y = parsed.getFullYear();
    var m = ('0' + (parsed.getMonth() + 1)).slice(-2);
    var day = ('0' + parsed.getDate()).slice(-2);
    return y + '-' + m + '-' + day;
  }
  return str.slice(0, 10);
}

/**
 * 從 Date 物件或日期字串中擷取 yyyy-MM 月份
 */
function getMonth_(dateVal) {
  if (!dateVal) return getToday_().slice(0, 7);
  var fmt = fmtDate_(dateVal);
  return fmt.slice(0, 7);
}

function getNowStr_() {
  var d = new Date();
  return fmtDate_(d) + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}

function genId_(prefix, existing) {
  var max = 0;
  (existing || []).forEach(function (id) {
    if (!id) return;
    var n = parseInt(String(id).replace(/[^0-9]/g, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  var next = String(max + 1);
  while (next.length < 4) next = '0' + next;
  return prefix + next;
}

function sanitizeEmployee_(emp) {
  if (!emp) return null;
  return {
    empId: emp['員工編號'], name: emp['姓名'], username: emp['登入帳號'],
    email: emp['電郵'], role: emp['角色'], type: emp['類型'], status: emp['狀態']
  };
}

function bytesToHex_(bytes) {
  return (bytes || []).map(function (b) {
    var v = b < 0 ? b + 256 : b;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

function sha256Hex_(text) {
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(text || ''),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(digest);
}

function constantTimeEqual_(a, b) {
  var strA = String(a || '');
  var strB = String(b || '');
  if (!strA || !strB || strA.length !== strB.length) return false;
  var diff = 0;
  for (var i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

function requireScriptOwner_(actionLabel) {
  var activeEmail = '';
  var effectiveEmail = '';
  try {
    activeEmail = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    effectiveEmail = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  } catch (e) {}
  if (!activeEmail || !effectiveEmail || activeEmail !== effectiveEmail) {
    throw new Error('權限不足：僅限 Apps Script 專案擁有者於編輯器執行' + (actionLabel ? '（' + actionLabel + '）' : '') + '。');
  }
}

function acquireThrottle_(key, ttlSeconds) {
  try {
    if (typeof CacheService === 'undefined' || !CacheService.getScriptCache) return true;
    var cache = CacheService.getScriptCache();
    var cacheKey = 'THROTTLE_' + String(key || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    if (cache.get(cacheKey)) return false;
    cache.put(cacheKey, String(Date.now()), Math.max(1, Math.min(21600, Number(ttlSeconds) || 300)));
    return true;
  } catch (e) {
    return true;
  }
}

var AUDIT_LOG_SHEET_NAME_ = 'Audit_Log';
var AUDIT_LOG_HEADERS_ = [
  '時間戳記(UTC+8)', '操作者Email', '操作者姓名', '角色', '動作類型', '目標對象', '詳細內容'
];

function writeAuditLog_(actionType, target, details, actor) {
  try {
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(AUDIT_LOG_SHEET_NAME_);
    if (!sheet) {
      sheet = ss.insertSheet(AUDIT_LOG_SHEET_NAME_);
      sheet.appendRow(AUDIT_LOG_HEADERS_);
      sheet.getRange(1, 1, 1, AUDIT_LOG_HEADERS_.length)
        .setBackground('#1a73e8')
        .setFontColor('#ffffff')
        .setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    var ts = Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy-MM-dd HH:mm:ss');
    var email = actor ? String(actor['電郵'] || actor.email || actor['登入帳號'] || '') : '';
    var name = actor ? String(actor['姓名'] || actor.name || '') : '';
    var role = actor ? String(actor['角色'] || actor.role || '') : 'anonymous';
    var detailStr = typeof details === 'string' ? details : JSON.stringify(details || '');
    if (detailStr.length > 1000) detailStr = detailStr.slice(0, 1000) + '…';
    sheet.appendRow([
      ts, email, name, role,
      String(actionType || ''),
      String(target || ''),
      detailStr
    ]);
  } catch (err) {
    // 稽核日誌寫入失敗不阻斷主流程
  }
}
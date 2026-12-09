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
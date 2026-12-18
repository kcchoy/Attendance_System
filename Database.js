/**
 * Database.gs — Google Sheet 資料庫存取層
 */

var SCHEMA = {
  'Employees':   ['員工編號', '姓名', '登入帳號', '密碼', '電郵', '電話', '角色', '類型', '備註', '狀態', '建立時間', '預設工作編號', '基本計薪方式', '基本人工'],
  'Jobs':        ['工作編號', '名稱', '計薪方式', '人工', '狀態', '備註'],
  'EmployeeRates': ['設定編號', '員工編號', '員工姓名', '工作編號', '工作名稱', '計薪方式', '自訂人工', '備註'],
  'Attendance':  ['記錄編號', '時間', '日期', '員工編號', '員工姓名', '打卡類型', '工作編號', '工作名稱', '經度', '緯度', '地址', '時長(小時)', '人工(元)', '備註', '指派編號'],
  'Assignments': ['指派編號', '員工編號', '員工姓名', '日期', '工作名稱', '開始時間', '結束時間', '地點', '日曆EventID', '狀態', '備註', '工作編號', '自訂計薪方式', '自訂人工'],
  'Settlements': ['結算編號', '員工編號', '員工姓名', '月份', '工作次數', '總時數', '常規課堂人工(元)', '私人班佣金(元)', '總薪金(元)', '狀態', '備註', '結算日期'],
  'Sessions':    ['token', 'empId', 'expiresAt'],
  'Audit_Log':   ['時間戳記(UTC+8)', '操作者Email', '操作者姓名', '角色', '動作類型', '目標對象', '詳細內容']
};

function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('請先將此專案綁定至 Google 試算表。');
  return ss;
}

function getSheet_(name) {
  var ss = getSpreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    setupSheets_();
    sh = ss.getSheetByName(name);
  }
  return sh;
}

function readAll_(name) {
  var sh = getSheet_(name);
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0];
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (row.join('') === '') continue;
    var obj = { __row: i + 1 };
    for (var c = 0; c < headers.length; c++) obj[headers[c]] = row[c];
    out.push(obj);
  }
  return out;
}

function getSheetHeaders_(name, sheet) {
  var lastColumn = sheet.getLastColumn();
  return lastColumn > 0
    ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0]
    : (SCHEMA[name] || []);
}

function appendRow_(name, obj) {
  var sh = getSheet_(name);
  var headers = getSheetHeaders_(name, sh);
  var arr = headers.map(function (h) {
    var value = (obj[h] !== undefined && obj[h] !== null) ? obj[h] : '';
    return normalizeSheetDateValue_(h, value);
  });
  sh.appendRow(arr);
  formatSheetDateRow_(sh, headers, sh.getLastRow());
}

function updateRow_(name, rowNum, obj) {
  var sh = getSheet_(name);
  var headers = getSheetHeaders_(name, sh);
  var currentValues = sh.getRange(rowNum, 1, 1, headers.length).getValues()[0];
  var arr = headers.map(function (h, idx) {
    var value = (obj[h] !== undefined && obj[h] !== null)
      ? obj[h]
      : currentValues[idx];
    return normalizeSheetDateValue_(h, value);
  });
  sh.getRange(rowNum, 1, 1, headers.length).setValues([arr]);
  formatSheetDateRow_(sh, headers, rowNum);
}

function normalizeSheetDateValue_(header, value) {
  if (value === '' || value === null || value === undefined) return '';

  if (header === '日期') return fmtDate_(value);

  if (header === '月份') {
    var month = fmtDate_(value);
    return month ? month.slice(0, 7) : String(value || '');
  }

  if (header === '時間' || header === '建立時間' || header === '結算日期') {
    if (value instanceof Date) {
      return Utilities.formatDate(value, Session.getScriptTimeZone(),
        header === '時間' ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd HH:mm:ss');
    }
    var text = String(value || '');
    return text.replace(/^(\d{4})\/(\d{2})\/(\d{2})(.*)$/, '$1-$2-$3$4');
  }

  return value;
}

function formatSheetDateColumns_(sheet, headers) {
  headers.forEach(function (header, index) {
    if (header === '日期' || header === '月份' || header === '時間' ||
        header === '建立時間' || header === '結算日期') {
      var lastRow = sheet.getLastRow();
      if (lastRow >= 1) {
        sheet.getRange(1, index + 1, lastRow, 1).setNumberFormat('@');
      }
    }
  });
}

function formatSheetDateRow_(sheet, headers, rowNum) {
  headers.forEach(function (header, index) {
    if (header === '日期' || header === '月份' || header === '時間' ||
        header === '建立時間' || header === '結算日期') {
      sheet.getRange(rowNum, index + 1).setNumberFormat('@');
    }
  });
}

function normalizeAllSheetDateFormats_() {
  var schemas = [
    ['Employees', ['建立時間']],
    ['Attendance', ['時間', '日期']],
    ['Assignments', ['日期']],
    ['Settlements', ['月份', '結算日期']]
  ];

  schemas.forEach(function (item) {
    var sheetName = item[0];
    var headers = SCHEMA[sheetName];
    var sheet = getSheet_(sheetName);
    var lastRow = sheet.getLastRow();
    var lastColumn = sheet.getLastColumn();
    if (lastRow < 2 || lastColumn < 1) {
      formatSheetDateColumns_(sheet, headers);
      return;
    }

    var headerRow = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
    headers.forEach(function (header) {
      var columnIndex = headerRow.indexOf(header);
      if (columnIndex < 0) return;
      var dateRange = sheet.getRange(2, columnIndex + 1, lastRow - 1, 1);
      var dateValues = dateRange.getValues();
      for (var rowIndex = 0; rowIndex < dateValues.length; rowIndex++) {
        dateValues[rowIndex][0] = normalizeSheetDateValue_(header, dateValues[rowIndex][0]);
      }
      dateRange.setValues(dateValues);
    });
    formatSheetDateColumns_(sheet, headers);
  });

  PropertiesService.getScriptProperties().setProperty('SHEET_DATE_FORMAT_NORMALIZED', '1');
  return { ok: true, msg: '已統一所有日期欄格式為 yyyy-MM-dd。' };
}

function normalizeSheetDateFormats_() {
  requireScriptOwner_('normalizeSheetDateFormats');
  return normalizeAllSheetDateFormats_();
}

function ensureSheetDateFormatNormalized_() {
  var properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty('SHEET_DATE_FORMAT_NORMALIZED')) {
    normalizeAllSheetDateFormats_();
  }
}

function upgradePayrollSchema_() {
  var ss = getSpreadsheet_();
  var created = [];
  var addedColumns = [];

  Object.keys(SCHEMA).forEach(function (name) {
    Logger.log('upgradePayrollSchema: checking sheet ' + name);
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      created.push(name);
    }

    var requiredHeaders = SCHEMA[name];
    var lastColumn = getSheetLastColumnWithRetry_(name, sheet);
    var headers = lastColumn
      ? sheet.getRange(1, 1, 1, lastColumn).getValues()[0]
      : [];
    if (!headers.length || headers.every(function (header) { return !String(header || '').trim(); })) {
      sheet.getRange(1, 1, 1, requiredHeaders.length).setValues([requiredHeaders]);
      styleSchemaHeader_(sheet, requiredHeaders.length);
      addedColumns.push({ sheet: name, headers: requiredHeaders.slice() });
      return;
    }

    var missingHeaders = requiredHeaders.filter(function (header) {
      return headers.indexOf(header) < 0;
    });
    if (missingHeaders.length) {
      var firstNewColumn = headers.length + 1;
      sheet.getRange(1, firstNewColumn, 1, missingHeaders.length).setValues([missingHeaders]);
      styleSchemaHeader_(sheet, firstNewColumn + missingHeaders.length - 1);
      addedColumns.push({ sheet: name, headers: missingHeaders });
    }
    if (sheet.getFrozenRows() < 1) sheet.setFrozenRows(1);
  });

  var repairedAssignments = repairDuplicateAssignmentIds_();
  normalizeAllSheetDateFormats_();
  return {
    ok: true,
    createdSheets: created,
    addedColumns: addedColumns,
    repairedAssignmentIds: repairedAssignments.repaired,
    msg: '薪酬資料表結構升級完成，原有資料列及欄位已保留' +
      (repairedAssignments.repaired ? '（並修復 ' + repairedAssignments.repaired + ' 筆重複/空白排班編號）。' : '。')
  };
}

function repairDuplicateAssignmentIds_() {
  var sheet = getSheet_('Assignments');
  var lastRow = sheet.getLastRow();
  var lastColumn = getSheetLastColumnWithRetry_('Assignments', sheet);
  if (lastRow < 2 || lastColumn < 1) return { ok: true, repaired: 0 };

  var headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  var idCol = headers.indexOf('指派編號');
  if (idCol < 0) return { ok: true, repaired: 0 };

  var range = sheet.getRange(2, idCol + 1, lastRow - 1, 1);
  var values = range.getValues();
  var seen = Object.create(null);
  var allIds = values.map(function (row) { return String(row[0] || '').trim(); });
  var repaired = 0;

  for (var i = 0; i < values.length; i++) {
    var currentId = String(values[i][0] || '').trim();
    if (currentId && !seen[currentId]) {
      seen[currentId] = true;
      continue;
    }
    var newId = genId_('A', allIds);
    allIds.push(newId);
    seen[newId] = true;
    values[i][0] = newId;
    repaired++;
  }

  if (repaired > 0) {
    range.setValues(values);
  }
  return { ok: true, repaired: repaired, msg: '已修復 ' + repaired + ' 筆重複或空白排班編號。' };
}

function getSheetLastColumnWithRetry_(sheetName, sheet) {
  var maxAttempts = 3;
  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return sheet.getLastColumn();
    } catch (error) {
      var message = error && error.message ? error.message : String(error);
      if (!/time(?:d)?\s*out|timeout|逾時|超時/i.test(message) || attempt === maxAttempts) {
        throw new Error('讀取工作表「' + sheetName + '」欄數失敗：' + message);
      }
      Logger.log('upgradePayrollSchema: timeout on ' + sheetName +
        ', retry ' + (attempt + 1) + '/' + maxAttempts);
      Utilities.sleep(attempt * 500);
    }
  }
  throw new Error('讀取工作表「' + sheetName + '」欄數失敗。');
}

function styleSchemaHeader_(sheet, columnCount) {
  var headerRange = sheet.getRange(1, 1, 1, columnCount);
  headerRange.setBackground('#1a73e8')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  sheet.setFrozenRows(1);
}

function deleteRow_(name, rowNum) {
  getSheet_(name).deleteRow(rowNum);
}

function findRow_(name, key, value) {
  var rows = readAll_(name);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][key]) === String(value)) return rows[i];
  }
  return null;
}

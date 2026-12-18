/**
 * setup_sheets.gs - 員工打卡系統資料庫初始化腳本（僅限內部或編輯器擁有者呼叫）
 */
function setupSheets_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    Logger.log('錯誤：找不到綁定的 Google Sheet。');
    return;
  }

  var schema = {
    'Employees':     ['員工編號', '姓名', '登入帳號', '密碼', '電郵', '電話', '角色', '類型', '備註', '狀態', '建立時間', '預設工作編號', '基本計薪方式', '基本人工'],
    'Jobs':          ['工作編號', '名稱', '計薪方式', '人工', '狀態', '備註'],
    'EmployeeRates': ['設定編號', '員工編號', '員工姓名', '工作編號', '工作名稱', '計薪方式', '自訂人工', '備註'],
    'Attendance':    ['記錄編號', '時間', '日期', '員工編號', '員工姓名', '打卡類型', '工作編號', '工作名稱', '經度', '緯度', '地址', '時長(小時)', '人工(元)', '備註', '指派編號'],
    'Assignments':   ['指派編號', '員工編號', '員工姓名', '日期', '工作名稱', '開始時間', '結束時間', '地點', '日曆EventID', '狀態', '備註', '工作編號', '自訂計薪方式', '自訂人工'],
    'Settlements':   ['結算編號', '員工編號', '員工姓名', '月份', '工作次數', '總時數', '常規課堂人工(元)', '私人班佣金(元)', '總薪金(元)', '狀態', '備註', '結算日期'],
    'Sessions':      ['token', 'empId', 'expiresAt'],
    'Audit_Log':     ['時間戳記(UTC+8)', '操作者Email', '操作者姓名', '角色', '動作類型', '目標對象', '詳細內容']
  };

  Object.keys(schema).forEach(function(sheetName) {
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
    }
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(schema[sheetName]);
      var headerRange = sheet.getRange(1, 1, 1, schema[sheetName].length);
      headerRange.setBackground('#1a73e8')
                 .setFontColor('#ffffff')
                 .setFontWeight('bold')
                 .setHorizontalAlignment('center');
      sheet.setFrozenRows(1);
      for (var col = 1; col <= schema[sheetName].length; col++) {
        sheet.autoResizeColumn(col);
      }
    }
  });

  upgradePayrollSchema_();

  // 不再自動寫入預設弱密碼 admin123；若為全新空白資料庫，請由管理員在試算表新增電郵後發送密碼設定連結
  var empSheet = ss.getSheetByName('Employees');
  if (empSheet.getLastRow() === 1) {
    Logger.log('提示：Employees 為空，請於試算表加入首位管理員（角色=admin、狀態=active、填入電郵），再發送密碼設定連結。');
  }

  // 移除預設工作表
  var defaultSheet = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) {
    try { ss.deleteSheet(defaultSheet); } catch (e) {}
  }

  normalizeAllSheetDateFormats_();
  Logger.log('資料庫初始化完成。');
}

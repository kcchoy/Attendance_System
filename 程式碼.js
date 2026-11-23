/**
 * setup_sheets.gs - 員工打卡系統資料庫自動初始化腳本
 *
 * 說明：
 * 本腳本用於在 Google Sheets 中自動建立打卡系統所需的各個工作表（Sheets），
 * 並設定標頭欄位、欄位格式以及預設範例資料。
 *
 * 使用方法：
 * 1. 將此檔案放入您的 Google Apps Script 專案中。
 * 2. 確定專案已綁定一個 Google Sheet，或在 Database.gs 中設定了 SpreadSheet ID。
 * 3. 在 Apps Script 編輯器上方選擇執行 `setupSheets()` 函式。
 * 4. 首次執行時同意 Google 授權即可自動完成設定。
 */

function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    Logger.log("錯誤：找不到綁定的 Google Sheet。請確認此腳本掛載於 Google 試算表中，或使用 SpreadsheetApp.openById(ID)。");
    return;
  }

  // 定義要建立的工作表與對應欄位
  var sheetsDefinition = [
    {
      name: "Employees",
      headers: ["員工編號", "姓名", "部門", "職位", "狀態", "密碼Hash/PIN", "建立時間"],
      sampleData: [
        ["EMP001", "管理員", "管理部", "系統管理員", "啟用", "123456", new Date()],
        ["EMP002", "張小明", "營運部", "全職教練", "啟用", "123456", new Date()]
      ]
    },
    {
      name: "Attendance",
      headers: ["打卡ID", "員工編號", "姓名", "日期", "上班時間", "下班時間", "工作時數", "狀態", "備註"],
      sampleData: [
        ["ATT001", "EMP001", "管理員", "2026-11-01", "09:00:00", "18:00:00", 9.0, "正常", "系統測試數據"]
      ]
    },
    {
      name: "Leaves",
      headers: ["請假ID", "員工編號", "姓名", "假別", "開始日期", "結束日期", "天數/時數", "事由", "審核狀態", "申請時間"],
      sampleData: [
        ["LEV001", "EMP002", "張小明", "年假", "2026-11-10", "2026-11-10", "1天", "個人事宜", "待審核", new Date()]
      ]
    },
    {
      name: "SystemConfig",
      headers: ["設定項目", "設定值", "說明"],
      sampleData: [
        ["SYSTEM_NAME", "員工打卡系統", "系統名稱"],
        ["WORK_START_TIME", "09:00", "標準上班時間"],
        ["WORK_END_TIME", "18:00", "標準下班時間"],
        ["ALLOW_GPS", "FALSE", "是否強制要求打卡提供 GPS 定位"]
      ]
    }
  ];

  sheetsDefinition.forEach(function(sheetDef) {
    var sheet = ss.getSheetByName(sheetDef.name);
    
    // 如果工作表不存在，建立新的工作表
    if (!sheet) {
      sheet = ss.insertSheet(sheetDef.name);
      Logger.log("已建立工作表：" + sheetDef.name);
    } else {
      Logger.log("工作表已存在：" + sheetDef.name);
    }

    // 檢查第一行是否已有內容，若無則寫入標頭與範例資料
    if (sheet.getLastRow() === 0) {
      // 1. 寫入標頭
      sheet.appendRow(sheetDef.headers);
      
      // 美化標頭（藍底白字、加粗、置中）
      var headerRange = sheet.getRange(1, 1, 1, sheetDef.headers.length);
      headerRange.setBackground("#1a73e8")
                 .setFontColor("#ffffff")
                 .setFontWeight("bold")
                 .setHorizontalAlignment("center");

      // 2. 寫入預設範例資料
      if (sheetDef.sampleData && sheetDef.sampleData.length > 0) {
        sheetDef.sampleData.forEach(function(row) {
          sheet.appendRow(row);
        });
      }

      // 3. 凍結第一行標頭
      sheet.setFrozenRows(1);
      
      // 4. 自動調整欄寬
      for (var col = 1; col <= sheetDef.headers.length; col++) {
        sheet.autoResizeColumn(col);
      }
    }
  });

  // 移除預設的 "工作表1" / "Sheet1"
  var defaultSheet = ss.getSheetByName("工作表1") || ss.getSheetByName("Sheet1");
  if (defaultSheet && ss.getSheets().length > 1) {
    try {
      ss.deleteSheet(defaultSheet);
    } catch(e) {
      // 忽略刪除失敗
    }
  }

  Logger.log("打卡系統資料庫（Google Sheets）初始化完畢！");
}
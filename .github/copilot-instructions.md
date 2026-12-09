# Attendance_System 專案開發規範與目前進度

## 1. 技術架構與開發流程
- **運行環境**：Google Apps Script (GAS) + Google Sheets 作為資料庫 + HTML/JS 前端 Web App。
- **本地同步**：透過 VS Code 配合 `clasp` 開發。統一修改本地 `.js` 與 `Html/*.html` 檔案（不可保留重複的 `.gs` 檔），執行 `clasp push --watch` 自動同步至雲端。
- **測試與發布**：開發除錯一律使用 `.../dev` 測試網址即時預覽；功能確認後才於 GAS 後台建立新版本發布至 `.../exec` 正式網址。

## 2. Google Sheets 資料庫欄位規範
- **Employees**：`員工編號`, `姓名`, `登入帳號`, `密碼`, `電郵`, `電話`, `角色`, `類型`, `備註`, `狀態`, `建立時間`
- **Attendance**（14 欄）：`記錄編號`, `時間`, `日期`, `員工編號`, `員工姓名`, `打卡類型`, `工作編號`, `工作名稱`, `經度`, `緯度`, `地址`, `時長(小時)`, `人工(元)`, `備註`
- **Jobs**：`工作編號`, `工作名稱`, `計薪方式`, `單價/人工`, `狀態`, `備註`
- **Assignments**（排班核心表）：`指派編號`, `員工編號`, `員工姓名`, `日期`, `工作名稱`, `開始時間`, `結束時間`, `地點`, `日曆EventID`, `狀態`, `備註`
- **Settlements**：`結算編號`, `月份`, `員工編號`, `員工姓名`, `工作次數`, `總時數`, `總薪金`, `狀態`

## 3. 核心開發慣例與避坑規則
- **日期處理**：Google Sheets 讀出的日期為原生 `Date` 物件，所有日期格式化與月份比對必須呼叫 `Utils.js` 的 `fmtDate_()` 與 `getMonth_()`，嚴禁直接用 `String(date).slice(0, 7)`。
- **Google 日曆整合方向（Calendar -> System）**：同事繼續沿用現有 Google Calendar 輸入班組，系統透過 `Calendar.js` 讀取指定分類日曆（團體班/機構學校班、私人班MegaBox、體驗班MegaBox），以日曆 ID + iCalUID + 該次開始時間綁定 `Assignments`，避免重複系列的不同日期被合併；初次三個月匯入每批處理 7 日，完成後由每 30 分鐘 Time-driven Trigger (`autoSyncCalendarTrigger`) 核對新增、變更及已刪除行程。
- 初次三個月匯入由 `startCalendarThreeMonthImport()` 啟動，透過時間觸發器續跑；若中斷可執行 `resumeCalendarThreeMonthImport()`。自動同步範圍為今日起未來 3 個月；日曆中已刪除的對應排班只標記 `cancelled`，不刪除資料列。
- 管理員排班列表按日期及開始時間升序顯示。
- 一次性歷史匯入由編輯器入口 `startCalendarHistoryBackfill()` 啟動，範圍為今天往前 24 個月至今天；每次處理 7 日並以 Script Properties 保存進度，失敗後可執行 `resumeCalendarHistoryBackfill()` 繼續。
- `Calendar.js` 使用 `TARGET_CALENDARS` 設定日曆 ID；員工以標題或描述中的姓名唯一配對，特殊稱呼可在 `CALENDAR_EMPLOYEE_ALIASES` 按員工編號設定。無法唯一配對時不自動指定員工。
- 日曆員工簡稱由員工名單工作表（gid 0）的「簡稱」配對「中文名」，再以系統 `Employees` 表的姓名或電郵查出員工編號；既有排班回填時檢查 `工作名稱`、`備註` 和 `員工姓名`，新同步時檢查行程標題和描述。
- **現有工具函式**：直接沿用底層輔助函式（`readAll_`, `appendRow_`, `updateRow_`, `findRow_`, `requireAdmin_`, `genId_`, `getToday_`），切勿重複造輪子。
- 員工首次設定密碼由管理員在員工列表發送一小時有效的一次性電郵連結；密碼只儲存 HMAC 雜湊，新建員工不設共用預設密碼。
- 員工登入使用 Employees 的 `電郵` 欄位（忽略大小寫與前後空格）；舊員工尚未填電郵前暫時可用原登入帳號登入。
- 打卡必須按「入、出」交替；後端以 Script Lock 防止連按或並發請求建立重複打卡。
- 兼職員工上班打卡只能選擇本人今日有效的 `Assignments` 排班；沒有今日排班時可不選工作項目打卡，伺服器忽略其自行傳入的工作名稱。
- 員工頁依伺服器端最近一筆打卡狀態只顯示「上班打卡」或「下班打卡」其中一個，成功後即時更新狀態提示。
- 下班打卡必須取得有效 GPS 經緯度才可寫入 Attendance；拒絕或無法定位時提示員工並保留未下班狀態。
- Web App 採用深色主題；資料表使用斑馬列、格線、固定表頭及滑過列反白，並支援窄螢幕橫向捲動。

## 4. 目前進度與下一步待辦
- [x] 修復 `Attendance` 工作表 14 欄錯位問題及 `Utils.js` 日期解析。
- [x] 補全 `Admin.js` 缺失的 `listAssignments`、`listJobs`、`listSettlements` 函式。
- [ ] 確認 `TARGET_CALENDARS` 三個日曆可存取並測試匯入。
- [x] 改寫日曆匯入及員工唯一配對邏輯；仍需依實際員工資料設定「陳sir」、「Miss Lam」等別名並測試。
- 請全程使用香港繁體中文及地道廣東話口語回答所有問題，避免使用簡體字或國語詞彙。
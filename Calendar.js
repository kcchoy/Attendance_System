/**
 * Calendar.js — Google 日曆 ➔ 排班系統自動匯入模組
 */

var TARGET_CALENDARS = [
  { name: '團體班/機構學校班', id: 'osvanpomagclfusmg2trjdo520@group.calendar.google.com', jobName: '', autoCreateJob: false },
  { name: '私人班MegaBox', id: 'ka0n53n6791kphaq0vm0d88t54@group.calendar.google.com', jobName: '私人班MegaBox', autoCreateJob: true, privateCommission: true },
  { name: '體驗班MegaBox', id: 'no8milmhsbgp1qfpko6hbkc8gs@group.calendar.google.com', jobName: '體驗班MegaBox', autoCreateJob: true, privateCommission: false }
];

var EMPLOYEE_ALIAS_SPREADSHEET_ID = '1Z856hWjJW9A7mfbxNxnqQlj5Anx1_Pf11MD-GnrH-lA';
var EMPLOYEE_ALIAS_SHEET_ID = 0;
var CALENDAR_EMPLOYEE_ALIASES = {};
var CALENDAR_HISTORY_STATE_KEY = 'CALENDAR_HISTORY_BACKFILL_STATE';
var CALENDAR_HISTORY_BATCH_DAYS = 7;
var CALENDAR_INITIAL_IMPORT_STATE_KEY = 'CALENDAR_INITIAL_IMPORT_STATE';
var CALENDAR_INITIAL_IMPORT_BATCH_DAYS = 7;
var CALENDAR_AUTO_SYNC_INTERVAL_KEY = 'CALENDAR_AUTO_SYNC_INTERVAL';
var CALENDAR_IGNORE_KEYWORDS_ = ['放假', '休假', '營業時間', '請假', '覆診', '會議'];

function shouldIgnoreCalendarTitle_(title) {
  var text = String(title || '').trim();
  if (!text) return false;
  return CALENDAR_IGNORE_KEYWORDS_.some(function (kw) {
    return text.indexOf(kw) !== -1;
  });
}

/**
 * 將日曆行程匯入 Assignments。
 * 手動呼叫必須提供管理員 Token；自動觸發器使用下方內部函式。
 * @param {string} token 管理員 Token
 * @param {string} targetDateStr 指定日期 "YYYY-MM-DD"；預設同步今日起未來 3 個月
 * @param {string} calendarNameOrId 指定日曆名稱或 ID；留空時同步 TARGET_CALENDARS
 */
function syncCalendarToAssignments(token, targetDateStr, calendarNameOrId) {
  requireAdmin_(token);
  ensureCalendarAutoSyncTrigger_();
  return syncCalendarToAssignments_(targetDateStr, calendarNameOrId);
}

function setupCalendarAutoSync() {
  return ensureCalendarAutoSyncTrigger_();
}

function acquireCalendarSyncLock_(timeoutMs) {
  // Use document lock (or no-op if unbound) so slow calendar syncs never block Attendance clock-in/out script locks.
  var lock = typeof LockService !== 'undefined' && typeof LockService.getDocumentLock === 'function'
    ? LockService.getDocumentLock()
    : null;
  if (!lock) {
    return {
      acquired: true,
      releaseLock: function () {}
    };
  }
  return {
    acquired: lock.tryLock(timeoutMs),
    releaseLock: function () { lock.releaseLock(); }
  };
}

function syncCalendarToAssignments_(targetDateStr, calendarNameOrId, endDateStr) {
  var lock = acquireCalendarSyncLock_(30000);
  if (!lock.acquired) throw new Error('日曆同步正在執行中，請稍後再試。');

  try {
    ensureSheetDateFormatNormalized_();
    var window = getCalendarSyncWindow_(targetDateStr, endDateStr);
    var calendars = getTargetCalendars_(calendarNameOrId);
    var calendarJobIds = ensureCalendarPayrollJobs_(calendars);
    var assignments = readAll_('Assignments');
    var employees = readAll_('Employees');
    var aliases = readCalendarEmployeeAliases_();
    var eventRows = {};
    var legacyEventRows = {};
    var claimedLegacyRows = {};
    var seenEventKeys = {};
    var seenEventIds = {};
    var assignmentIds = assignments.map(function (row) { return row['指派編號']; });
    var addedCount = 0;
    var updatedCount = 0;
    var unchangedCount = 0;
    var cancelledCount = 0;
    var unmatchedCount = 0;
    var ignoredCount = 0;

    assignments.forEach(function (row) {
      var eventId = getAssignmentEventId_(row);
      if (!eventId) return;
      var eventIdentity = parseCalendarEventIdentity_(eventId);
      if (eventIdentity.startTime) {
        if (!eventRows[eventId]) eventRows[eventId] = row;
      } else {
        row.__legacyCalendarId = eventIdentity.calendarId;
        if (!legacyEventRows[eventIdentity.eventId]) legacyEventRows[eventIdentity.eventId] = [];
        legacyEventRows[eventIdentity.eventId].push(row);
      }
    });

    calendars.forEach(function (calendar) {
      var calendarId = calendar.getId();
      calendar.getEvents(window.start, window.end).forEach(function (event) {
        var eventId = String(event.getId() || '');
        if (!eventId) throw new Error('日曆行程缺少 Event ID，無法建立排班。');
        var startTime = event.getStartTime();
        var eventKey = getCalendarEventKey_(calendarId, eventId, startTime);
        var title = String(event.getTitle() || '').trim();
        var description = String(event.getDescription() || '');

        if (shouldIgnoreCalendarTitle_(title)) {
          ignoredCount++;
          var ignoredExisting = eventRows[eventKey];
          if (ignoredExisting && String(ignoredExisting['狀態'] || '') !== 'cancelled') {
            updateRow_('Assignments', ignoredExisting.__row, { '狀態': 'cancelled', '工作名稱': title });
            ignoredExisting['狀態'] = 'cancelled';
            cancelledCount++;
          }
          return;
        }

        seenEventKeys[eventKey] = true;
        seenEventIds[eventId] = true;

        var matchedEmployee = findCalendarEmployee_(title + ' ' + description, employees, aliases);
        var calendarJobId = calendarJobIds[calendarId] || '';
        var patch = {
          '工作名稱': title,
          '日期': fmtDate_(startTime),
          '開始時間': Utilities.formatDate(startTime, Session.getScriptTimeZone(), 'HH:mm'),
          '結束時間': Utilities.formatDate(event.getEndTime(), Session.getScriptTimeZone(), 'HH:mm'),
          '地點': event.getLocation() || '',
          '備註': description,
          '日曆EventID': eventKey,
          '工作編號': calendarJobId
        };
        var existingRow = eventRows[eventKey];
        if (!existingRow) {
          existingRow = findLegacyCalendarEventRow_(
            legacyEventRows[eventId], patch, claimedLegacyRows, calendarId
          );
          if (existingRow) claimedLegacyRows[existingRow.__row] = true;
        }

        if (existingRow) {
          if (!String(existingRow['員工編號'] || '') && matchedEmployee) {
            patch['員工編號'] = matchedEmployee['員工編號'];
            patch['員工姓名'] = matchedEmployee['姓名'];
          }
          if (String(existingRow['狀態'] || '') === 'cancelled') patch['狀態'] = 'active';
          if (hasCalendarPatchChanges_(existingRow, patch)) {
            updateRow_('Assignments', existingRow.__row, patch);
            Object.keys(patch).forEach(function (key) { existingRow[key] = patch[key]; });
            updatedCount++;
          } else {
            unchangedCount++;
          }
          eventRows[eventKey] = existingRow;
        } else {
          var newAssignment = {
            '指派編號': genId_('A', assignmentIds),
            '員工編號': matchedEmployee ? matchedEmployee['員工編號'] : '',
            '員工姓名': matchedEmployee ? matchedEmployee['姓名'] : '',
            '日期': patch['日期'],
            '工作名稱': patch['工作名稱'],
            '開始時間': patch['開始時間'],
            '結束時間': patch['結束時間'],
            '地點': patch['地點'],
            '日曆EventID': eventKey,
            '狀態': 'active',
            '備註': patch['備註'],
            '工作編號': calendarJobId
          };
          appendRow_('Assignments', newAssignment);
          assignmentIds.push(newAssignment['指派編號']);
          newAssignment.__row = getSheet_('Assignments').getLastRow();
          eventRows[eventKey] = newAssignment;
          addedCount++;
        }

        if (!matchedEmployee && (!existingRow || !String(existingRow['員工編號'] || ''))) {
          unmatchedCount++;
        }
      });
    });

    if (!calendarNameOrId) {
      var windowStartDate = fmtDate_(window.start);
      var windowEndDate = fmtDate_(window.end);
      assignments.forEach(function (assignment) {
        var storedEventId = getAssignmentEventId_(assignment);
        if (!storedEventId) return;
        var sourceEventId = getCalendarEventIdPart_(storedEventId);
        if (seenEventKeys[storedEventId] || seenEventIds[sourceEventId]) return;
        var assignmentDate = fmtDate_(assignment['日期']);
        if (assignmentDate < windowStartDate || assignmentDate > windowEndDate) return;
        if (String(assignment['狀態'] || '') === 'cancelled') return;

        updateRow_('Assignments', assignment.__row, { '狀態': 'cancelled' });
        assignment['狀態'] = 'cancelled';
        cancelledCount++;
      });
    }

    return {
      ok: true,
      added: addedCount,
      updated: updatedCount,
      unchanged: unchangedCount,
      cancelled: cancelledCount,
      unmatched: unmatchedCount,
      ignored: ignoredCount,
      msg: '日曆同步完成！新增 ' + addedCount + ' 筆、更新 ' + updatedCount +
        ' 筆、無變更 ' + unchangedCount + ' 筆、取消 ' + cancelledCount +
        ' 筆、忽略非教學 ' + ignoredCount + ' 筆；有 ' + unmatchedCount + ' 個行程未能唯一配對員工。'
    };
  } finally {
    lock.releaseLock();
  }
}

function ensureCalendarPayrollJobs_(calendars) {
  var properties = PropertiesService.getScriptProperties();
  var jobs = readAll_('Jobs');
  var ids = jobs.map(function (job) { return job['工作編號']; });
  var result = Object.create(null);

  (calendars || []).forEach(function (calendar) {
    var calendarId = calendar.getId();
    var target = TARGET_CALENDARS.filter(function (item) { return item.id === calendarId; })[0];
    if (!target || !target.autoCreateJob) {
      result[calendarId] = target ? String(target.jobId || '') : '';
      return;
    }

    var savedJobId = String(properties.getProperty('CALENDAR_JOB_ID_' + calendarId) || '').trim();
    var matchingJob = savedJobId
      ? jobs.filter(function (job) { return String(job['工作編號']) === savedJobId; })
      : jobs.filter(function (job) {
        return String(job['名稱'] || job['工作名稱'] || '').trim() === target.jobName;
      });
    if (matchingJob.length > 1) {
      throw new Error('Jobs 有多筆工作名稱為「' + target.jobName + '」，請先確認並合併重複項目。');
    }

    var job = matchingJob.length ? matchingJob[0] : null;
    if (!job) {
      job = {
        '工作編號': genId_('J', ids),
        '名稱': target.jobName,
        '計薪方式': 'follow_emp',
        '人工': '',
        '狀態': 'active',
        '備註': target.privateCommission
          ? '私人班套票佣金制；出勤人工為 0。'
          : '日曆自動建立；按員工基本人工計算。'
      };
      appendRow_('Jobs', job);
      job.__row = getSheet_('Jobs').getLastRow();
      jobs.push(job);
      ids.push(job['工作編號']);
    } else if (String(job['狀態'] || 'active') !== 'active') {
      throw new Error('日曆對應工作「' + target.jobName + '」已停用，請先啟用 Jobs 項目。');
    }
    properties.setProperty('CALENDAR_JOB_ID_' + calendarId, String(job['工作編號']));
    result[calendarId] = String(job['工作編號']);
  });
  return result;
}

/**
 * 每小時自動觸發同步的無人值守函式。
 */
function ensureCalendarAutoSyncTrigger_() {
  var properties = PropertiesService.getScriptProperties();
  var triggers = ScriptApp.getProjectTriggers().filter(function (trigger) {
    return trigger.getHandlerFunction() === 'autoSyncCalendarTrigger';
  });
  if (triggers.length !== 1 ||
      properties.getProperty(CALENDAR_AUTO_SYNC_INTERVAL_KEY) !== '30') {
    deleteCalendarAutoSyncTriggers_();
    ScriptApp.newTrigger('autoSyncCalendarTrigger').timeBased().everyMinutes(30).create();
    properties.setProperty(CALENDAR_AUTO_SYNC_INTERVAL_KEY, '30');
  }
  return { ok: true, msg: '已確保 Google 日曆每 30 分鐘自動核對。' };
}

function deleteCalendarAutoSyncTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'autoSyncCalendarTrigger') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
}

function autoSyncCalendarTrigger() {
  return syncCalendarToAssignments_(null, null);
}

function startCalendarThreeMonthImport() {
  requireCalendarHistoryOwner_();
  var properties = PropertiesService.getScriptProperties();
  if (properties.getProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY)) {
    throw new Error('三個月匯入已在進行中；請執行 resumeCalendarThreeMonthImport() 繼續。');
  }
  if (properties.getProperty(CALENDAR_HISTORY_STATE_KEY)) {
    throw new Error('歷史匯入仍在進行中；請先完成或恢復歷史匯入，再開始三個月匯入。');
  }

  deleteCalendarAutoSyncTriggers_();
  var startDate = new Date();
  startDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
  var endDate = addCalendarMonths_(startDate, 3);
  properties.setProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY, JSON.stringify({
    startDate: fmtDate_(startDate),
    endDate: fmtDate_(endDate),
    nextDate: fmtDate_(startDate),
    added: 0,
    updated: 0,
    cancelled: 0,
    unmatched: 0
  }));
  return continueCalendarThreeMonthImport_();
}

function resumeCalendarThreeMonthImport() {
  requireCalendarHistoryOwner_();
  return continueCalendarThreeMonthImport_();
}

function continueCalendarThreeMonthImport_() {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(30000)) throw new Error('三個月匯入正在執行中，請稍後再試。');

  try {
    deleteCalendarInitialImportTriggers_();
    var properties = PropertiesService.getScriptProperties();
    var savedState = properties.getProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY);
    if (!savedState) throw new Error('找不到三個月匯入進度；請先執行 startCalendarThreeMonthImport()。');

    var state = JSON.parse(savedState);
    var batchStart = parseCalendarDate_(state.nextDate);
    var importEnd = parseCalendarDate_(state.endDate);
    var batchEnd = new Date(
      batchStart.getFullYear(),
      batchStart.getMonth(),
      batchStart.getDate() + CALENDAR_INITIAL_IMPORT_BATCH_DAYS - 1
    );
    if (batchEnd > importEnd) batchEnd = importEnd;

    var result = syncCalendarToAssignments_(fmtDate_(batchStart), null, fmtDate_(batchEnd));
    state.added = Number(state.added || 0) + result.added;
    state.updated = Number(state.updated || 0) + result.updated;
    state.cancelled = Number(state.cancelled || 0) + result.cancelled;
    state.unmatched = Number(state.unmatched || 0) + result.unmatched;
    var nextDate = new Date(batchEnd.getFullYear(), batchEnd.getMonth(), batchEnd.getDate() + 1);
    if (nextDate > importEnd) {
      properties.deleteProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY);
      ensureCalendarAutoSyncTrigger_();
      var completeMessage = '三個月匯入完成：累計新增 ' + state.added + ' 筆、更新 ' +
        state.updated + ' 筆、取消 ' + state.cancelled + ' 筆、未配對 ' +
        state.unmatched + ' 筆；已設定每 30 分鐘自動核對。';
      Logger.log(completeMessage);
      return {
        ok: true,
        complete: true,
        added: state.added,
        updated: state.updated,
        cancelled: state.cancelled,
        unmatched: state.unmatched,
        msg: completeMessage
      };
    }

    state.nextDate = fmtDate_(nextDate);
    properties.setProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY, JSON.stringify(state));
    var trigger = ScriptApp.newTrigger('continueCalendarThreeMonthImportTrigger')
      .timeBased()
      .after(60 * 1000)
      .create();
    state.triggerUid = trigger.getUniqueId();
    properties.setProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY, JSON.stringify(state));
    var progressMessage = '已匯入至 ' + fmtDate_(batchEnd) + '；累計新增 ' + state.added +
      ' 筆、更新 ' + state.updated + ' 筆；下一批由 ' + state.nextDate + ' 繼續。';
    Logger.log(progressMessage);
    return {
      ok: true,
      complete: false,
      added: state.added,
      updated: state.updated,
      cancelled: state.cancelled,
      unmatched: state.unmatched,
      nextDate: state.nextDate,
      msg: progressMessage
    };
  } finally {
    lock.releaseLock();
  }
}

function continueCalendarThreeMonthImportTrigger(event) {
  var savedState = PropertiesService.getScriptProperties()
    .getProperty(CALENDAR_INITIAL_IMPORT_STATE_KEY);
  if (!event || !event.triggerUid || !savedState) {
    throw new Error('無效的三個月匯入觸發器呼叫。');
  }
  var state = JSON.parse(savedState);
  if (String(state.triggerUid || '') !== String(event.triggerUid)) {
    throw new Error('三個月匯入觸發器 ID 不符，已拒絕執行。');
  }
  return continueCalendarThreeMonthImport_();
}

function deleteCalendarInitialImportTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'continueCalendarThreeMonthImportTrigger') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
}

function backfillCalendarAssignmentEmployees() {
  requireCalendarHistoryOwner_();
  var lock = acquireCalendarSyncLock_(30000);
  if (!lock.acquired) throw new Error('日曆同步正在執行中，請稍後再試。');

  try {
    var employees = readAll_('Employees');
    var aliases = readCalendarEmployeeAliases_();
    var assignments = readAll_('Assignments');
    var employeesById = {};
    var pendingUpdates = [];
    var unmatched = 0;

    employees.forEach(function (employee) {
      var employeeId = String(employee['員工編號'] || '');
      if (employeeId) employeesById[employeeId] = employee;
    });

    assignments.forEach(function (assignment) {
      var employeeId = String(assignment['員工編號'] || '').trim();
      var matchedEmployee = employeeId ? employeesById[employeeId] : null;

      if (!matchedEmployee) {
        var matchingText = String(assignment['工作名稱'] || '') + ' ' +
          String(assignment['備註'] || '') + ' ' + String(assignment['員工姓名'] || '');
        matchedEmployee = findCalendarEmployee_(matchingText, employees, aliases);
      }

      if (!matchedEmployee) {
        unmatched++;
        return;
      }

      if (employeeId !== String(matchedEmployee['員工編號']) ||
          String(assignment['員工姓名'] || '').trim() !== String(matchedEmployee['姓名'] || '').trim()) {
        pendingUpdates.push({
          row: assignment.__row,
          employeeId: matchedEmployee['員工編號'],
          employeeName: matchedEmployee['姓名']
        });
      }
    });

    if (pendingUpdates.length) {
      var assignmentSheet = getSheet_('Assignments');
      var rowCount = assignmentSheet.getLastRow() - 1;
      if (rowCount > 0) {
        var employeeColumns = assignmentSheet.getRange(2, 2, rowCount, 2).getValues();
        pendingUpdates.forEach(function (item) {
          employeeColumns[item.row - 2] = [item.employeeId, item.employeeName];
        });
        assignmentSheet.getRange(2, 2, rowCount, 2).setValues(employeeColumns);
      }
    }

    return {
      ok: true,
      updated: pendingUpdates.length,
      unmatched: unmatched,
      msg: '員工資料回填完成：更新 ' + pendingUpdates.length + ' 筆；有 ' + unmatched + ' 筆未能唯一對應，請人工檢查。'
    };
  } finally {
    lock.releaseLock();
  }
}

function startCalendarHistoryBackfill() {
  requireCalendarHistoryOwner_();
  return startCalendarHistoryBackfill_();
}

function resumeCalendarHistoryBackfill() {
  requireCalendarHistoryOwner_();
  return continueCalendarHistoryBackfill_();
}

function requireCalendarHistoryOwner_() {
  var activeEmail = Session.getActiveUser().getEmail();
  var effectiveEmail = Session.getEffectiveUser().getEmail();
  if (!activeEmail || activeEmail !== effectiveEmail) {
    throw new Error('請以 Apps Script 專案擁有者帳戶，在編輯器中執行歷史匯入。');
  }
}

function startCalendarHistoryBackfill_() {
  var properties = PropertiesService.getScriptProperties();
  if (properties.getProperty(CALENDAR_HISTORY_STATE_KEY)) {
    throw new Error('歷史匯入已在進行中；請執行 continueCalendarHistoryBackfill_ 繼續。');
  }

  var today = new Date();
  var endDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  var startDate = addCalendarMonths_(endDate, -24);
  properties.setProperty(CALENDAR_HISTORY_STATE_KEY, JSON.stringify({
    startDate: fmtDate_(startDate),
    endDate: fmtDate_(endDate),
    nextDate: fmtDate_(startDate)
  }));
  Logger.log('開始歷史匯入：' + fmtDate_(startDate) + ' 至 ' + fmtDate_(endDate));

  return continueCalendarHistoryBackfill_();
}

function continueCalendarHistoryBackfill_() {
  var lock = LockService.getUserLock();
  if (!lock.tryLock(30000)) throw new Error('歷史匯入正在執行中，請稍後再試。');

  try {
    deleteCalendarHistoryTriggers_();

    var properties = PropertiesService.getScriptProperties();
    var savedState = properties.getProperty(CALENDAR_HISTORY_STATE_KEY);
    if (!savedState) throw new Error('找不到歷史匯入進度；請先執行 startCalendarHistoryBackfill_。');

    var state = JSON.parse(savedState);
    var batchStart = parseCalendarDate_(state.nextDate);
    var historyEnd = parseCalendarDate_(state.endDate);
    if (batchStart > historyEnd) {
      properties.deleteProperty(CALENDAR_HISTORY_STATE_KEY);
      Logger.log('歷史匯入已完成。');
      return { ok: true, complete: true, msg: '歷史匯入已完成。' };
    }

    var batchEnd = new Date(batchStart.getFullYear(), batchStart.getMonth(), batchStart.getDate() + CALENDAR_HISTORY_BATCH_DAYS - 1);
    if (batchEnd > historyEnd) batchEnd = historyEnd;

    var result = syncCalendarToAssignments_(fmtDate_(batchStart), null, fmtDate_(batchEnd));
    var nextDate = new Date(batchEnd.getFullYear(), batchEnd.getMonth(), batchEnd.getDate() + 1);
    if (nextDate > historyEnd) {
      properties.deleteProperty(CALENDAR_HISTORY_STATE_KEY);
      Logger.log('歷史匯入已完成：' + state.startDate + ' 至 ' + state.endDate);
      return {
        ok: true,
        complete: true,
        added: result.added,
        updated: result.updated,
        unmatched: result.unmatched,
        msg: '歷史匯入已完成：' + state.startDate + ' 至 ' + state.endDate
      };
    }

    state.nextDate = fmtDate_(nextDate);
    properties.setProperty(CALENDAR_HISTORY_STATE_KEY, JSON.stringify(state));
    var trigger = ScriptApp.newTrigger('continueCalendarHistoryBackfillTrigger')
      .timeBased()
      .after(60 * 1000)
      .create();
    state.triggerUid = trigger.getUniqueId();
    properties.setProperty(CALENDAR_HISTORY_STATE_KEY, JSON.stringify(state));

    var progress = '已處理 ' + fmtDate_(batchStart) + ' 至 ' + fmtDate_(batchEnd) +
      '；下批由 ' + state.nextDate + ' 繼續。';
    Logger.log(progress);
    return {
      ok: true,
      complete: false,
      added: result.added,
      updated: result.updated,
      unmatched: result.unmatched,
      nextDate: state.nextDate,
      msg: progress
    };
  } finally {
    lock.releaseLock();
  }
}

function continueCalendarHistoryBackfillTrigger(event) {
  var savedState = PropertiesService.getScriptProperties().getProperty(CALENDAR_HISTORY_STATE_KEY);
  if (!event || !event.triggerUid || !savedState) {
    throw new Error('無效的歷史匯入觸發器呼叫。');
  }
  var state = JSON.parse(savedState);
  if (String(state.triggerUid || '') !== String(event.triggerUid)) {
    throw new Error('歷史匯入觸發器 ID 不符，已拒絕執行。');
  }
  return continueCalendarHistoryBackfill_();
}

function deleteCalendarHistoryTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'continueCalendarHistoryBackfillTrigger') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
}

function getCalendarSyncWindow_(targetDateStr, endDateStr) {
  var start;
  var end;

  if (targetDateStr && endDateStr) {
    start = parseCalendarDate_(targetDateStr);
    var lastDate = parseCalendarDate_(endDateStr);
    if (start > lastDate) throw new Error('同步開始日期不可晚於結束日期。');
    start = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0);
    end = new Date(lastDate.getFullYear(), lastDate.getMonth(), lastDate.getDate(), 23, 59, 59);
    return { start: start, end: end };
  }

  if (targetDateStr) {
    start = parseCalendarDate_(targetDateStr);
    start = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0);
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 59);
  } else {
    var now = new Date();
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    var endDate = addCalendarMonths_(start, 3);
    end = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 23, 59, 59);
  }

  return { start: start, end: end };
}

function parseCalendarDate_(dateStr) {
  var value = String(dateStr || '');
  var match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error('日期格式必須為 YYYY-MM-DD。');
  var date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (fmtDate_(date) !== value) throw new Error('指定日期無效：' + value);
  return date;
}

function addCalendarMonths_(date, monthCount) {
  var targetMonth = new Date(date.getFullYear(), date.getMonth() + monthCount, 1);
  var lastDay = new Date(targetMonth.getFullYear(), targetMonth.getMonth() + 1, 0).getDate();
  targetMonth.setDate(Math.min(date.getDate(), lastDay));
  return targetMonth;
}

function getTargetCalendars_(calendarNameOrId) {
  if (calendarNameOrId) return [getCalendarByNameOrId_(calendarNameOrId)];

  var calendars = [];
  var missingIds = [];
  TARGET_CALENDARS.forEach(function (target) {
    if (!target.id) {
      missingIds.push(target.name);
      return;
    }
    var calendar = CalendarApp.getCalendarById(target.id);
    if (!calendar) throw new Error('無法存取日曆「' + target.name + '」，請確認日曆 ID 與分享權限。');
    calendars.push(calendar);
  });

  if (missingIds.length) {
    throw new Error('請先在 Calendar.js 填入以下日曆 ID：' + missingIds.join('、'));
  }
  if (!calendars.length) throw new Error('TARGET_CALENDARS 尚未設定任何日曆。');
  return calendars;
}

function getCalendarByNameOrId_(nameOrId) {
  var configured = TARGET_CALENDARS.filter(function (target) {
    return target.id === nameOrId || target.name === nameOrId;
  })[0];
  if (configured) {
    if (!configured.id) throw new Error('日曆「' + configured.name + '」尚未設定 ID。');
    var configuredCalendar = CalendarApp.getCalendarById(configured.id);
    if (!configuredCalendar) throw new Error('無法存取日曆「' + configured.name + '」，請確認日曆 ID 與分享權限。');
    return configuredCalendar;
  }

  var calendar = CalendarApp.getCalendarById(nameOrId);
  if (calendar) return calendar;

  var calendars = CalendarApp.getCalendarsByName(nameOrId);
  if (calendars.length === 1) return calendars[0];
  if (calendars.length > 1) throw new Error('有多個日曆名稱為「' + nameOrId + '」，請改用日曆 ID。');
  throw new Error('找不到日曆「' + nameOrId + '」，請確認名稱或 ID。');
}

function getAssignmentEventId_(assignment) {
  return String(assignment['日曆EventID'] || assignment['日曆事件ID'] || '');
}

function getCalendarEventKey_(calendarId, eventId, startTime) {
  var startTimestamp = startTime && typeof startTime.getTime === 'function'
    ? startTime.getTime()
    : NaN;
  if (!isFinite(startTimestamp)) {
    throw new Error('日曆行程開始時間無效，無法建立唯一識別碼。');
  }
  return String(calendarId || '') + '::' + String(eventId || '') + '::' + startTimestamp;
}

function getCalendarEventIdPart_(storedEventId) {
  return parseCalendarEventIdentity_(storedEventId).eventId;
}

function parseCalendarEventIdentity_(storedEventId) {
  var parts = String(storedEventId || '').split('::');
  if (parts.length >= 3 && /^\d+$/.test(parts[parts.length - 1])) {
    return {
      calendarId: parts[0],
      eventId: parts.slice(1, -1).join('::'),
      startTime: parts[parts.length - 1]
    };
  }
  if (parts.length === 2) {
    return { calendarId: parts[0], eventId: parts[1], startTime: '' };
  }
  return { calendarId: '', eventId: String(storedEventId || ''), startTime: '' };
}

function findLegacyCalendarEventRow_(rows, patch, claimedRows, calendarId) {
  var candidates = (rows || []).filter(function (row) {
    return !claimedRows[row.__row] &&
      (!row.__legacyCalendarId || row.__legacyCalendarId === calendarId);
  });
  if (!candidates.length) return null;

  var exactMatches = candidates.filter(function (row) {
    return fmtDate_(row['日期']) === fmtDate_(patch['日期']) &&
      String(row['工作名稱'] || '') === String(patch['工作名稱'] || '') &&
      String(row['開始時間'] || '') === String(patch['開始時間'] || '') &&
      String(row['結束時間'] || '') === String(patch['結束時間'] || '');
  });
  if (exactMatches.length === 1) return exactMatches[0];
  return candidates.length === 1 ? candidates[0] : null;
}

function hasCalendarPatchChanges_(assignment, patch) {
  return Object.keys(patch).some(function (key) {
    var currentValue = key === '日期'
      ? fmtDate_(assignment[key])
      : String(assignment[key] || '');
    var nextValue = key === '日期'
      ? fmtDate_(patch[key])
      : String(patch[key] || '');
    return currentValue !== nextValue;
  });
}

function findCalendarEmployee_(title, employees, aliasRows) {
  var normalizedTitle = normalizeCalendarText_(title);
  if (!normalizedTitle) return null;

  var matchesById = {};
  employees.forEach(function (employee) {
    if (String(employee['狀態'] || '').toLowerCase() === 'inactive') return;

    var empId = String(employee['員工編號'] || '');
    var employeeName = String(employee['姓名'] || '').trim();
    var candidates = [employeeName].concat(CALENDAR_EMPLOYEE_ALIASES[empId] || []);
    var matched = candidates.some(function (candidate) {
      var normalizedCandidate = normalizeCalendarText_(candidate);
      return normalizedCandidate.length >= 2 && normalizedTitle.indexOf(normalizedCandidate) !== -1;
    });

    if (matched) matchesById[empId] = employee;
  });

  (aliasRows || []).forEach(function (aliasRow) {
    var alias = normalizeCalendarText_(aliasRow.alias);
    if (alias.length < 2 || normalizedTitle.indexOf(alias) === -1) return;
    var normalizedName = normalizeCalendarText_(aliasRow.name);
    var normalizedEmail = String(aliasRow.email || '').trim().toLowerCase();
    employees.forEach(function (employee) {
      if (String(employee['狀態'] || '').toLowerCase() === 'inactive') return;
      var nameMatches = normalizeCalendarText_(employee['姓名']) === normalizedName;
      var emailMatches = normalizedEmail &&
        String(employee['電郵'] || '').trim().toLowerCase() === normalizedEmail;
      if (nameMatches || emailMatches) {
        var empId = String(employee['員工編號'] || '');
        if (empId) matchesById[empId] = employee;
      }
    });
  });

  var matches = Object.keys(matchesById);
  return matches.length === 1 ? matchesById[matches[0]] : null;
}

function readCalendarEmployeeAliases_() {
  var spreadsheet = SpreadsheetApp.openById(EMPLOYEE_ALIAS_SPREADSHEET_ID);
  var sheet = spreadsheet.getSheetById(EMPLOYEE_ALIAS_SHEET_ID);
  if (!sheet) throw new Error('找不到員工簡稱對照表工作表（gid=' + EMPLOYEE_ALIAS_SHEET_ID + '）。');

  var values = sheet.getDataRange().getValues();
  if (values.length < 2) throw new Error('員工簡稱對照表沒有員工資料。');

  var headers = values[0].map(function (value) { return String(value || '').trim(); });
  var nameColumn = headers.indexOf('中文名');
  var aliasColumn = headers.indexOf('簡稱');
  var emailColumn = headers.indexOf('電郵');
  if (nameColumn === -1 || aliasColumn === -1) {
    throw new Error('員工簡稱對照表必須包含「中文名」和「簡稱」欄。');
  }

  var aliases = [];
  for (var rowIndex = 1; rowIndex < values.length; rowIndex++) {
    var name = String(values[rowIndex][nameColumn] || '').trim();
    var alias = String(values[rowIndex][aliasColumn] || '').trim();
    var email = emailColumn === -1 ? '' : String(values[rowIndex][emailColumn] || '').trim();
    if (name && alias) aliases.push({ name: name, alias: alias, email: email });
  }
  if (!aliases.length) throw new Error('員工簡稱對照表中沒有有效的簡稱資料。');
  return aliases;
}

function normalizeCalendarText_(value) {
  return String(value || '').toLowerCase().replace(/[\s\u3000\-_.,，。:：/\\()（）\[\]【】'’"]/g, '');
}

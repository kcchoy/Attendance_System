/**
 * CalendarCleanup.js — 臨時日曆「標題＋說明」批次匯出、修改、刪除與拆分工具
 * （整理完日曆並確認同步正常後，可刪除此暫存檔及 Google Sheet「日曆整理暫存」分頁）
 */

var CLEANUP_SHEET_NAME = '日曆整理暫存';
var CLEANUP_COL_ = {
  CALENDAR_NAME: 0,
  DATE: 1,
  WEEKDAY: 2,
  TIME: 3,
  MATCH_STATUS: 4,
  OLD_TITLE: 5,
  OLD_DESC: 6,
  NEW_TITLE: 7,
  NEW_DESC: 8,
  SPLIT_COACH: 9,
  ACTION: 10,
  APPLY_STATUS: 11,
  CALENDAR_ID: 12,
  EVENT_ID: 13,
  START_TS: 14
};

/**
 * 1. 匯出未來 3 個月日曆（含標題及說明）至「日曆整理暫存」工作表
 */
function exportCalendarForCleanup_() {
  requireScriptOwner_('exportCalendarForCleanup');
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(CLEANUP_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(CLEANUP_SHEET_NAME);
  sheet.clear();

  var headers = [
    '日曆名稱',
    '日期',
    '星期',
    '時間',
    '系統配對狀態',
    '原標題',
    '原說明',
    '新標題（可修改）',
    '新說明（可修改）',
    '拆分教練（可填多位，如：殷海明、陳大文）',
    '操作（留空=更新 / 填「刪除」=移除）',
    '寫回狀態',
    '日曆ID',
    '事件ID',
    '開始時間戳'
  ];
  sheet.appendRow(headers);
  sheet.getRange(1, 1, 1, headers.length)
    .setBackground('#1a73e8')
    .setFontColor('#ffffff')
    .setFontWeight('bold');
  sheet.setFrozenRows(1);

  var employees = readAll_('Employees').filter(function (emp) {
    return String(emp['狀態'] || '').toLowerCase() !== 'inactive';
  });
  var aliases = readCalendarEmployeeAliases_();

  var weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  var now = new Date();
  var start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  var end = addCalendarMonths_(start, 3);
  var tz = Session.getScriptTimeZone();
  var rows = [];

  TARGET_CALENDARS.forEach(function (target) {
    if (!target.id) return;
    var cal = CalendarApp.getCalendarById(target.id);
    if (!cal) throw new Error('找不到日曆「' + target.name + '」（' + target.id + '）。');

    cal.getEvents(start, end).forEach(function (evt) {
      var title = String(evt.getTitle() || '').trim();
      var desc = String(evt.getDescription() || '').trim();
      var evtStart = evt.getStartTime();
      var evtEnd = evt.getEndTime();

      var matchedNames = detectAllMatchedEmployees_(title + ' ' + desc, employees, aliases);
      var statusText = '';
      if (matchedNames.length === 1) {
        statusText = '✅ ' + matchedNames[0];
      } else if (matchedNames.length > 1) {
        statusText = '⚠️ 偵測到多人：' + matchedNames.join('、');
      } else {
        statusText = '❌ 未配對（缺人名或別名未登記）';
      }

      var timeRange = Utilities.formatDate(evtStart, tz, 'HH:mm') + '-' +
        Utilities.formatDate(evtEnd, tz, 'HH:mm');

      rows.push([
        target.name,
        fmtDate_(evtStart),
        '星期' + weekdays[evtStart.getDay()],
        timeRange,
        statusText,
        title,
        desc,
        title,
        desc,
        '',
        '',
        '',
        target.id,
        evt.getId(),
        String(evtStart.getTime())
      ]);
    });
  });

  // 按「日曆 ➔ 星期 ➔ 時間 ➔ 原標題 ➔ 日期」排序，令每週重複班排埋一齊方便向下拉格複製
  rows.sort(function (a, b) {
    return a[CLEANUP_COL_.CALENDAR_NAME].localeCompare(b[CLEANUP_COL_.CALENDAR_NAME]) ||
      a[CLEANUP_COL_.WEEKDAY].localeCompare(b[CLEANUP_COL_.WEEKDAY]) ||
      a[CLEANUP_COL_.TIME].localeCompare(b[CLEANUP_COL_.TIME]) ||
      a[CLEANUP_COL_.OLD_TITLE].localeCompare(b[CLEANUP_COL_.OLD_TITLE]) ||
      a[CLEANUP_COL_.DATE].localeCompare(b[CLEANUP_COL_.DATE]);
  });

  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
    sheet.getRange(2, CLEANUP_COL_.DATE + 1, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, CLEANUP_COL_.START_TS + 1, rows.length, 1).setNumberFormat('@');
  }

  var msg = '匯出完成，共 ' + rows.length + ' 筆行程。請打開「' + CLEANUP_SHEET_NAME + '」分頁整理。';
  Logger.log(msg);
  return { ok: true, exported: rows.length, msg: msg };
}

/**
 * 2. 將「日曆整理暫存」的修改、刪除與拆分一鍵寫回 Google 日曆
 * （已批次讀取日曆並標記寫回狀態，避免重複執行或逾時重跑時重複拆分）
 */
function applyCalendarCleanup_() {
  requireScriptOwner_('applyCalendarCleanup');
  var lock = typeof acquireCalendarSyncLock_ === 'function'
    ? acquireCalendarSyncLock_(30000)
    : { acquired: true, releaseLock: function () {} };
  if (!lock.acquired) throw new Error('日曆同步正在執行中，請稍後再試。');

  try {
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(CLEANUP_SHEET_NAME);
    if (!sheet) throw new Error('找不到「' + CLEANUP_SHEET_NAME + '」工作表。');

    var data = sheet.getDataRange().getValues();
    if (data.length < 2) return { ok: true, updated: 0, deleted: 0, splitCreated: 0, skipped: 0, msg: '沒有資料列。' };

    var employees = readAll_('Employees').filter(function (emp) {
      return String(emp['狀態'] || '').toLowerCase() !== 'inactive';
    });
    var aliases = readCalendarEmployeeAliases_();

    // 預先找出所有待處理列並按日曆統計最小／最大時間窗，減少 CalendarApp API 次數
    var pendingRows = [];
    var calWindows = Object.create(null);

    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      var applyStatus = String(row[CLEANUP_COL_.APPLY_STATUS] || '').trim();
      if (applyStatus.indexOf('已') === 0) continue;

      var oldTitle = String(row[CLEANUP_COL_.OLD_TITLE] || '').trim();
      var oldDesc = String(row[CLEANUP_COL_.OLD_DESC] || '').trim();
      var newTitle = String(row[CLEANUP_COL_.NEW_TITLE] || '').trim();
      var newDesc = String(row[CLEANUP_COL_.NEW_DESC] || '').trim();
      var splitCoach = String(row[CLEANUP_COL_.SPLIT_COACH] || '').trim();
      var action = String(row[CLEANUP_COL_.ACTION] || '').trim();
      var calId = String(row[CLEANUP_COL_.CALENDAR_ID] || '').trim();
      var eventId = String(row[CLEANUP_COL_.EVENT_ID] || '').trim();
      var startTs = Number(row[CLEANUP_COL_.START_TS]);

      var hasChange = (action === '刪除') || (newTitle !== oldTitle) || (newDesc !== oldDesc) || (splitCoach !== '');
      if (!hasChange) continue;

      if (!calId || !eventId || !isFinite(startTs)) {
        row[CLEANUP_COL_.APPLY_STATUS] = '⚠️ 缺少日曆或事件識別資料';
        continue;
      }

      pendingRows.push({
        rowIndex: i,
        oldTitle: oldTitle,
        oldDesc: oldDesc,
        newTitle: newTitle,
        newDesc: newDesc,
        splitCoach: splitCoach,
        action: action,
        calId: calId,
        eventId: eventId,
        startTs: startTs
      });

      if (!calWindows[calId]) {
        calWindows[calId] = { minTs: startTs, maxTs: startTs };
      } else {
        if (startTs < calWindows[calId].minTs) calWindows[calId].minTs = startTs;
        if (startTs > calWindows[calId].maxTs) calWindows[calId].maxTs = startTs;
      }
    }

    if (!pendingRows.length) {
      var sampleRow = data[1];
      var diagMsg = '寫回日曆完成！已更新：0 筆；已拆分新增：0 筆；已刪除：0 筆。（偵測到所有列嘅 H 新標題與 F 原標題、I 新說明與 G 原說明完全相同，且 J 拆分與 K 操作皆空白；例如第 2 列 F=「' +
        String(sampleRow[CLEANUP_COL_.OLD_TITLE] || '') + '」、H=「' +
        String(sampleRow[CLEANUP_COL_.NEW_TITLE] || '') + '」。若你已直接改好 Google 日曆，請改為執行 autoSyncCalendarTrigger 同步到 Assignments。）';
      Logger.log(diagMsg);
      return { ok: true, updated: 0, deleted: 0, splitCreated: 0, skipped: 0, msg: diagMsg };
    }

    // 每個日曆只呼叫一次 getEvents 建立索引
    var eventsByCalendarAndKey = Object.create(null);
    Object.keys(calWindows).forEach(function (calId) {
      var cal = CalendarApp.getCalendarById(calId);
      if (!cal) return;
      var win = calWindows[calId];
      var index = Object.create(null);
      cal.getEvents(new Date(win.minTs - 60000), new Date(win.maxTs + 60000)).forEach(function (evt) {
        var key = String(evt.getId() || '') + '::' + String(evt.getStartTime().getTime());
        if (!index[key]) index[key] = [];
        index[key].push(evt);
      });
      eventsByCalendarAndKey[calId] = { calendar: cal, index: index };
    });

    var updated = 0;
    var deleted = 0;
    var splitCreated = 0;
    var skipped = 0;

    try {
      pendingRows.forEach(function (item) {
        var row = data[item.rowIndex];
        var calEntry = eventsByCalendarAndKey[item.calId];
        if (!calEntry) {
          row[CLEANUP_COL_.APPLY_STATUS] = '⚠️ 找不到日曆';
          skipped++;
          return;
        }

        var key = item.eventId + '::' + String(item.startTs);
        var matches = calEntry.index[key] || [];
        if (matches.length !== 1) {
          row[CLEANUP_COL_.APPLY_STATUS] = matches.length === 0
            ? '⚠️ 找不到行程（可能已被修改或刪除）'
            : '⚠️ 同一時間有多筆相同 EventID，已略過';
          skipped++;
          return;
        }

        var evt = matches[0];
        if (item.action === '刪除') {
          evt.deleteEvent();
          row[CLEANUP_COL_.APPLY_STATUS] = '已刪除';
          deleted++;
          return;
        }

        var titleChanged = item.newTitle && item.newTitle !== item.oldTitle;
        var effectiveDesc = item.newDesc;
        if (item.splitCoach && effectiveDesc) {
          effectiveDesc = buildSplitEventDescription_(effectiveDesc, '', [item.splitCoach], employees, aliases);
        }
        var descChanged = effectiveDesc !== item.oldDesc;
        if (titleChanged) evt.setTitle(item.newTitle);
        if (descChanged) evt.setDescription(effectiveDesc);
        if (titleChanged || descChanged) updated++;

        if (item.splitCoach) {
          var effectiveTitle = item.newTitle || item.oldTitle;
          var splitCoaches = parseSplitCoachList_(item.splitCoach);
          var primaryNames = detectAllMatchedEmployees_(effectiveTitle + ' ' + effectiveDesc, employees, aliases);
          var allInvolvedNames = mergeUniqueNames_(primaryNames, splitCoaches);
          var targetPrimary = primaryNames.length === 1 ? primaryNames[0] : '';

          if (splitCoaches.length) {
            if (targetPrimary) {
              var cleanedPrimaryTitle = buildSplitEventTitle_(
                effectiveTitle, targetPrimary, allInvolvedNames, employees, aliases
              );
              if (cleanedPrimaryTitle !== effectiveTitle) {
                evt.setTitle(cleanedPrimaryTitle);
                if (!titleChanged) {
                  titleChanged = true;
                  updated++;
                }
              }
            }

            splitCoaches.forEach(function (coachName) {
              var splitTitle = buildSplitEventTitle_(
                effectiveTitle, coachName, allInvolvedNames, employees, aliases
              );
              var splitDesc = buildSplitEventDescription_(
                item.newDesc, coachName, allInvolvedNames, employees, aliases
              );

              calEntry.calendar.createEvent(
                splitTitle,
                evt.getStartTime(),
                evt.getEndTime(),
                { location: evt.getLocation(), description: splitDesc }
              );
              splitCreated++;
            });
            row[CLEANUP_COL_.APPLY_STATUS] = (titleChanged || descChanged) ? '已更新並拆分' : '已拆分';
          } else {
            row[CLEANUP_COL_.APPLY_STATUS] = '已更新';
          }
        } else {
          row[CLEANUP_COL_.APPLY_STATUS] = '已更新';
        }
      });
    } finally {
      // 無論是否中途發生異常，立即將已處理狀態寫回工作表，防止重跑時重複拆分
      var statusColumn = data.slice(1).map(function (row) {
        return [row[CLEANUP_COL_.APPLY_STATUS] || ''];
      });
      if (statusColumn.length) {
        sheet.getRange(2, CLEANUP_COL_.APPLY_STATUS + 1, statusColumn.length, 1).setValues(statusColumn);
      }
    }

    var msg = '寫回日曆完成！已更新：' + updated + ' 筆；已拆分新增：' + splitCreated +
      ' 筆；已刪除：' + deleted + ' 筆' + (skipped ? '；略過：' + skipped + ' 筆（請查看寫回狀態欄）' : '。');
    Logger.log(msg);
    return { ok: true, updated: updated, deleted: deleted, splitCreated: splitCreated, skipped: skipped, msg: msg };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 3. 一鍵自動拆分日曆中「同一個日曆ID + 事件ID 偵測到多位員工」的未來 3 個月行程
 * （會保留原行程給第 1 位員工，並為第 2 位起每位員工建立獨立日曆行程；重跑不會重複建立）
 */
function splitMultiCoachCalendarEvents_() {
  requireScriptOwner_('splitMultiCoachCalendarEvents');
  var lock = typeof acquireCalendarSyncLock_ === 'function'
    ? acquireCalendarSyncLock_(30000)
    : { acquired: true, releaseLock: function () {} };
  if (!lock.acquired) throw new Error('日曆同步正在執行中，請稍後再試。');

  try {
    var employees = readAll_('Employees').filter(function (emp) {
      return String(emp['狀態'] || '').toLowerCase() !== 'inactive';
    });
    var aliases = readCalendarEmployeeAliases_();
    var nonWorkKeywords = ['放假', '休假', '營業時間', '休息', '會議'];

    var now = new Date();
    var start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    var end = addCalendarMonths_(start, 3);

    var splitSourceEvents = 0;
    var updatedEvents = 0;
    var createdEvents = 0;
    var skippedNonWork = 0;
    var skippedExisting = 0;

    TARGET_CALENDARS.forEach(function (target) {
      if (!target.id) return;
      var cal = CalendarApp.getCalendarById(target.id);
      if (!cal) throw new Error('找不到日曆「' + target.name + '」（' + target.id + '）。');

      var events = cal.getEvents(start, end);
      // 記錄每個時段已存在的單一教練事件，確保重跑不會重複建立
      var existingSingleCoachKeys = Object.create(null);
      events.forEach(function (evt) {
        var title = String(evt.getTitle() || '').trim();
        var desc = String(evt.getDescription() || '').trim();
        var matched = detectAllMatchedEmployees_(title + ' ' + desc, employees, aliases);
        if (matched.length === 1) {
          var slotKey = String(evt.getStartTime().getTime()) + '|' +
            String(evt.getEndTime().getTime()) + '|' + matched[0];
          existingSingleCoachKeys[slotKey] = true;
        }
      });

      events.forEach(function (evt) {
        var title = String(evt.getTitle() || '').trim();
        var desc = String(evt.getDescription() || '').trim();
        var isNonWork = nonWorkKeywords.some(function (kw) {
          return title.indexOf(kw) !== -1;
        });
        var matched = detectAllMatchedEmployees_(title + ' ' + desc, employees, aliases);
        if (matched.length <= 1) return;
        if (isNonWork) {
          skippedNonWork++;
          return;
        }

        splitSourceEvents++;
        var primaryCoach = matched[0];
        var nextPrimaryTitle = buildSplitEventTitle_(title, primaryCoach, matched, employees, aliases);
        var nextPrimaryDesc = buildSplitEventDescription_(desc, primaryCoach, matched, employees, aliases);

        if (nextPrimaryTitle !== title) {
          evt.setTitle(nextPrimaryTitle);
          updatedEvents++;
        }
        if (nextPrimaryDesc !== desc) {
          evt.setDescription(nextPrimaryDesc);
          if (nextPrimaryTitle === title) updatedEvents++;
        }

        var startTs = evt.getStartTime().getTime();
        var endTs = evt.getEndTime().getTime();
        var primarySlotKey = String(startTs) + '|' + String(endTs) + '|' + primaryCoach;
        existingSingleCoachKeys[primarySlotKey] = true;

        for (var i = 1; i < matched.length; i++) {
          var extraCoach = matched[i];
          var extraSlotKey = String(startTs) + '|' + String(endTs) + '|' + extraCoach;
          if (existingSingleCoachKeys[extraSlotKey]) {
            skippedExisting++;
            continue;
          }

          var extraTitle = buildSplitEventTitle_(title, extraCoach, matched, employees, aliases);
          var extraDesc = buildSplitEventDescription_(desc, extraCoach, matched, employees, aliases);
          cal.createEvent(
            extraTitle,
            evt.getStartTime(),
            evt.getEndTime(),
            { location: evt.getLocation(), description: extraDesc }
          );
          existingSingleCoachKeys[extraSlotKey] = true;
          createdEvents++;
        }
      });
    });

    var msg = '多人行程自動拆分完成！處理多教練原格：' + splitSourceEvents +
      ' 筆；更新原格：' + updatedEvents + ' 筆；新增拆分格：' + createdEvents + ' 筆' +
      (skippedExisting ? '；已存在略過：' + skippedExisting + ' 筆' : '') +
      (skippedNonWork ? '；略過非工作（放假/會議等）：' + skippedNonWork + ' 筆' : '') +
      '。請重新執行 exportCalendarForCleanup() 檢查或按「立即同步日曆」。';
    Logger.log(msg);
    return {
      ok: true,
      splitSourceEvents: splitSourceEvents,
      updatedEvents: updatedEvents,
      createdEvents: createdEvents,
      skippedExisting: skippedExisting,
      skippedNonWork: skippedNonWork,
      msg: msg
    };
  } finally {
    lock.releaseLock();
  }
}

function parseSplitCoachList_(rawValue) {
  var parts = String(rawValue || '').split(/[、,，/\n]+/);
  var seen = Object.create(null);
  var out = [];
  parts.forEach(function (part) {
    var name = part.trim();
    if (name && !seen[name]) {
      seen[name] = true;
      out.push(name);
    }
  });
  return out;
}

function mergeUniqueNames_(listA, listB) {
  var seen = Object.create(null);
  var out = [];
  (listA || []).concat(listB || []).forEach(function (name) {
    var trimmed = String(name || '').trim();
    if (trimmed && !seen[trimmed]) {
      seen[trimmed] = true;
      out.push(trimmed);
    }
  });
  return out;
}

/**
 * 輔助：找出標題與說明內所有符合的員工姓名（同步考慮 Employees、別名表與 CALENDAR_EMPLOYEE_ALIASES）
 */
function detectAllMatchedEmployees_(text, employees, aliasRows) {
  var normText = normalizeCalendarText_(text);
  if (!normText) return [];
  var found = Object.create(null);

  (employees || []).forEach(function (emp) {
    if (String(emp['狀態'] || '').toLowerCase() === 'inactive') return;
    var empId = String(emp['員工編號'] || '').trim();
    var empName = String(emp['姓名'] || '').trim();
    var candidates = [empName].concat(
      (typeof CALENDAR_EMPLOYEE_ALIASES !== 'undefined' && CALENDAR_EMPLOYEE_ALIASES[empId]) || []
    );
    var matched = candidates.some(function (candidate) {
      var normCandidate = normalizeCalendarText_(candidate);
      return normCandidate.length >= 2 && normText.indexOf(normCandidate) !== -1;
    });
    if (matched && empName) found[empName] = true;
  });

  (aliasRows || []).forEach(function (aliasRow) {
    var normAlias = normalizeCalendarText_(aliasRow.alias);
    if (normAlias.length < 2 || normText.indexOf(normAlias) === -1) return;
    var normTargetName = normalizeCalendarText_(aliasRow.name);
    var normTargetEmail = String(aliasRow.email || '').trim().toLowerCase();
    (employees || []).forEach(function (emp) {
      if (String(emp['狀態'] || '').toLowerCase() === 'inactive') return;
      var nameMatch = normalizeCalendarText_(emp['姓名']) === normTargetName;
      var emailMatch = normTargetEmail && String(emp['電郵'] || '').trim().toLowerCase() === normTargetEmail;
      if ((nameMatch || emailMatch) && emp['姓名']) {
        found[String(emp['姓名']).trim()] = true;
      }
    });
  });

  return Object.keys(found);
}

/**
 * 收集指定員工姓名對應的所有稱呼（姓名 + 別名），供拆分行程時移除第一位教練名字
 */
function getEmployeeTokensForCleanup_(names, employees, aliasRows) {
  var nameSet = Object.create(null);
  var normNameSet = Object.create(null);
  (names || []).forEach(function (name) {
    var trimmed = String(name || '').trim();
    if (!trimmed) return;
    nameSet[trimmed] = true;
    normNameSet[normalizeCalendarText_(trimmed)] = true;
  });

  var tokens = [];
  Object.keys(nameSet).forEach(function (name) { tokens.push(name); });

  (employees || []).forEach(function (emp) {
    var empName = String(emp['姓名'] || '').trim();
    if (!nameSet[empName] && !normNameSet[normalizeCalendarText_(empName)]) return;
    var empId = String(emp['員工編號'] || '').trim();
    var extras = (typeof CALENDAR_EMPLOYEE_ALIASES !== 'undefined' && CALENDAR_EMPLOYEE_ALIASES[empId]) || [];
    extras.forEach(function (alias) {
      if (String(alias || '').trim()) tokens.push(String(alias).trim());
    });
  });

  (aliasRows || []).forEach(function (aliasRow) {
    if (normNameSet[normalizeCalendarText_(aliasRow.name)] && String(aliasRow.alias || '').trim()) {
      tokens.push(String(aliasRow.alias).trim());
    }
  });

  // 長字詞優先移除，避免只移走前綴
  tokens.sort(function (a, b) { return b.length - a.length; });
  return tokens;
}

function escapeRegExpCleanup_(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSplitEventTitle_(title, targetCoach, allCoachNames, employees, aliasRows) {
  var base = String(title || '').trim();
  var allTokens = getEmployeeTokensForCleanup_(allCoachNames, employees, aliasRows);

  // 若標題尾端是「- 教練名」或「- 教練1 / 教練2」，先剝除整段尾端人名，保留中間如 "- MegaBox"
  var dashMatch = base.match(/^(.*?)\s*-\s*([^\-]+)$/);
  if (dashMatch) {
    var suffixRemaining = dashMatch[2];
    allTokens.forEach(function (token) {
      if (normalizeCalendarText_(token).length < 2) return;
      suffixRemaining = suffixRemaining.replace(new RegExp(escapeRegExpCleanup_(token), 'gi'), ' ');
    });
    var cleanedSuffix = suffixRemaining.replace(/[\s,，/、&+&和同()（）\[\]【】]+/g, '');
    if (!cleanedSuffix) {
      base = dashMatch[1].trim();
    }
  }

  // 若人名寫在標題中間（無用 "-" 分隔），移走其他教練字詞
  var targetNorm = normalizeCalendarText_(targetCoach);
  var otherNames = (allCoachNames || []).filter(function (name) {
    return normalizeCalendarText_(name) !== targetNorm;
  });
  var otherTokens = getEmployeeTokensForCleanup_(otherNames, employees, aliasRows);
  otherTokens.forEach(function (token) {
    if (normalizeCalendarText_(token).length < 2) return;
    base = base.replace(new RegExp(escapeRegExpCleanup_(token), 'gi'), ' ');
  });

  // 清除移走其他教練後留下來的空括號或頭尾多餘符號
  base = base
    .replace(/\(\s*[,，/、&\s]*\)/g, '')
    .replace(/（\s*[,，/、&\s]*）/g, '')
    .replace(/[\s,，/、&]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return (base ? base + ' - ' : '') + String(targetCoach || '').trim();
}

function buildSplitEventDescription_(desc, splitCoach, primaryNames, employees, aliasRows) {
  var text = String(desc || '').trim();
  if (!text) return '';

  // 只排除第一位教練（不可把 splitCoach 自己移走）
  var splitNorm = normalizeCalendarText_(splitCoach);
  var otherPrimaryNames = (primaryNames || []).filter(function (name) {
    return normalizeCalendarText_(name) !== splitNorm;
  });
  var tokens = getEmployeeTokensForCleanup_(otherPrimaryNames, employees, aliasRows);

  tokens.forEach(function (token) {
    if (normalizeCalendarText_(token).length < 2) return;
    var re = new RegExp(escapeRegExpCleanup_(token), 'gi');
    text = text.replace(re, ' ');
  });

  // 清理移除人名後剩下的多餘分隔符或空白行
  text = text
    .split(/\r?\n/)
    .map(function (line) { return line.replace(/^[\s,，/、\-]+|[\s,，/、\-]+$/g, '').trim(); })
    .filter(Boolean)
    .join('\n');

  return text;
}

/**
 * 4. 一鍵清理並重建「今日起未來 3 個月」Assignments（保留過去歷史紀錄與正確欄位對齊）
 *    - 解決因只框選 A:K 排序導致 L:O 錯位，以及大量無 EventID 重複列的問題
 *    - 同步將 Assignments 重整為 SCHEMA['Assignments'] 標準 14 欄，並重設完整範圍篩選器
 */
function rebuildFutureAssignmentsFromCalendar_() {
  requireScriptOwner_('rebuildFutureAssignmentsFromCalendar');
  var lock = typeof acquireCalendarSyncLock_ === 'function'
    ? acquireCalendarSyncLock_(30000)
    : { acquired: true, releaseLock: function () {} };
  if (!lock.acquired) throw new Error('日曆同步正在執行中，請稍後再試。');

  try {
    ensureSheetDateFormatNormalized_();
    var today = getToday_();
    var window = getCalendarSyncWindow_(null, null);
    var calendars = getTargetCalendars_(null);
    var calendarJobIds = ensureCalendarPayrollJobs_(calendars);
    var employees = readAll_('Employees');
    var aliases = readCalendarEmployeeAliases_();

    // 安全檢查：若今日或未來已有打卡紀錄綁定指派編號，避免遺失關聯
    var activePunchAssignIds = Object.create(null);
    readAll_('Attendance').forEach(function (punch) {
      var punchDate = fmtDate_(punch['日期']);
      var assignId = String(punch['指派編號'] || '').trim();
      if (punchDate >= today && assignId) activePunchAssignIds[assignId] = true;
    });

    var existingAssignments = readAll_('Assignments');
    var preservedRows = [];
    var usedIds = [];
    var seenIds = Object.create(null);
    var clearedMisalignedIds = 0;

    existingAssignments.forEach(function (row) {
      var rowDate = fmtDate_(row['日期']);
      var assignId = String(row['指派編號'] || '').trim();
      var isPreserved = rowDate && rowDate < today;
      if (!isPreserved && assignId && activePunchAssignIds[assignId]) {
        isPreserved = true;
      }
      if (!isPreserved) return;

      var eventIdL = String(row['日曆EventID'] || '').trim();
      var eventIdI = String(row['日曆事件ID'] || '').trim();
      var chosenEventId = eventIdL || eventIdI;

      // 若日曆EventID 時間戳屬於今日或未來（由只排 A:K 造成錯位），予以清除
      if (eventIdL) {
        var parsedL = parseCalendarEventIdentity_(eventIdL);
        if (parsedL.startTime && isFinite(Number(parsedL.startTime))) {
          var tsDate = fmtDate_(new Date(Number(parsedL.startTime)));
          if (tsDate >= today) {
            chosenEventId = '';
            clearedMisalignedIds++;
            if (eventIdI) {
              var parsedI = parseCalendarEventIdentity_(eventIdI);
              var tsDateI = parsedI.startTime && isFinite(Number(parsedI.startTime))
                ? fmtDate_(new Date(Number(parsedI.startTime)))
                : '';
              if (!tsDateI || tsDateI < today) chosenEventId = eventIdI;
            }
          }
        }
      }

      if (assignId && !seenIds[assignId]) {
        seenIds[assignId] = true;
        usedIds.push(assignId);
      } else {
        assignId = genId_('A', usedIds);
        usedIds.push(assignId);
        seenIds[assignId] = true;
      }

      preservedRows.push({
        '指派編號': assignId,
        '員工編號': String(row['員工編號'] || ''),
        '員工姓名': String(row['員工姓名'] || ''),
        '日期': rowDate,
        '工作名稱': String(row['工作名稱'] || ''),
        '開始時間': formatAssignmentTime_(row['開始時間']),
        '結束時間': formatAssignmentTime_(row['結束時間']),
        '地點': String(row['地點'] || ''),
        '日曆EventID': chosenEventId,
        '狀態': String(row['狀態'] || 'active'),
        '備註': String(row['備註'] || ''),
        '工作編號': String(row['工作編號'] || ''),
        '自訂計薪方式': String(row['自訂計薪方式'] || ''),
        '自訂人工': row['自訂人工'] === undefined || row['自訂人工'] === null ? '' : row['自訂人工']
      });
    });

    var nextAssignNum = 1;
    usedIds.forEach(function (id) {
      var n = parseInt(String(id || '').replace(/[^0-9]/g, ''), 10);
      if (!isNaN(n) && n >= nextAssignNum) nextAssignNum = n + 1;
    });
    var nextAssignId_ = function () {
      var numStr = String(nextAssignNum++);
      while (numStr.length < 4) numStr = '0' + numStr;
      return 'A' + numStr;
    };

    // 從 3 個日曆重新建立今日起未來 3 個月的乾淨排班
    var tz = Session.getScriptTimeZone();
    var futureRows = [];
    var seenKeys = Object.create(null);
    var unmatchedCount = 0;

    calendars.forEach(function (calendar) {
      var calendarId = calendar.getId();
      var calendarJobId = calendarJobIds[calendarId] || '';
      calendar.getEvents(window.start, window.end).forEach(function (event) {
        var eventId = String(event.getId() || '');
        if (!eventId) return;
        var startTime = event.getStartTime();
        var eventKey = getCalendarEventKey_(calendarId, eventId, startTime);
        if (seenKeys[eventKey]) return;
        seenKeys[eventKey] = true;

        var title = String(event.getTitle() || '').trim();
        var description = String(event.getDescription() || '');
        var matchedEmployee = findCalendarEmployee_(title + ' ' + description, employees, aliases);
        if (!matchedEmployee) unmatchedCount++;

        var assignId = nextAssignId_();
        usedIds.push(assignId);
        seenIds[assignId] = true;

        futureRows.push({
          '指派編號': assignId,
          '員工編號': matchedEmployee ? String(matchedEmployee['員工編號'] || '') : '',
          '員工姓名': matchedEmployee ? String(matchedEmployee['姓名'] || '') : '',
          '日期': fmtDate_(startTime),
          '工作名稱': title,
          '開始時間': Utilities.formatDate(startTime, tz, 'HH:mm'),
          '結束時間': Utilities.formatDate(event.getEndTime(), tz, 'HH:mm'),
          '地點': event.getLocation() || '',
          '日曆EventID': eventKey,
          '狀態': 'active',
          '備註': description,
          '工作編號': calendarJobId,
          '自訂計薪方式': '',
          '自訂人工': ''
        });
      });
    });

    futureRows.sort(function (a, b) {
      return a['日期'].localeCompare(b['日期']) || a['開始時間'].localeCompare(b['開始時間']);
    });

    var headers = SCHEMA['Assignments'];
    var allObjects = preservedRows.concat(futureRows);
    var values = [headers].concat(allObjects.map(function (obj) {
      return headers.map(function (h) {
        return obj[h] !== undefined && obj[h] !== null ? obj[h] : '';
      });
    }));

    var sheet = getSheet_('Assignments');
    var existingFilter = typeof sheet.getFilter === 'function' ? sheet.getFilter() : null;
    if (existingFilter) existingFilter.remove();

    var prevLastRow = sheet.getLastRow();
    var prevLastCol = sheet.getLastColumn();
    if (prevLastRow > 0 && prevLastCol > 0) {
      sheet.getRange(1, 1, prevLastRow, prevLastCol).clearContent();
    }
    if (prevLastCol > headers.length) {
      sheet.deleteColumns(headers.length + 1, prevLastCol - headers.length);
    }

    sheet.getRange(1, 1, values.length, headers.length).setValues(values);
    styleSchemaHeader_(sheet, headers.length);
    formatSheetDateColumns_(sheet, headers);

    if (prevLastRow > values.length && typeof sheet.deleteRows === 'function') {
      sheet.deleteRows(values.length + 1, prevLastRow - values.length);
    }
    if (typeof sheet.getRange(1, 1, values.length, headers.length).createFilter === 'function') {
      sheet.getRange(1, 1, values.length, headers.length).createFilter();
    }

    var msg = 'Assignments 重建完成！保留歷史紀錄：' + preservedRows.length +
      ' 筆（已清理錯位 EventID：' + clearedMisalignedIds + ' 筆）；重建未來 3 個月排班：' +
      futureRows.length + ' 筆（原 ' + existingAssignments.length + ' 筆），其中 ' +
      unmatchedCount + ' 筆未能唯一配對員工；並已重設全表 A:N 篩選器。';
    Logger.log(msg);
    return {
      ok: true,
      preserved: preservedRows.length,
      clearedMisalignedIds: clearedMisalignedIds,
      rebuiltFuture: futureRows.length,
      previousTotal: existingAssignments.length,
      unmatched: unmatchedCount,
      msg: msg
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 5. 直接以「日曆整理暫存」的 H 新標題 / I 新說明 與「Google 日曆現有實際事件」比對並寫回
 *    （適用於曾在工作表用「尋找與取代」而同時改動了 F 原標題與 H 新標題的情況；支援 4.5 分鐘分批斷點續跑）
 */
function applyCalendarCleanupFromSheet_() {
  requireScriptOwner_('applyCalendarCleanupFromSheet');
  var lock = typeof acquireCalendarSyncLock_ === 'function'
    ? acquireCalendarSyncLock_(30000)
    : { acquired: true, releaseLock: function () {} };
  if (!lock.acquired) throw new Error('日曆同步正在執行中，請稍後再試。');

  var startedAt = Date.now();
  var maxRunMs = 270000;

  try {
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(CLEANUP_SHEET_NAME);
    if (!sheet) throw new Error('找不到「' + CLEANUP_SHEET_NAME + '」工作表。');

    var data = sheet.getDataRange().getValues();
    if (data.length < 2) return { ok: true, updated: 0, deleted: 0, splitCreated: 0, skipped: 0, remaining: 0, msg: '沒有資料列。' };

    var employees = readAll_('Employees').filter(function (emp) {
      return String(emp['狀態'] || '').toLowerCase() !== 'inactive';
    });
    var aliases = readCalendarEmployeeAliases_();

    var pendingRows = [];
    var calWindows = Object.create(null);

    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      var applyStatus = String(row[CLEANUP_COL_.APPLY_STATUS] || '').trim();
      if (applyStatus.indexOf('已') === 0 || applyStatus === '無變更') continue;

      var newTitle = String(row[CLEANUP_COL_.NEW_TITLE] || '').trim();
      var newDesc = String(row[CLEANUP_COL_.NEW_DESC] || '').trim();
      var splitCoach = String(row[CLEANUP_COL_.SPLIT_COACH] || '').trim();
      var action = String(row[CLEANUP_COL_.ACTION] || '').trim();
      var calId = String(row[CLEANUP_COL_.CALENDAR_ID] || '').trim();
      var eventId = String(row[CLEANUP_COL_.EVENT_ID] || '').trim();
      var startTs = Number(row[CLEANUP_COL_.START_TS]);

      if (!calId || !eventId || !isFinite(startTs)) {
        row[CLEANUP_COL_.APPLY_STATUS] = '⚠️ 缺少日曆或事件識別資料';
        continue;
      }

      pendingRows.push({
        rowIndex: i,
        newTitle: newTitle,
        newDesc: newDesc,
        splitCoach: splitCoach,
        action: action,
        calId: calId,
        eventId: eventId,
        startTs: startTs
      });

      if (!calWindows[calId]) {
        calWindows[calId] = { minTs: startTs, maxTs: startTs };
      } else {
        if (startTs < calWindows[calId].minTs) calWindows[calId].minTs = startTs;
        if (startTs > calWindows[calId].maxTs) calWindows[calId].maxTs = startTs;
      }
    }

    var eventsByCalendarAndKey = Object.create(null);
    Object.keys(calWindows).forEach(function (calId) {
      var cal = CalendarApp.getCalendarById(calId);
      if (!cal) return;
      var win = calWindows[calId];
      var index = Object.create(null);
      cal.getEvents(new Date(win.minTs - 60000), new Date(win.maxTs + 60000)).forEach(function (evt) {
        var key = String(evt.getId() || '') + '::' + String(evt.getStartTime().getTime());
        if (!index[key]) index[key] = [];
        index[key].push(evt);
      });
      eventsByCalendarAndKey[calId] = { calendar: cal, index: index };
    });

    var updated = 0;
    var deleted = 0;
    var splitCreated = 0;
    var unchanged = 0;
    var skipped = 0;
    var stoppedEarly = false;
    var processedCount = 0;

    try {
      for (var p = 0; p < pendingRows.length; p++) {
        if (Date.now() - startedAt > maxRunMs) {
          stoppedEarly = true;
          break;
        }
        processedCount++;
        var item = pendingRows[p];
        var row = data[item.rowIndex];
        var calEntry = eventsByCalendarAndKey[item.calId];
        if (!calEntry) {
          row[CLEANUP_COL_.APPLY_STATUS] = '⚠️ 找不到日曆';
          skipped++;
          continue;
        }

        var key = item.eventId + '::' + String(item.startTs);
        var matches = calEntry.index[key] || [];
        if (matches.length !== 1) {
          row[CLEANUP_COL_.APPLY_STATUS] = matches.length === 0
            ? '⚠️ 找不到行程（可能已被修改或刪除）'
            : '⚠️ 同一時間有多筆相同 EventID，已略過';
          skipped++;
          continue;
        }

        var evt = matches[0];
        if (item.action === '刪除') {
          evt.deleteEvent();
          row[CLEANUP_COL_.APPLY_STATUS] = '已刪除';
          deleted++;
          continue;
        }

        var liveTitle = String(evt.getTitle() || '').trim();
        var liveDesc = String(evt.getDescription() || '').trim();
        var splitCoaches = item.splitCoach ? parseSplitCoachList_(item.splitCoach) : [];
        var effectiveDesc = item.newDesc;
        if (splitCoaches.length && effectiveDesc) {
          effectiveDesc = buildSplitEventDescription_(effectiveDesc, '', splitCoaches, employees, aliases);
        }

        var titleChanged = item.newTitle && item.newTitle !== liveTitle;
        var descChanged = effectiveDesc !== liveDesc;
        if (titleChanged) evt.setTitle(item.newTitle);
        if (descChanged) evt.setDescription(effectiveDesc);
        if (titleChanged || descChanged) updated++;

        if (splitCoaches.length) {
          var effectiveTitle = item.newTitle || liveTitle;
          var primaryNames = detectAllMatchedEmployees_(effectiveTitle + ' ' + effectiveDesc, employees, aliases);
          var allInvolvedNames = mergeUniqueNames_(primaryNames, splitCoaches);
          var targetPrimary = primaryNames.length === 1 ? primaryNames[0] : '';

          if (targetPrimary) {
            var cleanedPrimaryTitle = buildSplitEventTitle_(
              effectiveTitle, targetPrimary, allInvolvedNames, employees, aliases
            );
            if (cleanedPrimaryTitle !== effectiveTitle) {
              evt.setTitle(cleanedPrimaryTitle);
              if (!titleChanged) {
                titleChanged = true;
                updated++;
              }
            }
          }

          splitCoaches.forEach(function (coachName) {
            var splitTitle = buildSplitEventTitle_(
              effectiveTitle, coachName, allInvolvedNames, employees, aliases
            );
            var splitDesc = buildSplitEventDescription_(
              item.newDesc, coachName, allInvolvedNames, employees, aliases
            );
            calEntry.calendar.createEvent(
              splitTitle,
              evt.getStartTime(),
              evt.getEndTime(),
              { location: evt.getLocation(), description: splitDesc }
            );
            splitCreated++;
          });
          row[CLEANUP_COL_.APPLY_STATUS] = (titleChanged || descChanged) ? '已更新並拆分' : '已拆分';
        } else if (titleChanged || descChanged) {
          row[CLEANUP_COL_.APPLY_STATUS] = '已更新';
        } else {
          row[CLEANUP_COL_.APPLY_STATUS] = '無變更';
          unchanged++;
        }
      }
    } finally {
      var statusColumn = data.slice(1).map(function (row) {
        return [row[CLEANUP_COL_.APPLY_STATUS] || ''];
      });
      if (statusColumn.length) {
        sheet.getRange(2, CLEANUP_COL_.APPLY_STATUS + 1, statusColumn.length, 1).setValues(statusColumn);
      }
    }

    var remaining = pendingRows.length - processedCount;
    var msg = (stoppedEarly ? '已達安全執行時間，暫停於本批：' : '比對日曆並寫回完成！') +
      '已更新：' + updated + ' 筆；已拆分新增：' + splitCreated + ' 筆；已刪除：' + deleted +
      ' 筆；與日曆一致無變更：' + unchanged + ' 筆' +
      (skipped ? '；略過：' + skipped + ' 筆' : '') +
      (remaining > 0 ? '；尚餘 ' + remaining + ' 筆，請再按一次執行 applyCalendarCleanupFromSheet() 繼續。' : '。完成後請執行 autoSyncCalendarTrigger 同步到 Assignments。');
    Logger.log(msg);
    return {
      ok: true,
      updated: updated,
      deleted: deleted,
      splitCreated: splitCreated,
      unchanged: unchanged,
      skipped: skipped,
      remaining: remaining,
      msg: msg
    };
  } finally {
    lock.releaseLock();
  }
}

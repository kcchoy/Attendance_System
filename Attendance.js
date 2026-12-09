/**
 * Attendance.gs — 打卡邏輯
 */

function clockIn(token, jobName, latValue, lngValue, address, assignmentId) {
  var emp = requireAuth_(token);
  var lat = Number(latValue);
  var lng = Number(lngValue);
  if ((latValue !== '' && latValue !== null && latValue !== undefined &&
      (!isFinite(lat) || lat < -90 || lat > 90)) ||
      (lngValue !== '' && lngValue !== null && lngValue !== undefined &&
      (!isFinite(lng) || lng < -180 || lng > 180))) {
    throw new Error('GPS 座標格式無效，請開啟定位並重新載入頁面後重試。');
  }
  var longitude = lngValue !== '' && lngValue !== null && lngValue !== undefined ? lng : '';
  var latitude = latValue !== '' && latValue !== null && latValue !== undefined ? lat : '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('打卡正在處理中，請稍後再試。');

  try {
    var punches = readAll_('Attendance');
    var lastPunch = getLastEmployeePunch_(emp['員工編號'], punches);
    if (lastPunch && lastPunch['打卡類型'] === '入') {
      throw new Error('你已經打咗上班卡，請先打下班卡。');
    }

    var isPartTime = String(emp['類型'] || '').toLowerCase() === 'parttime';
    var requestedJobName = String(jobName || '').trim();
    var selectedAssignment = null;
    var punchNote = '';
    var today = getToday_();
    if (isPartTime) {
      if (assignmentId) {
        var matches = readAll_('Assignments').filter(function (assignment) {
          return String(assignment['指派編號']) === String(assignmentId) &&
            String(assignment['員工編號']) === String(emp['員工編號']) &&
            fmtDate_(assignment['日期']) === today &&
            String(assignment['狀態'] || 'active') === 'active';
        });
        if (matches.length !== 1 || !String(matches[0]['工作名稱'] || '').trim()) {
          throw new Error('所選工作已不存在或不屬於你今日的有效排班，請重新載入後再試。');
        }
        selectedAssignment = matches[0];
        requestedJobName = String(selectedAssignment['工作名稱'] || '').trim();
      } else if (requestedJobName) {
        punchNote = '臨時頂更';
      } else {
        var completedToday = getCompletedAssignmentIdsForDate_(emp['員工編號'], today, punches);
        var pendingToday = readAll_('Assignments').filter(function (assignment) {
          var aid = String(assignment['指派編號'] || '').trim();
          return aid &&
            !completedToday[aid] &&
            String(assignment['員工編號']) === String(emp['員工編號']) &&
            fmtDate_(assignment['日期']) === today &&
            String(assignment['狀態'] || 'active') === 'active' &&
            String(assignment['工作名稱'] || '').trim() !== '';
        });
        if (pendingToday.length === 1) {
          requestedJobName = String(pendingToday[0]['工作名稱'] || '').trim();
          punchNote = '每日排班自動分段';
        } else if (pendingToday.length > 1) {
          requestedJobName = '每日排班打卡（預計 ' + pendingToday.length + ' 堂）';
          punchNote = '每日排班自動分段';
        }
      }
    }

    var job = null;
    if (requestedJobName && punchNote !== '每日排班自動分段') {
      var jobs = readAll_('Jobs').filter(function (j) { return j['狀態'] === 'active'; });
      job = jobs.filter(function (j) {
        return String(j['名稱'] || j['工作名稱'] || '') === requestedJobName;
      })[0] || null;
    }

    var defaultJobId = String(emp['預設工作編號'] || '').trim();
    var assignmentJobId = String(selectedAssignment && selectedAssignment['工作編號'] || '').trim();
    var attendanceJobId = assignmentJobId || String(job && job['工作編號'] || '') ||
      (punchNote === '每日排班自動分段' ? '' : defaultJobId);
    if (!assignmentJobId && !job && defaultJobId && !requestedJobName && punchNote !== '每日排班自動分段') {
      job = findRow_('Jobs', '工作編號', defaultJobId);
      if (!job || String(job['狀態'] || 'active') !== 'active') {
        throw new Error('你的預設工作編號無效或已停用，請聯絡管理員更新員工資料。');
      }
      requestedJobName = String(job['名稱'] || job['工作名稱'] || '').trim();
      if (!requestedJobName) {
        throw new Error('你的預設工作項目沒有名稱，請聯絡管理員檢查 Jobs 工作表。');
      }
    }

    var now = new Date();
    var time = getNowStr_();
    var rec = {
      '記錄編號': genId_('P', punches.map(function (r) { return r['記錄編號']; })),
      '時間': time,
      '日期': fmtDate_(now),
      '員工編號': emp['員工編號'],
      '員工姓名': emp['姓名'],
      '打卡類型': '入',
      '工作編號': attendanceJobId,
      '工作名稱': isPartTime
        ? (requestedJobName || '（未指定排班）')
        : (job ? String(job['名稱'] || job['工作名稱'] || '') : '（全職 / 無指定）'),
      '經度': longitude || '',
      '緯度': latitude || '',
      '地址': address || '',
      '時長(小時)': '',
      '人工(元)': '',
      '備註': punchNote,
      '指派編號': selectedAssignment ? String(selectedAssignment['指派編號'] || '') : ''
    };
    appendRow_('Attendance', rec);

    var gpsMsg = (latitude && longitude) ? '（已記錄 GPS 定位）' : '（無 GPS 定位）';
    return { ok: true, msg: '上班打卡成功 ' + gpsMsg, time: time, note: punchNote };
  } finally {
    lock.releaseLock();
  }
}

function parseShiftDateTimeMs_(dateStr, timeValue) {
  var hhmm = formatAssignmentTime_(timeValue);
  var m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!dateStr || !m) return NaN;
  var d = new Date(dateStr + 'T' + m[1] + ':' + m[2] + ':00');
  return isNaN(d.getTime()) ? NaN : d.getTime();
}

function getCompletedAssignmentIdsForDate_(empId, dateStr, punches) {
  var done = Object.create(null);
  (punches || []).forEach(function (p) {
    if (String(p['員工編號'] || '') !== String(empId || '')) return;
    if (fmtDate_(p['日期']) !== dateStr) return;
    var aid = String(p['指派編號'] || '').trim();
    if (!aid) return;
    if (p['打卡類型'] === '出') {
      done[aid] = true;
      return;
    }
    var rawH = p['時長(小時)'];
    if (p['打卡類型'] === '入' && rawH !== '' && rawH !== null && rawH !== undefined) {
      done[aid] = true;
    }
  });
  return done;
}

function buildScheduledShiftCandidates_(emp, shiftDate, inTimeMs, outTimeMs, punches, context) {
  var empId = String(emp['員工編號'] || '').trim();
  var completedIds = getCompletedAssignmentIdsForDate_(empId, shiftDate, punches);
  var payrollContext = context || getPayrollContext_();
  var rows = readAll_('Assignments').filter(function (a) {
    var aid = String(a['指派編號'] || '').trim();
    return aid &&
      !completedIds[aid] &&
      String(a['員工編號'] || '').trim() === empId &&
      fmtDate_(a['日期']) === shiftDate &&
      String(a['狀態'] || 'active') === 'active' &&
      String(a['工作名稱'] || '').trim() !== '';
  });

  rows.sort(function (a, b) {
    return formatAssignmentTime_(a['開始時間']).localeCompare(formatAssignmentTime_(b['開始時間']));
  });

  return rows.map(function (a) {
    var aid = String(a['指派編號'] || '').trim();
    var startStr = formatAssignmentTime_(a['開始時間']);
    var endStr = formatAssignmentTime_(a['結束時間']);
    var startMs = parseShiftDateTimeMs_(shiftDate, startStr);
    var endMs = parseShiftDateTimeMs_(shiftDate, endStr);
    if (isFinite(startMs) && isFinite(endMs) && endMs < startMs) endMs += 86400000;

    var schedDurationMs = (isFinite(startMs) && isFinite(endMs)) ? Math.max(0, endMs - startMs) : 0;
    var scheduledHours = Math.round((schedDurationMs / 3600000) * 100) / 100;
    var overlapMs = (isFinite(startMs) && isFinite(endMs))
      ? Math.max(0, Math.min(outTimeMs, endMs) - Math.max(inTimeMs, startMs))
      : 0;
    var overlapRatio = schedDurationMs > 0 ? (overlapMs / schedDurationMs) : 0;

    var jobId = String(a['工作編號'] || emp['預設工作編號'] || '').trim();
    var isPrivate = isPrivateCommissionAssignment_(a, jobId);
    var estimatedPay = isPrivate
      ? 0
      : calculatePay_(resolvePayRule_(empId, jobId, a, payrollContext), scheduledHours);

    return {
      assignment: a,
      assignId: aid,
      jobName: String(a['工作名稱'] || '').trim(),
      jobId: jobId,
      start: startStr,
      end: endStr,
      location: String(a['地點'] || ''),
      scheduledHours: scheduledHours,
      estimatedPay: estimatedPay,
      isPrivate: isPrivate,
      overlapRatio: Math.round(overlapRatio * 100) / 100,
      checked: overlapRatio >= 0.5,
      lateMinutes: isFinite(startMs) && inTimeMs > startMs ? Math.floor((inTimeMs - startMs) / 60000) : 0,
      earlyLeaveMinutes: isFinite(endMs) && outTimeMs < endMs ? Math.floor((endMs - outTimeMs) / 60000) : 0
    };
  });
}

function previewClockOut(token) {
  var emp = requireAuth_(token);
  var punches = readAll_('Attendance');
  var lastPunch = getLastEmployeePunch_(emp['員工編號'], punches);
  if (!lastPunch || lastPunch['打卡類型'] !== '入') {
    throw new Error('目前沒有未完成的上班打卡。');
  }
  var now = new Date();
  var inTime = getPunchDateTime_(lastPunch);
  var shiftDate = fmtDate_(inTime) || getToday_();
  var actualHours = Math.max(0, Math.round(((now.getTime() - inTime.getTime()) / 3600000) * 100) / 100);
  var tz = Session.getScriptTimeZone();
  var inTimeStr = Utilities.formatDate(inTime, tz, 'yyyy-MM-dd HH:mm');
  var nowTimeStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm');

  if (String(lastPunch['指派編號'] || '').trim() || String(lastPunch['備註'] || '') === '臨時頂更') {
    return {
      ok: true,
      mode: 'single',
      inTime: inTimeStr,
      nowTime: nowTimeStr,
      actualHours: actualHours,
      singleJobName: String(lastPunch['工作名稱'] || ''),
      shifts: []
    };
  }

  var candidates = buildScheduledShiftCandidates_(
    emp, shiftDate, inTime.getTime(), now.getTime(), punches, getPayrollContext_()
  );
  return {
    ok: true,
    mode: candidates.length ? 'scheduled' : 'adhoc',
    inTime: inTimeStr,
    nowTime: nowTimeStr,
    actualHours: actualHours,
    singleJobName: String(lastPunch['工作名稱'] || ''),
    shifts: candidates.map(function (c) {
      return {
        assignId: c.assignId,
        jobName: c.jobName,
        start: c.start,
        end: c.end,
        location: c.location,
        scheduledHours: c.scheduledHours,
        estimatedPay: c.estimatedPay,
        isPrivate: c.isPrivate,
        overlapRatio: c.overlapRatio,
        checked: c.checked,
        lateMinutes: c.lateMinutes,
        earlyLeaveMinutes: c.earlyLeaveMinutes
      };
    })
  };
}

function clockOut(token, latValue, lngValue, address, selectedAssignmentIds) {
  var emp = requireAuth_(token);
  if (latValue === '' || latValue === null || latValue === undefined ||
      lngValue === '' || lngValue === null || lngValue === undefined) {
    throw new Error('伺服器未收到 GPS 座標，請重新載入打卡頁面後重試。');
  }
  var lat = Number(latValue);
  var lng = Number(lngValue);
  if (!isFinite(lat) || !isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error('GPS 座標格式無效，請開啟定位並重新載入頁面後重試。');
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('打卡正在處理中，請稍後再試。');

  try {
    var punches = readAll_('Attendance');
    var lastPunch = getLastEmployeePunch_(emp['員工編號'], punches);
    if (!lastPunch || lastPunch['打卡類型'] !== '入') {
      throw new Error('目前沒有未完成的上班打卡，不能重複打下班卡。');
    }

    var now = new Date();
    var time = getNowStr_();
    var inTime = getPunchDateTime_(lastPunch);
    var hours = Math.max(0, Math.round(((now.getTime() - inTime.getTime()) / 3600000) * 100) / 100);
    var punchIds = punches.map(function (r) { return r['記錄編號']; });
    var explicitAssignId = String(lastPunch['指派編號'] || '').trim();
    var isAdhoc = String(lastPunch['備註'] || '') === '臨時頂更';

    if (!explicitAssignId && !isAdhoc) {
      var shiftDate = fmtDate_(inTime) || getToday_();
      var candidates = buildScheduledShiftCandidates_(
        emp, shiftDate, inTime.getTime(), now.getTime(), punches, getPayrollContext_()
      );
      var chosen;
      if (Array.isArray(selectedAssignmentIds)) {
        var selectedMap = Object.create(null);
        selectedAssignmentIds.forEach(function (id) { selectedMap[String(id || '').trim()] = true; });
        chosen = candidates.filter(function (c) { return !!selectedMap[c.assignId]; });
      } else {
        chosen = candidates.filter(function (c) { return c.checked; });
      }

      if (chosen.length > 0) {
        var totalHours = 0;
        var totalPay = 0;
        var privateCount = 0;
        chosen.forEach(function (shift, index) {
          var notes = ['排班 ' + shift.start + '-' + shift.end];
          if (shift.isPrivate) {
            notes.push('私人班(套票出佣)');
            privateCount++;
          }
          if (index === 0 && shift.lateMinutes >= 5) notes.push('遲到約' + shift.lateMinutes + '分鐘');
          if (index === chosen.length - 1 && shift.earlyLeaveMinutes >= 5) notes.push('早退約' + shift.earlyLeaveMinutes + '分鐘');

          var newId = genId_('P', punchIds);
          punchIds.push(newId);
          appendRow_('Attendance', {
            '記錄編號': newId,
            '時間': time,
            '日期': fmtDate_(now),
            '員工編號': emp['員工編號'],
            '員工姓名': emp['姓名'],
            '打卡類型': '出',
            '工作編號': shift.jobId,
            '工作名稱': shift.jobName,
            '經度': lng, '緯度': lat, '地址': address || '',
            '時長(小時)': shift.scheduledHours,
            '人工(元)': shift.estimatedPay,
            '備註': notes.join(' · '),
            '指派編號': shift.assignId
          });
          totalHours += shift.scheduledHours;
          totalPay += shift.estimatedPay;
        });

        totalHours = Math.round(totalHours * 100) / 100;
        totalPay = Math.round(totalPay * 100) / 100;
        return {
          ok: true,
          msg: '下班打卡成功！已自動結算 ' + chosen.length + ' 堂（合共 ' + totalHours + ' 小時，常規人工 $' + totalPay +
            (privateCount ? '；另含 ' + privateCount + ' 堂私人班套票出佣' : '') + '）',
          hours: totalHours,
          pay: totalPay,
          shiftCount: chosen.length,
          privateCount: privateCount,
          time: time,
          hasGps: true
        };
      }
    }

    var context = getPayrollContext_();
    var assignment = explicitAssignId
      ? selectMatchingAssignment_(context.assignmentById[explicitAssignId] || [], emp['員工編號'])
      : null;
    var pay = isPrivateCommissionAssignment_(assignment, lastPunch['工作編號'])
      ? 0
      : calculatePay_(resolvePayRule_(
        emp['員工編號'],
        lastPunch['工作編號'],
        explicitAssignId,
        context
      ), hours);

    appendRow_('Attendance', {
      '記錄編號': genId_('P', punchIds),
      '時間': time,
      '日期': fmtDate_(now),
      '員工編號': emp['員工編號'],
      '員工姓名': emp['姓名'],
      '打卡類型': '出',
      '工作編號': lastPunch['工作編號'] || '',
      '工作名稱': lastPunch['工作名稱'] || '（無配對）',
      '經度': lng, '緯度': lat, '地址': address || '',
      '時長(小時)': hours, '人工(元)': pay, '備註': isAdhoc ? '臨時頂更' : '',
      '指派編號': explicitAssignId
    });

    return { ok: true, msg: '下班打卡成功！工作時數：' + hours + ' 小時', hours: hours, pay: pay, time: time, hasGps: true };
  } finally {
    lock.releaseLock();
  }
}

function getPunchStatus(token) {
  var emp = requireAuth_(token);
  var lastPunch = getLastEmployeePunch_(emp['員工編號'], readAll_('Attendance'));
  var lastTime = '';
  if (lastPunch) {
    var dateTime = getPunchDateTime_(lastPunch);
    if (dateTime.getTime()) {
      lastTime = Utilities.formatDate(dateTime, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
    }
  }
  return {
    ok: true,
    clockedIn: !!lastPunch && lastPunch['打卡類型'] === '入',
    lastTime: lastTime
  };
}

function getLastEmployeePunch_(empId, punches) {
  var employeePunches = punches.filter(function (punch) {
    return String(punch['員工編號']) === String(empId);
  });
  employeePunches.sort(function (a, b) {
    var timeDiff = getPunchDateTime_(a).getTime() - getPunchDateTime_(b).getTime();
    return timeDiff || Number(a.__row || 0) - Number(b.__row || 0);
  });
  return employeePunches.length ? employeePunches[employeePunches.length - 1] : null;
}

function getPunchDateTime_(punch) {
  var value = punch['時間'];
  var date = value instanceof Date ? new Date(value.getTime()) : new Date(String(value || ''));
  if (!isNaN(date.getTime())) return date;

  var punchDate = fmtDate_(punch['日期']);
  var match = String(value || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (punchDate && match) {
    return new Date(punchDate + 'T' + ('0' + match[1]).slice(-2) + ':' + match[2] + ':' + (match[3] || '00'));
  }
  return new Date(0);
}

function getMyPunches(token, month) {
  var emp = requireAuth_(token);
  month = month || getMonth_(getToday_());
  var rows = readAll_('Attendance')
    .filter(function (p) {
      return String(p['員工編號']) === String(emp['員工編號']) && getMonth_(p['日期']) === month;
    })
    .sort(function (a, b) { return getPunchDateTime_(b).getTime() - getPunchDateTime_(a).getTime(); });

  return rows.map(function (p) {
    return {
      date: fmtDate_(p['日期']),
      time: p['時間'], type: p['打卡類型'], job: p['工作名稱'],
      hours: p['時長(小時)'], pay: p['人工(元)'],
      hasGps: !!(p['經度'] && p['緯度']),
      mapsUrl: (p['經度'] && p['緯度']) ? ('https://www.google.com/maps?q=' + p['緯度'] + ',' + p['經度']) : ''
    };
  });
}

function getThreeMonthEmployeeHistory_(emp) {
  var today = getToday_();
  var todayDate = new Date(today + 'T00:00:00');
  var pastStartDate = new Date(todayDate.getTime());
  pastStartDate.setMonth(pastStartDate.getMonth() - 3);
  var pastStart = fmtDate_(pastStartDate);
  var yesterdayDate = new Date(todayDate.getTime());
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  var yesterday = fmtDate_(yesterdayDate);
  var tomorrowDate = new Date(todayDate.getTime());
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  var tomorrow = fmtDate_(tomorrowDate);
  var futureEndDate = new Date(todayDate.getTime());
  futureEndDate.setMonth(futureEndDate.getMonth() + 3);
  var futureEnd = fmtDate_(futureEndDate);

  var payrollContext = getPayrollContext_();
  var allAssignments = readAll_('Assignments')
    .filter(function (a) {
      var date = fmtDate_(a['日期']);
      return String(a['員工編號']) === String(emp['員工編號']) &&
        String(a['狀態'] || 'active') === 'active';
    })
    .map(function (a) {
      var jobId = String(a['工作編號'] || emp['預設工作編號'] || '');
      var pay = getAssignmentPayByJobId_(
        jobId,
        a['開始時間'],
        a['結束時間'],
        emp['員工編號'],
        a,
        payrollContext
      );
      if (isPrivateCommissionAssignment_(a, jobId)) {
        pay = { payMode: '', payRate: 0, estimatedPay: 0, paySource: 'private_commission' };
      }
      var parsedCustomPay = parseJobPay_(a['自訂人工']);
      return {
        date: fmtDate_(a['日期']),
        job: String(a['工作名稱'] || ''),
        jobId: jobId,
        assignmentId: String(a['指派編號'] || ''),
        start: formatAssignmentTime_(a['開始時間']),
        end: formatAssignmentTime_(a['結束時間']),
        payMode: pay.payMode,
        payRate: pay.payRate,
        estimatedPay: pay.estimatedPay,
        paySource: pay.paySource,
        customPayMode: String(a['自訂計薪方式'] || ''),
        customPay: isFinite(parsedCustomPay) ? parsedCustomPay : '',
        location: String(a['地點'] || ''),
        note: String(a['備註'] || '')
      };
    });

  var pastAssignments = allAssignments
    .filter(function (a) { return a.date >= pastStart && a.date <= yesterday; })
    .sort(function (a, b) {
      var dateOrder = b.date.localeCompare(a.date);
      return dateOrder || formatAssignmentTime_(b.start).localeCompare(formatAssignmentTime_(a.start));
    });

  var todayAssignments = allAssignments
    .filter(function (a) { return a.date === today; })
    .sort(function (a, b) { return formatAssignmentTime_(a.start).localeCompare(formatAssignmentTime_(b.start)); });

  var futureAssignments = allAssignments
    .filter(function (a) { return a.date >= tomorrow && a.date <= futureEnd; })
    .sort(function (a, b) {
      var dateOrder = a.date.localeCompare(b.date);
      return dateOrder || formatAssignmentTime_(a.start).localeCompare(formatAssignmentTime_(b.start));
    });

  var assignments = pastAssignments.concat(todayAssignments).concat(futureAssignments);

  var punches = readAll_('Attendance')
    .filter(function (p) {
      var date = fmtDate_(p['日期']);
      return String(p['員工編號']) === String(emp['員工編號']) &&
        date >= pastStart && date <= today;
    })
    .sort(function (a, b) { return getPunchDateTime_(b).getTime() - getPunchDateTime_(a).getTime(); })
    .map(function (p) {
      var dateTime = getPunchDateTime_(p);
      var displayTime = dateTime.getTime()
        ? Utilities.formatDate(dateTime, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm')
        : fmtDate_(p['日期']) + ' ' + String(p['時間'] || '');
      return {
        date: fmtDate_(p['日期']),
        time: displayTime,
        type: String(p['打卡類型'] || ''),
        job: String(p['工作名稱'] || ''),
        hours: p['時長(小時)'],
        pay: p['人工(元)'],
        mapsUrl: (p['經度'] && p['緯度']) ? ('https://www.google.com/maps?q=' + p['緯度'] + ',' + p['經度']) : ''
      };
    });

  return {
    ok: true,
    pastStart: pastStart,
    yesterday: yesterday,
    today: today,
    tomorrow: tomorrow,
    futureEnd: futureEnd,
    start: pastStart,
    end: futureEnd,
    assignments: assignments,
    pastAssignments: pastAssignments,
    todayAssignments: todayAssignments,
    futureAssignments: futureAssignments,
    punches: punches
  };
}

function getEmployeeHistory(token) {
  var emp = requireAuth_(token);
  return getThreeMonthEmployeeHistory_(emp);
}

function getTodayWork(token) {
  var emp = requireAuth_(token);
  var today = getToday_();
  var punches = readAll_('Attendance');
  var completedIds = getCompletedAssignmentIdsForDate_(emp['員工編號'], today, punches);
  var context = getPayrollContext_();
  return readAll_('Assignments')
    .filter(function (a) {
      return String(a['員工編號']) === String(emp['員工編號']) &&
        fmtDate_(a['日期']) === today &&
        String(a['狀態'] || 'active') === 'active' &&
        String(a['指派編號'] || '').trim() !== '' &&
        String(a['工作名稱'] || '').trim() !== '';
    })
    .sort(function (a, b) {
      return formatAssignmentTime_(a['開始時間']).localeCompare(formatAssignmentTime_(b['開始時間']));
    })
    .map(function (a) {
      var assignId = String(a['指派編號'] || '').trim();
      var jobId = String(a['工作編號'] || emp['預設工作編號'] || '');
      var isPrivate = isPrivateCommissionAssignment_(a, jobId);
      var pay = getAssignmentPayByJobId_(
        jobId,
        a['開始時間'],
        a['結束時間'],
        emp['員工編號'],
        a,
        context
      );
      if (isPrivate) {
        pay = { payMode: '', payRate: 0, estimatedPay: 0, paySource: 'private_commission' };
      }
      return {
        assignmentId: assignId,
        date: fmtDate_(a['日期']),
        job: String(a['工作名稱'] || ''),
        jobId: jobId,
        start: formatAssignmentTime_(a['開始時間']),
        end: formatAssignmentTime_(a['結束時間']),
        payMode: pay.payMode,
        payRate: pay.payRate,
        estimatedPay: pay.estimatedPay,
        paySource: pay.paySource,
        isPrivate: isPrivate,
        completed: !!completedIds[assignId],
        location: String(a['地點'] || ''),
        note: String(a['備註'] || '')
      };
    });
}

function getMySalary(token, month) {
  var emp = requireAuth_(token);
  month = month || getMonth_(getToday_());
  var allPunches = readAll_('Attendance');
  var metricsByRow = buildOutPunchMetricsMap_(allPunches);
  var totalHours = 0, regularPay = 0, jobCount = 0;

  allPunches.forEach(function (p) {
    if (String(p['員工編號']) === String(emp['員工編號']) &&
        getMonth_(p['日期']) === month &&
        p['打卡類型'] === '出') {
      var m = metricsByRow[p.__row] || {
        hours: Number(p['時長(小時)']) || 0,
        pay: Number(p['人工(元)']) || 0
      };
      totalHours += m.hours;
      regularPay += m.pay;
      if (m.hours > 0) jobCount++;
    }
  });

  var settled = readAll_('Settlements').filter(function (s) {
    return s['員工編號'] === emp['員工編號'] && String(s['月份']) === month;
  });

  return {
    ok: true, month: month, type: emp['類型'],
    totalHours: Math.round(totalHours * 100) / 100,
    regularPay: Math.round(regularPay * 100) / 100,
    privateCommission: settled.length ? Number(settled[0]['私人班佣金(元)'] || 0) : 0,
    totalPay: Math.round((regularPay +
      (settled.length ? Number(settled[0]['私人班佣金(元)'] || 0) : 0)) * 100) / 100,
    jobCount: jobCount,
    settled: settled.length > 0,
    settledAmount: settled.length ? Number(settled[0]['總薪金(元)'] || settled[0]['總薪金'] || 0) : 0,
    settledStatus: settled.length ? settled[0]['狀態'] : ''
  };
}

function listActiveJobs(token) {
  requireAuth_(token);
  return readAll_('Jobs')
    .filter(function (j) { return j['狀態'] === 'active'; })
    .map(function (j) {
      var rawPay = (j['人工'] !== undefined && j['人工'] !== '') ? j['人工'] : j['單價/人工'];
      var parsedPay = parseJobPay_(rawPay);
      return {
        jobId: String(j['工作編號'] || ''),
        name: String(j['名稱'] || j['工作名稱'] || ''),
        mode: normalizePayMode_(j['計薪方式'] || 'per_hour'),
        pay: isFinite(parsedPay) ? parsedPay : 0
      };
    });
}

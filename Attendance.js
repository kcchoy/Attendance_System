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
    var requestedJobName = String(jobName || '');
    var selectedAssignment = null;
    if (isPartTime) {
      requestedJobName = '';
      if (assignmentId) {
        var matches = readAll_('Assignments').filter(function (assignment) {
          return String(assignment['指派編號']) === String(assignmentId) &&
            String(assignment['員工編號']) === String(emp['員工編號']) &&
            fmtDate_(assignment['日期']) === getToday_() &&
            String(assignment['狀態'] || 'active') === 'active';
        });
        if (matches.length !== 1 || !String(matches[0]['工作名稱'] || '').trim()) {
          throw new Error('所選工作已不存在或不屬於你今日的有效排班，請重新載入後再試。');
        }
        selectedAssignment = matches[0];
        requestedJobName = String(selectedAssignment['工作名稱'] || '').trim();
      }
    }

    var job = null;
    if (requestedJobName) {
      var jobs = readAll_('Jobs').filter(function (j) { return j['狀態'] === 'active'; });
      job = jobs.filter(function (j) {
        return String(j['名稱'] || j['工作名稱'] || '') === requestedJobName;
      })[0] || null;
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
      '工作編號': job ? job['工作編號'] : '',
      '工作名稱': isPartTime
        ? requestedJobName
        : (job ? String(job['名稱'] || job['工作名稱'] || '') : '（全職 / 無指定）'),
      '經度': longitude || '',
      '緯度': latitude || '',
      '地址': address || '',
      '時長(小時)': '',
      '人工(元)': '',
      '備註': ''
    };
    appendRow_('Attendance', rec);

    var gpsMsg = (latitude && longitude) ? '（已記錄 GPS 定位）' : '（無 GPS 定位）';
    return { ok: true, msg: '上班打卡成功 ' + gpsMsg, time: time };
  } finally {
    lock.releaseLock();
  }
}

function clockOut(token, latValue, lngValue, address) {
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
    appendRow_('Attendance', {
      '記錄編號': genId_('P', punches.map(function (r) { return r['記錄編號']; })),
      '時間': time,
      '日期': fmtDate_(now),
      '員工編號': emp['員工編號'],
      '員工姓名': emp['姓名'],
      '打卡類型': '出',
      '工作編號': lastPunch['工作編號'] || '',
      '工作名稱': lastPunch['工作名稱'] || '（無配對）',
      '經度': lng, '緯度': lat, '地址': address || '',
      '時長(小時)': '', '人工(元)': '', '備註': ''
    });

    var inTime = getPunchDateTime_(lastPunch);
    var hours = Math.max(0, (now.getTime() - inTime.getTime()) / 3600000);
    hours = Math.round(hours * 100) / 100;
    var pay = 0;
    var job = lastPunch['工作編號'] ? findRow_('Jobs', '工作編號', lastPunch['工作編號']) : null;
    if (job && job['狀態'] === 'active') {
      pay = (job['計薪方式'] === 'per_hour') ? (Number(job['人工']) || 0) * hours : (Number(job['人工']) || 0);
      pay = Math.round(pay * 100) / 100;
    }

    updateRow_('Attendance', lastPunch.__row, { '時長(小時)': hours, '人工(元)': pay });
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

  var allAssignments = readAll_('Assignments')
    .filter(function (a) {
      var date = fmtDate_(a['日期']);
      return String(a['員工編號']) === String(emp['員工編號']) &&
        String(a['狀態'] || 'active') === 'active';
    })
    .map(function (a) {
      return {
        date: fmtDate_(a['日期']),
        job: String(a['工作名稱'] || ''),
        start: formatAssignmentTime_(a['開始時間']),
        end: formatAssignmentTime_(a['結束時間']),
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
      return {
        assignmentId: String(a['指派編號'] || ''),
        date: fmtDate_(a['日期']),
        job: String(a['工作名稱'] || ''),
        start: formatAssignmentTime_(a['開始時間']),
        end: formatAssignmentTime_(a['結束時間']),
        location: String(a['地點'] || ''),
        note: String(a['備註'] || '')
      };
    });
}

function getMySalary(token, month) {
  var emp = requireAuth_(token);
  month = month || getMonth_(getToday_());
  var rows = getMyPunches(token, month);
  var totalHours = 0, totalPay = 0, jobCount = 0;

  rows.forEach(function (p) {
    if (p.type === '出') {
      totalHours += Number(p.hours) || 0;
      totalPay += Number(p.pay) || 0;
      if (Number(p.hours) > 0) jobCount++;
    }
  });

  var settled = readAll_('Settlements').filter(function (s) {
    return s['員工編號'] === emp['員工編號'] && String(s['月份']) === month;
  });

  return {
    ok: true, month: month, type: emp['類型'],
    totalHours: Math.round(totalHours * 100) / 100,
    totalPay: Math.round(totalPay * 100) / 100,
    jobCount: jobCount,
    settled: settled.length > 0,
    settledAmount: settled.length ? Number(settled[0]['總薪金(元)']) : 0,
    settledStatus: settled.length ? settled[0]['狀態'] : ''
  };
}

function listActiveJobs(token) {
  requireAuth_(token);
  return readAll_('Jobs')
    .filter(function (j) { return j['狀態'] === 'active'; })
    .map(function (j) {
      return { jobId: j['工作編號'], name: j['名稱'], mode: j['計薪方式'], pay: Number(j['人工']) || 0 };
    });
}

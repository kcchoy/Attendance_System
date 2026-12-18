/**
 * Payroll.gs — 薪金與項目計算（listAdminJobs / listJobs / settleMonth 為 canonical 實作，供 API 與後台共用）
 */

function parseJobPay_(rawPay) {
  if (rawPay === null || rawPay === undefined || rawPay instanceof Date) return NaN;
  if (typeof rawPay === 'number') return isFinite(rawPay) ? rawPay : NaN;
  var normalized = String(rawPay).trim().replace(/^(?:hk)?\s*\$\s*/i, '').replace(/,/g, '').trim();
  if (!normalized) return NaN;
  var numeric = Number(normalized);
  return isFinite(numeric) ? numeric : NaN;
}

function getPayrollContext_() {
  var employees = readAll_('Employees');
  var jobs = readAll_('Jobs');
  var rates = readAll_('EmployeeRates');
  var assignments = readAll_('Assignments');
  return {
    employees: employees,
    jobs: jobs,
    rates: rates,
    assignments: assignments,
    employeeById: indexRowsByKey_(employees, '員工編號'),
    jobById: indexRowsByKey_(jobs, '工作編號'),
    assignmentById: indexRowsByKey_(assignments, '指派編號')
  };
}

function indexRowsByKey_(rows, key) {
  var index = Object.create(null);
  (rows || []).forEach(function (row) {
    var value = String(row[key] || '').trim();
    if (value) {
      if (!index[value]) index[value] = [];
      index[value].push(row);
    }
  });
  return index;
}

function validPayMode_(mode) {
  var normalized = normalizePayMode_(mode);
  return normalized === 'per_hour' || normalized === 'per_job';
}

function normalizePayMode_(mode) {
  var normalized = String(mode || '').trim();
  return normalized === 'per_time' ? 'per_job' : normalized;
}

function selectMatchingAssignment_(assignmentRows, employeeKey) {
  if (!assignmentRows || !assignmentRows.length) return null;
  if (assignmentRows.length === 1) return assignmentRows[0];

  var byEmployee = assignmentRows.filter(function (row) {
    return String(row['員工編號'] || '').trim() === employeeKey;
  });
  if (byEmployee.length === 1) return byEmployee[0];

  var candidates = byEmployee.length ? byEmployee : assignmentRows;
  var activeCandidates = candidates.filter(function (row) {
    return String(row['狀態'] || 'active') === 'active';
  });
  if (activeCandidates.length === 1) return activeCandidates[0];
  var pool = activeCandidates.length ? activeCandidates : candidates;

  var signature = function (row) {
    return [
      String(row['工作編號'] || '').trim(),
      normalizePayMode_(row['自訂計薪方式']),
      String(row['自訂人工'] === undefined || row['自訂人工'] === null ? '' : row['自訂人工']).trim()
    ].join('|');
  };
  var firstSig = signature(pool[0]);
  var allConsistent = pool.every(function (row) { return signature(row) === firstSig; });
  if (allConsistent) return pool[0];

  throw new Error('排班編號重複且計薪設定不一致，請先在試算表修復指派編號。');
}

function resolvePayRule_(employeeId, jobId, assignmentOrId, payrollContext) {
  var context = payrollContext || getPayrollContext_();
  var employeeKey = String(employeeId || '').trim();
  var assignment = null;
  if (assignmentOrId && typeof assignmentOrId === 'object') {
    assignment = assignmentOrId;
  } else {
    var assignmentKey = String(assignmentOrId || '').trim();
    var assignmentRows = assignmentKey ? (context.assignmentById[assignmentKey] || []) : [];
    assignment = selectMatchingAssignment_(assignmentRows, employeeKey);
  }
  var employeeRows = employeeKey ? (context.employeeById[employeeKey] || []) : [];
  if (employeeRows.length > 1) throw new Error('員工編號重複，無法安全計算人工。');
  var employee = employeeRows.length ? employeeRows[0] : null;

  var selectedJobId = String(jobId || (assignment && assignment['工作編號']) ||
    (employee && employee['預設工作編號']) || '').trim();
  var customAmount = assignment && assignment['自訂人工'];
  if (customAmount !== '' && customAmount !== null && customAmount !== undefined) {
    var assignmentRate = parseJobPay_(customAmount);
    var assignmentMode = normalizePayMode_(assignment['自訂計薪方式']);
    if (!isFinite(assignmentRate) || assignmentRate < 0 || !validPayMode_(assignmentMode)) {
      throw new Error('排班自訂人工或計薪方式無效，請管理員修正。');
    }
    return {
      jobId: selectedJobId,
      mode: assignmentMode,
      rate: assignmentRate,
      source: 'assignment',
      assignment: assignment
    };
  }

  var employeeRates = (context.rates || []).filter(function (rate) {
    return String(rate['員工編號'] || '').trim() === employeeKey &&
      String(rate['工作編號'] || '').trim() === selectedJobId;
  });
  if (employeeRates.length > 1) throw new Error('同一員工與工作編號有多筆專屬人工設定，請先清理重複資料。');
  if (employeeRates.length === 1) {
    var customRate = parseJobPay_(employeeRates[0]['自訂人工']);
    var customMode = normalizePayMode_(employeeRates[0]['計薪方式']);
    if (!isFinite(customRate) || customRate < 0 || !validPayMode_(customMode)) {
      throw new Error('員工專屬人工設定無效，請管理員修正。');
    }
    return { jobId: selectedJobId, mode: customMode, rate: customRate, source: 'employee_rate' };
  }

  var jobRows = selectedJobId ? (context.jobById[selectedJobId] || []) : [];
  if (jobRows.length > 1) throw new Error('工作編號重複，無法安全計算人工。');
  var job = jobRows.length ? jobRows[0] : null;
  var jobMode = normalizePayMode_(job && job['計薪方式']);
  if (job && String(job['狀態'] || 'active') === 'active' && jobMode !== 'follow_emp') {
    var jobRate = parseJobPay_(job['人工'] !== undefined && job['人工'] !== '' ? job['人工'] : job['單價/人工']);
    if (validPayMode_(jobMode) && isFinite(jobRate) && jobRate >= 0) {
      return { jobId: selectedJobId, mode: jobMode, rate: jobRate, source: 'job' };
    }
  }

  var employeeMode = normalizePayMode_(employee && employee['基本計薪方式']);
  var employeeRate = parseJobPay_(employee && employee['基本人工']);
  if (employee && validPayMode_(employeeMode) && isFinite(employeeRate) && employeeRate >= 0) {
    return { jobId: selectedJobId, mode: employeeMode, rate: employeeRate, source: 'employee' };
  }

  var legacyJobId = String(employee && employee['預設工作編號'] || '').trim();
  var legacyJobRows = legacyJobId ? (context.jobById[legacyJobId] || []) : [];
  if (legacyJobRows.length > 1) throw new Error('員工預設工作編號重複，無法安全計算人工。');
  var legacyJob = legacyJobRows.length ? legacyJobRows[0] : null;
  if (legacyJob && String(legacyJob['狀態'] || 'active') === 'active') {
    var legacyMode = normalizePayMode_(legacyJob['計薪方式']);
    var legacyRate = parseJobPay_(legacyJob['人工'] !== undefined && legacyJob['人工'] !== ''
      ? legacyJob['人工'] : legacyJob['單價/人工']);
    if (validPayMode_(legacyMode) && isFinite(legacyRate) && legacyRate >= 0) {
      return { jobId: selectedJobId || legacyJobId, mode: legacyMode, rate: legacyRate, source: 'legacy_default_job' };
    }
  }
  return { jobId: selectedJobId, mode: '', rate: null, source: 'unconfigured' };
}

function calculatePay_(rule, hours) {
  if (!rule || !validPayMode_(rule.mode) || !isFinite(Number(rule.rate))) return 0;
  var amount = rule.mode === 'per_hour' ? Number(rule.rate) * Number(hours || 0) : Number(rule.rate);
  return Math.round(amount * 100) / 100;
}

function getAssignmentPayByJobId_(jobId, start, end, employeeId, assignmentOrId, payrollContext) {
  var rule = resolvePayRule_(employeeId, jobId, assignmentOrId, payrollContext);
  if (!validPayMode_(rule.mode) || !isFinite(Number(rule.rate))) {
    return { payMode: '', payRate: null, estimatedPay: null, paySource: rule.source };
  }

  var estimatedPay = null;
  if (rule.mode === 'per_job') {
    estimatedPay = Number(rule.rate);
  } else {
    var startTime = formatAssignmentTime_(start);
    var endTime = formatAssignmentTime_(end);
    var startMatch = startTime.match(/^(\d{2}):(\d{2})$/);
    var endMatch = endTime.match(/^(\d{2}):(\d{2})$/);
    if (startMatch && endMatch) {
      var startMinutes = Number(startMatch[1]) * 60 + Number(startMatch[2]);
      var endMinutes = Number(endMatch[1]) * 60 + Number(endMatch[2]);
      if (startMinutes < 1440 && endMinutes < 1440) {
        var durationMinutes = endMinutes - startMinutes;
        if (durationMinutes < 0) durationMinutes += 1440;
        estimatedPay = Math.round(Number(rule.rate) * durationMinutes / 60 * 100) / 100;
      }
    }
  }
  return {
    payMode: rule.mode,
    payRate: Number(rule.rate),
    estimatedPay: estimatedPay,
    paySource: rule.source
  };
}

function isPrivateCommissionAssignment_(assignment, jobId) {
  var privateTarget = (typeof TARGET_CALENDARS !== 'undefined' ? TARGET_CALENDARS : []).filter(function (target) {
    return target.privateCommission === true;
  })[0];
  if (!privateTarget) return false;

  var eventId = String(assignment && (assignment['日曆EventID'] || assignment['日曆事件ID']) || '');
  if (eventId) {
    var identity = parseCalendarEventIdentity_(eventId);
    if (identity.calendarId === privateTarget.id) return true;
  }

  var configuredJobId = String(PropertiesService.getScriptProperties()
    .getProperty('CALENDAR_JOB_ID_' + privateTarget.id) || privateTarget.jobId || '').trim();
  return !!configuredJobId && String(jobId || '').trim() === configuredJobId;
}

function listAdminJobs(token) {
  requireAdmin_(token);
  return readAll_('Jobs').map(function (j) {
    var hasPay = j['人工'] !== undefined && j['人工'] !== null && j['人工'] !== '';
    var hasAltPay = j['單價/人工'] !== undefined && j['單價/人工'] !== null && j['單價/人工'] !== '';
    var rawPay = hasPay ? j['人工'] : (hasAltPay ? j['單價/人工'] : 0);
    var numericPay = parseJobPay_(rawPay);
    return {
      jobId: String(j['工作編號'] || ''),
      name: String(j['名稱'] || j['工作名稱'] || ''),
      mode: normalizePayMode_(j['計薪方式'] || 'per_hour'),
      pay: isFinite(numericPay) ? numericPay : String(rawPay),
      status: String(j['狀態'] || 'active'),
      note: String(j['備註'] || '')
    };
  });
}

function listJobs(token) {
  return listAdminJobs(token);
}

function saveJob(token, data) {
  var actor = requireAdmin_(token);
  data = data || {};
  var name = String(data.name || '').trim();
  if (!name) throw new Error('請填寫工作名稱。');
  var payInput = String(data.pay === null || data.pay === undefined ? '' : data.pay).trim();
  var pay = payInput === '' ? 0 : parseJobPay_(payInput);
  var mode = normalizePayMode_(data.mode || 'per_hour');
  if (mode !== 'per_hour' && mode !== 'per_job' && mode !== 'follow_emp') {
    throw new Error('計薪方式無效。');
  }
  if (!isFinite(pay) || pay < 0 || (mode !== 'follow_emp' && payInput === '')) {
    throw new Error('請輸入有效的非負金額。');
  }

  var existing = data.jobId ? findRow_('Jobs', '工作編號', data.jobId) : null;
  var patch = {
    '名稱': name,
    '計薪方式': mode,
    '人工': pay,
    '狀態': existing ? (existing['狀態'] || 'active') : 'active'
  };

  if (existing) {
    updateRow_('Jobs', existing.__row, patch);
    if (typeof writeAuditLog_ === 'function') {
      writeAuditLog_('JOB_UPDATED', String(existing['工作編號']), name + '（' + mode + ' $' + pay + '）', actor);
    }
    return { ok: true, msg: '工作項目已更新' };
  }
  var newJobId = genId_('J', readAll_('Jobs').map(function (j) { return j['工作編號']; }));
  appendRow_('Jobs', Object.assign({ '工作編號': newJobId }, patch));
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_('JOB_CREATED', newJobId, name + '（' + mode + ' $' + pay + '）', actor);
  }
  return { ok: true, msg: '工作項目已新增' };
}

var PRIVATE_PACKAGE_SPREADSHEET_ID_ = '19upD7R0oLKhIMltJApbJL15XVguTRRlMiNz0x5XK_IM';
var PRIVATE_PACKAGE_HEADER_ROW_ = 2;
var PRIVATE_PACKAGE_FIRST_DATA_ROW_ = 3;
var PRIVATE_PACKAGE_SETTLED_HEADER_ = '出糧狀態';
var PRIVATE_PACKAGE_MONTH_HEADER_ = '結算月份';
var PRIVATE_PACKAGE_RECORD_IDS_PREFIX_ = '私人班RECORD_ID:';
var PRIVATE_PACKAGE_MIN_PURCHASE_DATE_ = '2026-12-01';

function listEmployeeRates(token) {
  requireAdmin_(token);
  return readAll_('EmployeeRates').map(function (rate) {
    return {
      rateId: String(rate['設定編號'] || ''),
      empId: String(rate['員工編號'] || ''),
      empName: String(rate['員工姓名'] || ''),
      jobId: String(rate['工作編號'] || ''),
      jobName: String(rate['工作名稱'] || ''),
      mode: normalizePayMode_(rate['計薪方式']),
      pay: Number(parseJobPay_(rate['自訂人工'])) || 0,
      note: String(rate['備註'] || '')
    };
  });
}

function saveEmployeeRate(token, data) {
  var actor = requireAdmin_(token);
  data = data || {};
  var empId = String(data.empId || '').trim();
  var jobId = String(data.jobId || '').trim();
  var mode = normalizePayMode_(data.mode);
  var pay = parseJobPay_(data.pay);
  if (!empId || !jobId) throw new Error('請選擇員工及工作項目。');
  if (!validPayMode_(mode)) throw new Error('員工專屬計薪方式只支援按小時或按次。');
  if (!isFinite(pay) || pay < 0) throw new Error('請輸入有效的非負人工。');

  var employee = findRow_('Employees', '員工編號', empId);
  var job = findRow_('Jobs', '工作編號', jobId);
  if (!employee) throw new Error('找不到所選員工。');
  if (!job) throw new Error('找不到所選工作項目。');

  var rates = readAll_('EmployeeRates');
  var existing = data.rateId ? findRow_('EmployeeRates', '設定編號', data.rateId) : null;
  var duplicate = rates.some(function (rate) {
    return String(rate['員工編號']) === empId &&
      String(rate['工作編號']) === jobId &&
      String(rate['設定編號']) !== String(data.rateId || '');
  });
  if (duplicate) throw new Error('此員工與工作項目已設定專屬人工，請編輯現有設定。');

  var row = {
    '設定編號': existing ? existing['設定編號'] :
      genId_('R', rates.map(function (rate) { return rate['設定編號']; })),
    '員工編號': empId,
    '員工姓名': employee['姓名'],
    '工作編號': jobId,
    '工作名稱': job['名稱'] || job['工作名稱'] || '',
    '計薪方式': mode,
    '自訂人工': pay,
    '備註': String(data.note || '')
  };
  if (existing) updateRow_('EmployeeRates', existing.__row, row);
  else appendRow_('EmployeeRates', row);
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_(existing ? 'RATE_UPDATED' : 'RATE_CREATED', empId + '/' + jobId, mode + ' $' + pay, actor);
  }
  return { ok: true, msg: existing ? '員工專屬人工已更新。' : '員工專屬人工已新增。' };
}

function deleteEmployeeRate(token, rateId) {
  var actor = requireAdmin_(token);
  var rate = findRow_('EmployeeRates', '設定編號', rateId);
  if (!rate) throw new Error('找不到員工專屬人工設定。');
  deleteRow_('EmployeeRates', rate.__row);
  if (typeof writeAuditLog_ === 'function') {
    writeAuditLog_('RATE_DELETED', String(rateId), '刪除 ' + (rate['員工編號'] || '') + '/' + (rate['工作編號'] || ''), actor);
  }
  return { ok: true, msg: '員工專屬人工設定已刪除。' };
}

/**
 * 一鍵補齊 EmployeeRates 手動填寫列嘅 設定編號 / 員工姓名 / 工作名稱（Apps Script 編輯器執行）
 */
function syncEmployeeRatesMetadata_() {
  requireScriptOwner_('syncEmployeeRatesMetadata');
  var employeesById = indexRowsByKey_(readAll_('Employees'), '員工編號');
  var jobsById = indexRowsByKey_(readAll_('Jobs'), '工作編號');
  var rates = readAll_('EmployeeRates');
  var allIds = rates.map(function (rate) { return String(rate['設定編號'] || '').trim(); });
  var seenIds = Object.create(null);
  var updated = 0;
  var skipped = [];

  rates.forEach(function (rate) {
    var empId = String(rate['員工編號'] || '').trim();
    var jobId = String(rate['工作編號'] || '').trim();
    var empMatches = empId ? (employeesById[empId] || []) : [];
    var jobMatches = jobId ? (jobsById[jobId] || []) : [];
    if (empMatches.length !== 1 || jobMatches.length !== 1) {
      skipped.push('第 ' + rate.__row + ' 列（員工編號「' + empId + '」或工作編號「' + jobId + '」無效/重複）');
      return;
    }

    var currentId = String(rate['設定編號'] || '').trim();
    var nextId = currentId;
    if (!nextId || seenIds[nextId]) {
      nextId = genId_('R', allIds);
      allIds.push(nextId);
    }
    seenIds[nextId] = true;

    var employee = empMatches[0];
    var job = jobMatches[0];
    var nextEmpName = String(employee['姓名'] || '');
    var nextJobName = String(job['名稱'] || job['工作名稱'] || '');
    var rawMode = String(rate['計薪方式'] || '').trim();
    var nextMode = rawMode ? normalizePayMode_(rawMode) : '';

    if (currentId !== nextId ||
        String(rate['員工姓名'] || '') !== nextEmpName ||
        String(rate['工作名稱'] || '') !== nextJobName ||
        rawMode !== nextMode) {
      updateRow_('EmployeeRates', rate.__row, {
        '設定編號': nextId,
        '員工姓名': nextEmpName,
        '工作名稱': nextJobName,
        '計薪方式': nextMode
      });
      updated++;
    }
  });

  return {
    ok: true,
    updated: updated,
    skipped: skipped.length,
    skippedDetails: skipped,
    msg: 'EmployeeRates 資料補齊完成：更新 ' + updated + ' 筆' +
      (skipped.length ? '，另有 ' + skipped.length + ' 筆因編號無效未更新。' : '。')
  };
}

/**
 * 一鍵由 Employees（預設工作編號 + 基本人工 / 工種標準人工）批量匯入尚未存在嘅 EmployeeRates 設定
 */
function seedEmployeeRatesFromEmployees_() {
  requireScriptOwner_('seedEmployeeRatesFromEmployees');
  var employees = readAll_('Employees');
  var jobsById = indexRowsByKey_(readAll_('Jobs'), '工作編號');
  var rates = readAll_('EmployeeRates');
  var rateIds = rates.map(function (rate) { return String(rate['設定編號'] || '').trim(); });
  var existingPairs = Object.create(null);

  rates.forEach(function (rate) {
    var pairKey = String(rate['員工編號'] || '').trim() + '|' + String(rate['工作編號'] || '').trim();
    existingPairs[pairKey] = true;
  });

  var added = 0;
  var alreadyExists = 0;
  var skipped = [];

  employees.forEach(function (employee) {
    if (String(employee['狀態'] || 'active') !== 'active') return;
    var empId = String(employee['員工編號'] || '').trim();
    var defaultJobId = String(employee['預設工作編號'] || '').trim();
    if (!empId || !defaultJobId) return;

    var pairKey = empId + '|' + defaultJobId;
    if (existingPairs[pairKey]) {
      alreadyExists++;
      return;
    }

    var jobMatches = jobsById[defaultJobId] || [];
    if (jobMatches.length !== 1) {
      skipped.push(empId + '（預設工作編號「' + defaultJobId + '」不存在或重複）');
      return;
    }
    var job = jobMatches[0];

    var empMode = normalizePayMode_(employee['基本計薪方式']);
    var empRate = parseJobPay_(employee['基本人工']);
    var jobMode = normalizePayMode_(job['計薪方式']);
    var jobRate = parseJobPay_(job['人工'] !== undefined && job['人工'] !== '' ? job['人工'] : job['單價/人工']);

    var mode = '';
    var rateValue = NaN;
    if (validPayMode_(empMode) && isFinite(empRate) && empRate >= 0) {
      mode = empMode;
      rateValue = empRate;
    } else if (jobMode !== 'follow_emp' && validPayMode_(jobMode) && isFinite(jobRate) && jobRate >= 0) {
      mode = jobMode;
      rateValue = jobRate;
    } else {
      skipped.push(empId + '（未設定有效基本人工，且工作「' + defaultJobId + '」無固定金額）');
      return;
    }

    var rateId = genId_('R', rateIds);
    rateIds.push(rateId);
    appendRow_('EmployeeRates', {
      '設定編號': rateId,
      '員工編號': empId,
      '員工姓名': String(employee['姓名'] || ''),
      '工作編號': defaultJobId,
      '工作名稱': String(job['名稱'] || job['工作名稱'] || ''),
      '計薪方式': mode,
      '自訂人工': rateValue,
      '備註': '由 Employees 自動匯入'
    });
    existingPairs[pairKey] = true;
    added++;
  });

  return {
    ok: true,
    added: added,
    alreadyExists: alreadyExists,
    skipped: skipped.length,
    skippedDetails: skipped,
    msg: '已由 Employees 匯入 ' + added + ' 筆至 EmployeeRates（已存在略過 ' + alreadyExists + ' 筆' +
      (skipped.length ? '，另有 ' + skipped.length + ' 筆未匯入' : '') + '）。'
  };
}

function ensurePrivatePackageColumns_(sheet) {
  var lastColumn = sheet.getLastColumn();
  if (!lastColumn) throw new Error('私人班套票工作表沒有表頭。');
  var headers = sheet.getRange(PRIVATE_PACKAGE_HEADER_ROW_, 1, 1, lastColumn).getDisplayValues()[0];
  var statusIndex = headers.indexOf(PRIVATE_PACKAGE_SETTLED_HEADER_);
  var monthIndex = headers.indexOf(PRIVATE_PACKAGE_MONTH_HEADER_);
  var addHeaders = [];
  if (statusIndex < 0) addHeaders.push(PRIVATE_PACKAGE_SETTLED_HEADER_);
  if (monthIndex < 0) addHeaders.push(PRIVATE_PACKAGE_MONTH_HEADER_);
  if (addHeaders.length) {
    var firstNewColumn = lastColumn + 1;
    if (firstNewColumn + addHeaders.length - 1 > sheet.getMaxColumns()) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(),
        firstNewColumn + addHeaders.length - 1 - sheet.getMaxColumns());
    }
    sheet.getRange(PRIVATE_PACKAGE_HEADER_ROW_, firstNewColumn, 1, addHeaders.length)
      .setValues([addHeaders]);
    lastColumn += addHeaders.length;
    headers = sheet.getRange(PRIVATE_PACKAGE_HEADER_ROW_, 1, 1, lastColumn).getDisplayValues()[0];
  }
  return {
    headers: headers,
    statusColumn: headers.indexOf(PRIVATE_PACKAGE_SETTLED_HEADER_) + 1,
    monthColumn: headers.indexOf(PRIVATE_PACKAGE_MONTH_HEADER_) + 1
  };
}

function getPrivatePackageColumns_(headers) {
  var required = ['實收', '己收', '負責教練', '佣'];
  var columns = {};
  required.forEach(function (header) {
    var index = headers.indexOf(header);
    if (index < 0) throw new Error('私人班套票表缺少欄位「' + header + '」。');
    columns[header] = index;
  });
  columns.RECORD_ID = headers.indexOf('RECORD_ID');
  columns['購買日期'] = headers.indexOf('購買日期');
  return columns;
}

function normalizePackageDate_(value) {
  if (!value) return '';
  if (value instanceof Date && !isNaN(value.getTime())) return fmtDate_(value);
  var str = String(value).trim();
  var slashMatch = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (slashMatch) {
    return slashMatch[1] + '-' + ('0' + slashMatch[2]).slice(-2) + '-' + ('0' + slashMatch[3]).slice(-2);
  }
  return fmtDate_(str);
}

function getPrivatePackageMinPurchaseDate_() {
  try {
    if (typeof PropertiesService !== 'undefined') {
      var prop = PropertiesService.getScriptProperties().getProperty('PRIVATE_PACKAGE_MIN_PURCHASE_DATE');
      if (prop && /^\d{4}-\d{2}-\d{2}$/.test(String(prop).trim())) return String(prop).trim();
    }
  } catch (e) {}
  return PRIVATE_PACKAGE_MIN_PURCHASE_DATE_;
}

function readPrivatePackageSettlements_(employees, existingSettlementByEmployeeMonth, month) {
  var spreadsheet = SpreadsheetApp.openById(PRIVATE_PACKAGE_SPREADSHEET_ID_);
  var sheet = spreadsheet.getSheetById(0);
  if (!sheet) throw new Error('找不到私人班套票試算表 gid=0 的工作表。');
  var ensured = ensurePrivatePackageColumns_(sheet);
  var columns = getPrivatePackageColumns_(ensured.headers);
  var lastRow = sheet.getLastRow();
  var lastColumn = sheet.getLastColumn();
  if (lastRow < PRIVATE_PACKAGE_FIRST_DATA_ROW_) {
    return { commissionsByEmployee: Object.create(null), idsByEmployee: Object.create(null), pendingMarks: [], skipped: 0 };
  }

  var values = sheet.getRange(
    PRIVATE_PACKAGE_FIRST_DATA_ROW_,
    1,
    lastRow - PRIVATE_PACKAGE_FIRST_DATA_ROW_ + 1,
    lastColumn
  ).getValues();
  var employeesByName = Object.create(null);
  employees.forEach(function (employee) {
    var name = String(employee['姓名'] || '').trim();
    if (!name) return;
    if (!employeesByName[name]) employeesByName[name] = [];
    employeesByName[name].push(employee);
  });

  var minPurchaseDate = getPrivatePackageMinPurchaseDate_();
  var commissionsByEmployee = Object.create(null);
  var idsByEmployee = Object.create(null);
  var pendingMarks = [];
  var skipped = 0;
  var errors = [];
  var recordIdCounts = Object.create(null);
  if (columns.RECORD_ID >= 0) {
    values.forEach(function (row) {
      var explicitId = String(row[columns.RECORD_ID] || '').trim();
      if (explicitId) recordIdCounts[explicitId] = (recordIdCounts[explicitId] || 0) + 1;
    });
  }
  values.forEach(function (row, rowIndex) {
    var sheetRowNumber = PRIVATE_PACKAGE_FIRST_DATA_ROW_ + rowIndex;
    if (String(row[ensured.statusColumn - 1] || '').trim() === '已結算') return;

    if (minPurchaseDate && columns['購買日期'] >= 0) {
      var purchaseDate = normalizePackageDate_(row[columns['購買日期']]);
      if (!purchaseDate || purchaseDate < minPurchaseDate) return;
    }

    var received = parseJobPay_(row[columns['實收']]);
    var collected = parseJobPay_(row[columns['己收']]);
    if (!isFinite(received) || received <= 0 || !isFinite(collected) || collected !== received) return;

    var coachName = String(row[columns['負責教練']] || '').trim();
    if (!coachName || coachName === '團體班') return;

    var commission = parseJobPay_(row[columns['佣']]);
    if (!isFinite(commission) || commission < 0) {
      skipped++;
      errors.push((columns.RECORD_ID >= 0 && String(row[columns.RECORD_ID] || '').trim() || ('ROW_' + sheetRowNumber)) + '（佣金不是有效非負數字）');
      return;
    }
    if (commission === 0) return;

    var explicitId = columns.RECORD_ID >= 0 ? String(row[columns.RECORD_ID] || '').trim() : '';
    if (explicitId && recordIdCounts[explicitId] > 1) {
      skipped++;
      errors.push(explicitId + '（RECORD_ID 重複，未計入佣金）');
      return;
    }
    var recordId = explicitId || ('ROW_' + sheetRowNumber);

    var matches = employeesByName[coachName] || [];
    if (matches.length !== 1) {
      skipped++;
      errors.push(recordId + '（負責教練「' + coachName + '」' +
        (matches.length ? '姓名重複' : '未配對') + '）');
      return;
    }
    var employeeId = String(matches[0]['員工編號'] || '');

    var existing = existingSettlementByEmployeeMonth[employeeId + '|' + month];
    var settledIds = getSettlementPackageRecordIds_(existing && existing['備註']);
    if (settledIds.indexOf(recordId) < 0) {
      commissionsByEmployee[employeeId] = (commissionsByEmployee[employeeId] || 0) + commission;
      if (!idsByEmployee[employeeId]) idsByEmployee[employeeId] = [];
      idsByEmployee[employeeId].push(recordId);
    }
    pendingMarks.push({
      row: sheetRowNumber,
      month: month,
      recordId: recordId
    });
  });

  return {
    commissionsByEmployee: commissionsByEmployee,
    idsByEmployee: idsByEmployee,
    pendingMarks: pendingMarks,
    skipped: skipped,
    errors: errors
  };
}

function getSettlementPackageRecordIds_(note) {
  var match = String(note || '').match(/(?:^|\n)私人班RECORD_ID:([^\n]*)/);
  return match && match[1]
    ? match[1].split(',').map(function (id) { return id.trim(); }).filter(Boolean)
    : [];
}

function appendSettlementPackageRecordIds_(note, recordIds) {
  var current = String(note || '');
  var allIds = getSettlementPackageRecordIds_(current);
  (recordIds || []).forEach(function (id) {
    if (allIds.indexOf(id) < 0) allIds.push(id);
  });
  if (!allIds.length) return current;
  var marker = PRIVATE_PACKAGE_RECORD_IDS_PREFIX_ + allIds.join(',');
  if (/(?:^|\n)私人班RECORD_ID:[^\n]*/.test(current)) {
    return current.replace(/(?:^|\n)私人班RECORD_ID:[^\n]*/, function (line) {
      return (line.charAt(0) === '\n' ? '\n' : '') + marker;
    });
  }
  return current ? current + '\n' + marker : marker;
}

function writePrivatePackageSettlementMarks_(pendingMarks) {
  if (!pendingMarks.length) return;
  var spreadsheet = SpreadsheetApp.openById(PRIVATE_PACKAGE_SPREADSHEET_ID_);
  var sheet = spreadsheet.getSheetById(0);
  if (!sheet) throw new Error('找不到私人班套票試算表 gid=0 的工作表。');
  var headerInfo = ensurePrivatePackageColumns_(sheet);
  var statusValues = [];
  var monthValues = [];
  pendingMarks.forEach(function (mark) {
    statusValues.push(['已結算']);
    monthValues.push([mark.month]);
  });
  pendingMarks.forEach(function (mark, index) {
    sheet.getRange(mark.row, headerInfo.statusColumn).setValues([statusValues[index]]);
    sheet.getRange(mark.row, headerInfo.monthColumn).setValues([monthValues[index]]);
  });
}

function buildOutPunchMetricsMap_(allPunches) {
  var byEmp = Object.create(null);
  (allPunches || []).forEach(function (punch) {
    var empId = String(punch['員工編號'] || '').trim();
    if (!empId) return;
    if (!byEmp[empId]) byEmp[empId] = [];
    byEmp[empId].push(punch);
  });

  var metricsByRow = Object.create(null);
  Object.keys(byEmp).forEach(function (empId) {
    var list = byEmp[empId].slice().sort(function (a, b) {
      var diff = getPunchDateTime_(a).getTime() - getPunchDateTime_(b).getTime();
      return diff || Number(a.__row || 0) - Number(b.__row || 0);
    });
    var lastIn = null;
    list.forEach(function (punch) {
      if (punch['打卡類型'] === '入') {
        lastIn = punch;
        return;
      }
      if (punch['打卡類型'] === '出') {
        var rawH = punch['時長(小時)'];
        var rawP = punch['人工(元)'];
        var hasOutH = rawH !== '' && rawH !== null && rawH !== undefined;
        var hasOutP = rawP !== '' && rawP !== null && rawP !== undefined;
        var hours = hasOutH ? (Number(rawH) || 0) : (lastIn ? (Number(lastIn['時長(小時)']) || 0) : 0);
        var pay = hasOutP ? (Number(rawP) || 0) : (lastIn ? (Number(lastIn['人工(元)']) || 0) : 0);
        metricsByRow[punch.__row] = { hours: hours, pay: pay };
        if (!hasOutH && !hasOutP) lastIn = null;
      }
    });
  });
  return metricsByRow;
}

function settleMonth(token, month) {
  var actor = requireAdmin_(token);
  month = String(month || getMonth_(getToday_()));
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('月份格式必須為 yyyy-MM。');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('結算正在處理中，請稍後再試。');
  try {
    var employees = readAll_('Employees');
    var allPunches = readAll_('Attendance');
    var punchMetricsByRow = buildOutPunchMetricsMap_(allPunches);
    var attendance = allPunches.filter(function (punch) {
      return getMonth_(punch['日期']) === month && punch['打卡類型'] === '出';
    });
    var settlements = readAll_('Settlements');
    var existingByEmployeeMonth = Object.create(null);
    settlements.forEach(function (settlement) {
      existingByEmployeeMonth[String(settlement['員工編號']) + '|' + String(settlement['月份'])] = settlement;
    });

    var packageResults = readPrivatePackageSettlements_(employees, existingByEmployeeMonth, month);
    var attendanceByEmployee = Object.create(null);
    attendance.forEach(function (punch) {
      var empId = String(punch['員工編號'] || '');
      var metrics = punchMetricsByRow[punch.__row] || {
        hours: Number(punch['時長(小時)']) || 0,
        pay: Number(punch['人工(元)']) || 0
      };
      if (!attendanceByEmployee[empId]) attendanceByEmployee[empId] = { rows: 0, hours: 0, pay: 0 };
      attendanceByEmployee[empId].rows++;
      attendanceByEmployee[empId].hours += metrics.hours;
      attendanceByEmployee[empId].pay += metrics.pay;
    });

    var employeesById = Object.create(null);
    employees.forEach(function (employee) {
      employeesById[String(employee['員工編號'])] = employee;
    });
    var employeeIds = Object.create(null);
    employees.forEach(function (employee) {
      if (String(employee['狀態'] || 'active') === 'active') {
        employeeIds[String(employee['員工編號'])] = true;
      }
    });
    Object.keys(attendanceByEmployee).forEach(function (empId) { employeeIds[empId] = true; });
    Object.keys(packageResults.commissionsByEmployee).forEach(function (empId) { employeeIds[empId] = true; });

    var settlementIds = settlements.map(function (item) { return item['結算編號']; });
    var now = getNowStr_();
    Object.keys(employeeIds).forEach(function (empId) {
      var employee = employeesById[empId];
      if (!employee) return;
      var existing = existingByEmployeeMonth[empId + '|' + month] || null;
      var regular = attendanceByEmployee[empId] || { rows: 0, hours: 0, pay: 0 };
      var privateCommission = Number(packageResults.commissionsByEmployee[empId] || 0);
      var existingPrivate = existing
        ? Number(existing['私人班佣金(元)'] || 0)
        : 0;
      var totalRegular = Math.round(regular.pay * 100) / 100;
      var totalPrivate = Math.round((existingPrivate + privateCommission) * 100) / 100;
      var note = appendSettlementPackageRecordIds_(existing && existing['備註'],
        packageResults.idsByEmployee[empId] || []);
      var record = {
        '結算編號': existing ? existing['結算編號'] : genId_('S', settlementIds),
        '員工編號': empId,
        '員工姓名': employee['姓名'],
        '月份': month,
        '工作次數': regular.rows,
        '總時數': Math.round(regular.hours * 100) / 100,
        '常規課堂人工(元)': totalRegular,
        '私人班佣金(元)': totalPrivate,
        '總薪金(元)': Math.round((totalRegular + totalPrivate) * 100) / 100,
        '狀態': existing ? existing['狀態'] : 'pending',
        '備註': note,
        '結算日期': now
      };
      if (existing) updateRow_('Settlements', existing.__row, record);
      else {
        appendRow_('Settlements', record);
        settlementIds.push(record['結算編號']);
      }
      existingByEmployeeMonth[empId + '|' + month] = record;
    });

    writePrivatePackageSettlementMarks_(packageResults.pendingMarks);
    if (typeof writeAuditLog_ === 'function') {
      writeAuditLog_('MONTH_SETTLED', month, '結算員工 ' + Object.keys(employeeIds).length + ' 人，標記私人班套票 ' + packageResults.pendingMarks.length + ' 筆', actor);
    }
    return {
      ok: true,
      month: month,
      employees: Object.keys(employeeIds).length,
      packageRowsMarked: packageResults.pendingMarks.length,
      packageRowsSkipped: packageResults.skipped,
      skippedDetails: packageResults.errors || [],
      msg: month + ' 月份結算完成；私人班套票已標記 ' +
        packageResults.pendingMarks.length + ' 筆' +
        (packageResults.skipped ? '，另有 ' + packageResults.skipped + ' 筆未能配對或佣金無效，請檢查。' : '。')
    };
  } finally {
    lock.releaseLock();
  }
}

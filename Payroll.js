/**
 * Payroll.gs — 薪金與項目計算（listJobs / settleMonth 為 canonical 實作，供 API 與後台共用）
 */

function listJobs(token) {
  requireAdmin_(token);
  return readAll_('Jobs').map(function (j) {
    return {
      jobId: String(j['工作編號'] || ''),
      name: String(j['名稱'] || j['工作名稱'] || ''),
      mode: String(j['計薪方式'] || 'per_hour'),
      pay: Number(j['人工'] || j['單價/人工'] || 0),
      status: String(j['狀態'] || 'active'),
      note: String(j['備註'] || '')
    };
  });
}

function saveJob(token, data) {
  requireAdmin_(token);
  if (!data.name) throw new Error('請填寫工作名稱。');
  var existing = data.jobId ? findRow_('Jobs', '工作編號', data.jobId) : null;
  var patch = { '名稱': data.name, '計薪方式': data.mode || 'per_hour', '人工': Number(data.pay) || 0, '狀態': 'active' };

  if (existing) {
    updateRow_('Jobs', existing.__row, patch);
    return { ok: true, msg: '工作項目已更新' };
  }
  appendRow_('Jobs', Object.assign({ '工作編號': genId_('J', readAll_('Jobs').map(function (j) { return j['工作編號']; })) }, patch));
  return { ok: true, msg: '工作項目已新增' };
}

function settleMonth(token, month) {
  requireAdmin_(token);
  month = month || getMonth_(getToday_());
  var partTimers = getActiveEmployees_().filter(function (e) { return e['類型'] === 'parttime'; });

  partTimers.forEach(function (emp) {
    var rows = readAll_('Attendance').filter(function (p) {
      return p['員工編號'] === emp['員工編號'] && getMonth_(String(p['日期'])) === month && p['打卡類型'] === '出';
    });
    var totalHours = 0, totalPay = 0;
    rows.forEach(function (p) {
      totalHours += Number(p['時長(小時)']) || 0;
      totalPay += Number(p['人工(元)']) || 0;
    });

    var existing = null;
    readAll_('Settlements').forEach(function (s) {
      if (s['員工編號'] === emp['員工編號'] && String(s['月份']) === month) existing = s;
    });

    var rec = {
      '結算編號': existing ? existing['結算編號'] : genId_('S', readAll_('Settlements').map(function (s) { return s['結算編號']; })),
      '員工編號': emp['員工編號'],
      '員工姓名': emp['姓名'],
      '月份': month,
      '工作次數': rows.length,
      '總時數': Math.round(totalHours * 100) / 100,
      '總薪金(元)': Math.round(totalPay * 100) / 100,
      '狀態': existing ? existing['狀態'] : 'pending',
      '結算日期': getNowStr_()
    };
    if (existing) updateRow_('Settlements', existing.__row, rec);
    else appendRow_('Settlements', rec);
  });

  return { ok: true, msg: month + ' 月份結算完成' };
}

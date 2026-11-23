/**
 * Email.gs — 電郵通知與每日提醒
 */

function sendDailyReminders() {
  var today = getToday_();
  var emps = getActiveEmployees_();
  var sent = 0;
  
  emps.forEach(function (e) {
    var rows = readAll_('Assignments').filter(function (a) {
      return a['員工編號'] === e['員工編號'] && String(a['日期']) === today && a['狀態'] === 'active';
    });
    if (rows.length && e['電郵']) {
      var lines = rows.map(function (a) { return '• ' + a['開始時間'] + '–' + a['結束時間'] + ' ' + a['工作名稱']; });
      var body = '你好 ' + e['姓名'] + '：今日工作安排：' + lines.join('') + '請記得按時打卡。';
      try {
        MailApp.sendEmail(e['電郵'], '【今日工作提醒】' + today, body);
        sent++;
      } catch (err) {}
    }
  });
  return { ok: true, sent: sent };
}

function setupDailyReminder(hour) {
  var h = Number(hour) || 8;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendDailyReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendDailyReminders').timeBased().everyDays(1).atHour(h).create();
  return '已設定每天 ' + h + ':00 自動發送電郵提醒。';
}

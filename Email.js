/**
 * Email.gs — 電郵通知與每日提醒
 */

var DAILY_REMINDER_LAST_DATE_KEY_ = 'DAILY_REMINDER_LAST_SENT_DATE';

function sendDailyReminders() {
  var today = getToday_();
  var props = PropertiesService.getScriptProperties();
  // 防止透過 F12 重複觸發轟炸員工電郵：每日最多執行一次，並加 5 分鐘快取節流鎖
  if (props.getProperty(DAILY_REMINDER_LAST_DATE_KEY_) === today) {
    return { ok: true, skipped: true, reason: '今日已發送過提醒電郵。', sent: 0 };
  }
  if (!acquireThrottle_('SEND_DAILY_REMINDERS_' + today, 300)) {
    return { ok: true, skipped: true, reason: '提醒電郵節流鎖生效中。', sent: 0 };
  }
  props.setProperty(DAILY_REMINDER_LAST_DATE_KEY_, today);

  var emps = getActiveEmployees_();
  var sent = 0;

  emps.forEach(function (e) {
    var rows = readAll_('Assignments').filter(function (a) {
      return a['員工編號'] === e['員工編號'] && String(a['日期']) === today && a['狀態'] === 'active';
    });
    if (rows.length && e['電郵']) {
      var lines = rows.map(function (a) { return '• ' + a['開始時間'] + '–' + a['結束時間'] + ' ' + a['工作名稱']; });
      var body = '你好 ' + e['姓名'] + '：\n\n今日工作安排：\n' + lines.join('\n') +
        '\n\n請記得按時打卡：\n' + getFrontendUrl_();
      try {
        MailApp.sendEmail(e['電郵'], '【今日工作提醒】' + today, body);
        sent++;
      } catch (err) {}
    }
  });
  return { ok: true, sent: sent };
}

function setupDailyReminder_(hour) {
  requireScriptOwner_('setupDailyReminder');
  var h = Number(hour) || 8;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendDailyReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendDailyReminders').timeBased().everyDays(1).atHour(h).create();
  return '已設定每天 ' + h + ':00 自動發送電郵提醒。';
}

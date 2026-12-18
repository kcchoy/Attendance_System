/**
 * Code.gs - 入口與 Web App 部署
 */

var ALLOWED_INCLUDE_FILES_ = {
  'Layout': true,
  'Login': true,
  'Employee': true,
  'Admin': true,
  'Client': true
};

function doGet(e) {
  var template = HtmlService.createTemplateFromFile('Html/Index');
  template.setupToken = e && e.parameter ? String(e.parameter.setupToken || '') : '';
  return template.evaluate()
    .setTitle('員工打卡系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  if (typeof isApiRequest_ === 'function' && isApiRequest_(e)) {
    return handleApiRequest_(e);
  }
  return doGet(e);
}

function include_(filename) {
  var cleanName = String(filename || '').trim().replace(/^Html\//, '');
  if (!ALLOWED_INCLUDE_FILES_[cleanName]) {
    throw new Error('Disallowed include template.');
  }
  return HtmlService.createHtmlOutputFromFile('Html/' + cleanName).getContent();
}

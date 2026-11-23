/**
 * Code.gs - 入口與 Web App 部署
 */

function doGet(e) {
  var template = HtmlService.createTemplateFromFile('Html/Index');
  template.setupToken = e && e.parameter ? String(e.parameter.setupToken || '') : '';
  return template.evaluate()
    .setTitle('員工打卡系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  if (typeof isApiRequest_ === 'function' && isApiRequest_(e)) {
    return handleApiRequest_(e);
  }
  return doGet(e);
}

function Include(filename) {
  if (!filename) return '';
  var cleanName = filename.replace(/^Html\//, '');
  try {
    return HtmlService.createHtmlOutputFromFile('Html/' + cleanName).getContent();
  } catch (e) {
    try {
      return HtmlService.createHtmlOutputFromFile(cleanName).getContent();
    } catch (err) {
      return '<!-- Include Error: ' + filename + ' -->';
    }
  }
}

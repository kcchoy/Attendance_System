/**
 * Api.js - JSON API dispatcher for external frontend (e.g. GitHub Pages)
 *
 * Request (POST, Content-Type: text/plain or application/json):
 *   { "action": "login", "args": ["email@example.com", "password"] }
 *
 * Response (JSON):
 *   Success: { "ok": true, "data": <return value of action> }
 *   Error:   { "ok": false, "error": "<message>" }
 *
 * Notes:
 * - Only whitelisted actions are exposed.
 * - Auth/permission checks remain inside each action (requireAuth_/requireAdmin_).
 * - Existing google.script.run + HtmlService UI remains available via doGet.
 * - For CORS/preflight compatibility, clients should prefer sending JSON as text/plain.
 */

var API_ACTIONS_ = {
  // Public / setup
  login: function (args) { return login(args[0], args[1], args[2]); },
  checkSession: function (args) { return checkSession(args[0]); },
  logout: function (args) { return logout(args[0]); },
  issueSsoTicket: function (args) { return issueSsoTicket(args[0], args[1]); },
  redeemSsoTicket: function (args) { return redeemSsoTicket(args[0], args[1]); },
  completePasswordSetup: function (args) { return completePasswordSetup(args[0], args[1]); },
  requestAdminPasswordReset: function (args) { return requestAdminPasswordReset(args[0]); },

  // Authenticated (employee)
  changePassword: function (args) { return changePassword(args[0], args[1], args[2], args[3]); },
  getPunchStatus: function (args) { return getPunchStatus(args[0]); },
  getTodayWork: function (args) { return getTodayWork(args[0]); },
  listActiveJobs: function (args) { return listActiveJobs(args[0]); },
  clockIn: function (args) { return clockIn(args[0], args[1], args[2], args[3], args[4], args[5]); },
  previewClockOut: function (args) { return previewClockOut(args[0]); },
  clockOut: function (args) { return clockOut(args[0], args[1], args[2], args[3], args[4]); },
  getEmployeeHistory: function (args) { return getEmployeeHistory(args[0]); },
  getMyPunches: function (args) { return getMyPunches(args[0], args[1]); },
  getMySalary: function (args) { return getMySalary(args[0], args[1]); },

  // Admin
  listEmployees: function (args) { return listEmployees(args[0]); },
  saveEmployee: function (args) { return saveEmployee(args[0], args[1]); },
  sendPasswordSetupEmail: function (args) { return sendPasswordSetupEmail(args[0], args[1]); },
  listJobs: function (args) { return listAdminJobs(args[0]); },
  listAdminJobs: function (args) { return listAdminJobs(args[0]); },
  saveJob: function (args) { return saveJob(args[0], args[1]); },
  listAssignments: function (args) { return listAssignments(args[0], args[1], args[2], args[3]); },
  assignEmployeeToAssignment: function (args) { return assignEmployeeToAssignment(args[0], args[1], args[2]); },
  updateAssignmentPay: function (args) { return updateAssignmentPay(args[0], args[1], args[2]); },
  listEmployeeRates: function (args) { return listEmployeeRates(args[0]); },
  saveEmployeeRate: function (args) { return saveEmployeeRate(args[0], args[1]); },
  deleteEmployeeRate: function (args) { return deleteEmployeeRate(args[0], args[1]); },
  syncCalendarToAssignments: function (args) { return syncCalendarToAssignments(args[0], args[1], args[2]); },
  listAllPunches: function (args) { return listAllPunches(args[0], args[1], args[2]); },
  listSettlements: function (args) { return listSettlements(args[0], args[1]); },
  settleMonth: function (args) { return settleMonth(args[0], args[1]); }
};

function parseApiBody_(e) {
  if (!e || !e.postData || !e.postData.contents) return null;
  try {
    var body = JSON.parse(e.postData.contents);
    if (body && typeof body.action === 'string') return body;
    return null;
  } catch (err) {
    return null;
  }
}

function isApiRequest_(e) {
  return !!parseApiBody_(e);
}

function createJsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function handleApiRequest_(e) {
  var output;
  try {
    var body = parseApiBody_(e) || {};
    var action = body.action;
    if (!action || !API_ACTIONS_.hasOwnProperty(action)) {
      throw new Error('Unknown or disallowed action.');
    }
    var args = Array.isArray(body.args) ? body.args : [];
    var data = API_ACTIONS_[action](args);

    if (data && typeof data === 'object' && !Array.isArray(data) && data.ok === false) {
      output = { ok: false, error: data.error || data.msg || 'Request failed', data: data };
    } else {
      output = { ok: true, data: data };
    }
  } catch (err) {
    output = { ok: false, error: (err && err.message) ? err.message : String(err) };
  }

  return createJsonOutput_(output);
}

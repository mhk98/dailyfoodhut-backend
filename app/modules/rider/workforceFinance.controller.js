// Phase 4b HTTP handlers: settings, payroll runs, claims, summary email, route.
const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Finance = require("./workforceFinance.service");
const V = require("./riderValidation");
const { actorOf } = require("./riderAudit");

const ok = (message, data) => (res) => sendResponse(res, { statusCode: 200, success: true, message, data });
const created = (message, data) => (res) => sendResponse(res, { statusCode: 201, success: true, message, data });

// Settings
const getSettings = catchAsync(async (req, res) => ok("Settings fetched", await Finance.getConfig())(res));
const saveSettings = catchAsync(async (req, res) =>
  ok("Settings saved", await Finance.saveConfig(V.configInput(req.body), actorOf(req)))(res),
);

// Payroll
const createPayroll = catchAsync(async (req, res) => {
  const range = V.rangeQuery(req.body || {});
  created("Payroll run created", await Finance.createPayrollRun(range, actorOf(req)))(res);
});
const listPayroll = catchAsync(async (req, res) => ok("Payroll runs fetched", await Finance.listPayrollRuns())(res));
const getPayroll = catchAsync(async (req, res) =>
  ok("Payroll run fetched", await Finance.getPayrollRun(V.idParam(req.params.id)))(res),
);

// Claims
const createClaim = catchAsync(async (req, res) => {
  const data = await Finance.createClaim(V.claimInput(req.body), actorOf(req));
  created("Claim created", data.toJSON())(res);
});
const listClaims = catchAsync(async (req, res) => ok("Claims fetched", await Finance.listClaims(req.query))(res));
const decideClaim = catchAsync(async (req, res) => {
  const data = await Finance.decideClaim(V.idParam(req.params.id), V.claimDecisionInput(req.body), actorOf(req));
  ok("Claim decided", data.toJSON())(res);
});

const approvePayroll = catchAsync(async (req, res) =>
  ok("Payroll run approved", await Finance.approvePayrollRun(V.idParam(req.params.id), actorOf(req)))(res),
);
// CSV download: the body is the file itself, not the usual JSON envelope.
const exportPayroll = catchAsync(async (req, res) => {
  const file = await Finance.payrollCsv(V.idParam(req.params.id));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
  res.send(file.body);
});
const payClaim = catchAsync(async (req, res) => {
  const data = await Finance.payClaim(V.idParam(req.params.id), actorOf(req));
  ok("Claim marked paid", data.toJSON())(res);
});

// Summary email (called by an admin, or by a scheduler that calls this endpoint)
const runReports = catchAsync(async (req, res) => ok("Report run", await Finance.runDueReports())(res));

// Route: admin for any rider, rider app for the logged-in rider
const riderRoute = catchAsync(async (req, res) =>
  ok("Route fetched", await Finance.routeForRider(V.idParam(req.params.id)))(res),
);
const myRoute = catchAsync(async (req, res) => ok("Route fetched", await Finance.routeForRider(req.myRider.Id))(res));

module.exports = {
  getSettings,
  saveSettings,
  createPayroll,
  listPayroll,
  getPayroll,
  createClaim,
  listClaims,
  decideClaim,
  payClaim,
  approvePayroll,
  exportPayroll,
  runReports,
  riderRoute,
  myRoute,
};

const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const ApiError = require("../../../error/ApiError");
const Ledger = require("./ledgerService");
const V = require("./deliveryValidation");
const { actorOf } = require("./riderAudit");

const ok = (message, data, meta) => (res) =>
  sendResponse(res, { statusCode: 200, success: true, message, data, ...(meta ? { meta } : {}) });
const created = (message, data) => (res) =>
  sendResponse(res, { statusCode: 201, success: true, message, data });

const idOf = (value, field = "id") => {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new ApiError(400, `${field} must be a positive whole number`);
  }
  return number;
};

// ── Ledger ───────────────────────────────────────────────────

const listLedger = catchAsync(async (req, res) => {
  const query = V.ledgerQuery(req.query);
  const { rows, count } = await Ledger.listLedger(query.riderId, query);
  ok("COD ledger fetched", rows, { total: count, limit: query.limit, offset: query.offset })(res);
});

const createAdjustment = catchAsync(async (req, res) => {
  const input = V.adjustmentInput(req.body);
  const data = await Ledger.createAdjustment(idOf(req.params.id), input, actorOf(req));
  created("COD adjustment recorded", data)(res);
});

// ── Settlements ──────────────────────────────────────────────

const openSettlement = catchAsync(async (req, res) => {
  const input = V.settlementCreateInput(req.body);
  const data = await Ledger.createSettlement(idOf(req.params.id), input, actorOf(req));
  created("Settlement opened", data)(res);
});

const listSettlements = catchAsync(async (req, res) => {
  const query = V.settlementsQuery(req.query);
  const { rows, count } = await Ledger.listSettlements(query);
  ok("Settlements fetched", rows, { total: count, limit: query.limit, offset: query.offset })(res);
});

const getSettlement = catchAsync(async (req, res) => {
  const data = await Ledger.getSettlement(idOf(req.params.id));
  ok("Settlement fetched", data)(res);
});

const verifySettlement = catchAsync(async (req, res) => {
  const input = V.settlementVerifyInput(req.body);
  const data = await Ledger.verifySettlement(idOf(req.params.id), input, actorOf(req));
  ok("Settlement verified", data)(res);
});

const closeSettlement = catchAsync(async (req, res) => {
  const data = await Ledger.closeSettlement(idOf(req.params.id), actorOf(req));
  ok("Settlement closed", data)(res);
});

const cancelSettlement = catchAsync(async (req, res) => {
  const data = await Ledger.cancelSettlement(idOf(req.params.id), actorOf(req));
  ok("Settlement cancelled", data)(res);
});

// ── Reports ──────────────────────────────────────────────────

const dailyReport = catchAsync(async (req, res) => {
  const query = V.dailyQuery(req.query);
  ok("Daily report", await Ledger.dailyReport(query))(res);
});

const codAgingReport = catchAsync(async (req, res) => {
  ok("COD aging report", await Ledger.codAgingReport())(res);
});

const failedReasonReport = catchAsync(async (req, res) => {
  ok("Failed reason report", await Ledger.failedReasonReport(V.failedQuery(req.query)))(res);
});

module.exports = {
  listLedger,
  createAdjustment,
  openSettlement,
  listSettlements,
  getSettlement,
  verifySettlement,
  closeSettlement,
  cancelSettlement,
  dailyReport,
  codAgingReport,
  failedReasonReport,
};

// Input validation for Phase 2 endpoints (attempts, adjustments, settlements, reports).
// Same style as riderValidation.js: returns a cleaned object or throws ApiError(400).

const ApiError = require("../../../error/ApiError");
const Rules = require("./deliveryRules");

const fail = (message) => {
  throw new ApiError(400, message);
};

const money = (value, field, { allowZero = true } = {}) => {
  if (value === undefined || value === null || value === "") fail(`${field} is required`);
  const number = Number(value);
  if (!Number.isFinite(number)) fail(`${field} must be a number`);
  if (!allowZero && number === 0) fail(`${field} must not be zero`);
  if (Math.round(number * 100) !== number * 100) fail(`${field} can have at most 2 decimal places`);
  return Math.round(number * 100) / 100;
};

const text = (value, field, max) => {
  if (value === undefined || value === null) return null;
  const out = String(value).trim();
  if (out.length > max) fail(`${field} must be at most ${max} characters`);
  return out || null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (value, field, { required = false } = {}) => {
  if (value === undefined || value === "") {
    if (required) fail(`${field} is required (YYYY-MM-DD)`);
    return null;
  }
  if (!DATE.test(String(value))) fail(`${field} must be YYYY-MM-DD`);
  return String(value);
};

const positiveInt = (value, field) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) fail(`${field} must be a positive whole number`);
  return number;
};

// Delivery attempt. Failed: reasonCode required. Delivered: otp (6 digits) or a photo file,
// and collectedAmount (defaults to the COD due, checked by the service).
const attemptInput = (body = {}) => {
  if (!["delivered", "failed"].includes(body.outcome)) fail("outcome must be delivered or failed");
  const out = {
    outcome: body.outcome,
    note: text(body.note, "note", 500),
  };
  if (body.outcome === "failed") {
    if (!Rules.FAILED_REASON_CODES.includes(body.reasonCode)) {
      fail(`reasonCode must be one of: ${Rules.FAILED_REASON_CODES.join(", ")}`);
    }
    out.reasonCode = body.reasonCode;
  } else {
    if (body.otp !== undefined && body.otp !== null && body.otp !== "") {
      if (!/^\d{6}$/.test(String(body.otp))) fail("otp must be a 6-digit code");
      out.otp = String(body.otp);
    }
    out.collectedAmount =
      body.collectedAmount === undefined || body.collectedAmount === ""
        ? undefined
        : money(body.collectedAmount, "collectedAmount");
  }
  return out;
};

const adjustmentInput = (body = {}) => ({
  amount: money(body.amount, "amount", { allowZero: false }),
  reason: text(body.reason, "reason", 500) || "",
});

const settlementCreateInput = (body = {}) => ({
  note: text(body.note, "note", 500),
});

const settlementVerifyInput = (body = {}) => ({
  receivedAmount: money(body.receivedAmount, "receivedAmount"),
});

const ledgerQuery = (query = {}) => ({
  riderId: positiveInt(query.riderId, "riderId"),
  limit: query.limit === undefined ? 100 : positiveInt(query.limit, "limit"),
  offset: query.offset === undefined ? 0 : Math.max(0, Number(query.offset) || 0),
});

const settlementsQuery = (query = {}) => {
  const out = { limit: 50, offset: 0 };
  if (query.riderId !== undefined && query.riderId !== "") out.riderId = positiveInt(query.riderId, "riderId");
  if (query.status !== undefined && query.status !== "") {
    if (!Rules.SETTLEMENT_STATUSES.includes(query.status)) fail("status is not a known settlement status");
    out.status = query.status;
  }
  if (query.limit !== undefined) out.limit = positiveInt(query.limit, "limit");
  if (query.offset !== undefined) out.offset = Math.max(0, Number(query.offset) || 0);
  return out;
};

const dailyQuery = (query = {}) => ({
  date: date(query.date, "date", { required: true }),
});

const failedQuery = (query = {}) => ({
  from: date(query.from, "from"),
  to: date(query.to, "to"),
});

module.exports = {
  attemptInput,
  adjustmentInput,
  settlementCreateInput,
  settlementVerifyInput,
  ledgerQuery,
  settlementsQuery,
  dailyQuery,
  failedQuery,
};

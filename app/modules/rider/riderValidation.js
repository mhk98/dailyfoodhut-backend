// Input validation for the rider module. No external dependency: each function takes the raw
// request value and returns a cleaned object, or throws ApiError(400) naming the field.
//
// Unknown fields are dropped rather than rejected, because the admin UI sends whole records
// (for example Id and createdAt) when it updates a rider.

const ApiError = require("../../../error/ApiError");
const { PARCEL_STATUSES } = require("./riderRules");

// Order payment status values the parcel list can be filtered by (order.meta.paymentStatus).
const PAYMENT_STATUS_FILTERS = ["pending", "unverified", "paid"];

const fail = (message) => {
  throw new ApiError(400, message);
};

const toText = (value, field, { max, required = false } = {}) => {
  if (value === undefined || value === null) {
    if (required) fail(`${field} is required`);
    return null;
  }
  if (typeof value !== "string" && typeof value !== "number") {
    fail(`${field} must be text`);
  }
  const text = String(value).trim();
  if (!text) {
    if (required) fail(`${field} is required`);
    return null;
  }
  if (max && text.length > max) fail(`${field} must be at most ${max} characters`);
  return text;
};

// Bangladesh mobile numbers: 01XXXXXXXXX, optionally written as +8801XXXXXXXXX or 8801XXXXXXXXX.
// Stored in the local 11-digit form so phone search works the same for every rider.
const normalizePhone = (value, field = "phone") => {
  const digits = String(value ?? "").replace(/[\s\-()]/g, "");
  const local = digits.replace(/^\+?880/, "0");
  if (!/^01[3-9]\d{8}$/.test(local)) {
    fail(`${field} must be a valid Bangladesh mobile number (01XXXXXXXXX)`);
  }
  return local;
};

const toPositiveInt = (value, field) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) fail(`${field} must be a positive whole number`);
  return number;
};

const toMoney = (value, field) => {
  if (value === undefined || value === null || value === "") fail(`${field} is required`);
  const number = Number(value);
  if (!Number.isFinite(number)) fail(`${field} must be a number`);
  if (Math.round(number * 100) !== number * 100) fail(`${field} can have at most 2 decimal places`);
  return Math.round(number * 100) / 100;
};

const RIDER_STATUSES = ["active", "inactive"];

// Create a rider (all required fields checked), or update one with { partial: true }
// (only the fields that were sent are checked and returned).
const riderInput = (body = {}, { partial = false } = {}) => {
  const sent = (key) => !partial || body[key] !== undefined;
  const out = {};
  if (sent("name")) out.name = toText(body.name, "Rider name", { max: 120, required: true });
  if (sent("phone")) out.phone = normalizePhone(body.phone);
  if (sent("area")) out.area = toText(body.area, "area", { max: 191 });
  if (sent("vehicleType")) out.vehicleType = toText(body.vehicleType, "vehicleType", { max: 64 });
  if (sent("note")) out.note = toText(body.note, "note", { max: 1000 });
  if (sent("userId")) {
    // Login link: a positive user id, or null/empty to unlink.
    const unlink = body.userId === null || body.userId === undefined || body.userId === "";
    out.userId = unlink ? null : toPositiveInt(body.userId, "userId");
  }
  if (sent("status")) {
    const status = body.status === undefined ? "active" : body.status;
    if (!RIDER_STATUSES.includes(status)) fail("status must be active or inactive");
    out.status = status;
  }
  return out;
};

// Assign (riderId null/empty removes the rider).
const assignInput = (body = {}) => {
  const { riderId } = body;
  const unassign = riderId === null || riderId === undefined || riderId === "";
  return {
    riderId: unassign ? null : toPositiveInt(riderId, "riderId"),
    note: toText(body.note, "note", { max: 500 }),
  };
};

// Phase 4: suspension reason (required, checked in riderRules.checkSuspend for length).
const suspendInput = (body = {}) => ({
  reason: toText(body.reason, "reason", { max: 500 }) || "",
});

// Phase 4: date range for reports. Dates are YYYY-MM-DD or ISO. `to` is exclusive.
// Defaults to the last 30 days when not given.
const rangeQuery = (query = {}, now = new Date()) => {
  const parse = (value, field) => {
    if (value === undefined || value === "") return null;
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) fail(`${field} must be a valid date`);
    return date;
  };
  const to = parse(query.to, "to") || now;
  const from = parse(query.from, "from") || new Date(to.getTime() - 30 * 24 * 3600 * 1000);
  if (from >= to) fail("from must be before to");
  if (to.getTime() - from.getTime() > 366 * 24 * 3600 * 1000) fail("The range can be at most one year");
  return { from, to };
};

// Parcel status change.
const statusInput = (body = {}) => {
  if (!PARCEL_STATUSES.includes(body.parcelStatus)) {
    fail(`parcelStatus must be one of: ${PARCEL_STATUSES.join(", ")}`);
  }
  return {
    parcelStatus: body.parcelStatus,
    reason: toText(body.reason, "reason", { max: 500 }),
  };
};

// Cash handover.
const depositInput = (body = {}) => ({
  amount: toMoney(body.amount, "amount"),
  note: toText(body.note, "note", { max: 500 }),
});

// Query string of the parcel list and the rider list.
const parcelQuery = (query = {}) => {
  const out = {};
  if (query.page !== undefined) out.page = toPositiveInt(query.page, "page");
  if (query.limit !== undefined) {
    const limit = toPositiveInt(query.limit, "limit");
    if (limit > 200) fail("limit must be at most 200");
    out.limit = limit;
  }
  if (query.riderId !== undefined && query.riderId !== "") {
    out.riderId = query.riderId === "unassigned" ? "unassigned" : toPositiveInt(query.riderId, "riderId");
  }
  if (query.parcelStatus !== undefined && query.parcelStatus !== "") {
    if (!PARCEL_STATUSES.includes(query.parcelStatus)) fail("parcelStatus is not a known status");
    out.parcelStatus = query.parcelStatus;
  }
  if (query.paymentStatus !== undefined && query.paymentStatus !== "") {
    if (!PAYMENT_STATUS_FILTERS.includes(query.paymentStatus)) fail("paymentStatus is not a known value");
    out.paymentStatus = query.paymentStatus;
  }
  const search = toText(query.search, "search", { max: 100 });
  if (search) out.search = search;
  return out;
};

const riderQuery = (query = {}) => {
  const out = {};
  if (query.status !== undefined && query.status !== "") {
    if (!RIDER_STATUSES.includes(query.status)) fail("status must be active or inactive");
    out.status = query.status;
  }
  const search = toText(query.search, "search", { max: 100 });
  if (search) out.search = search;
  return out;
};

const idParam = (value, field = "id") => toPositiveInt(value, field);

// Suggest riders for an area: the customer area and district of the parcel(s).
const suggestQuery = (query = {}) => ({
  area: toText(query.area, "area", { max: 191 }) || "",
  district: toText(query.district, "district", { max: 191 }) || "",
});

// Bulk actions: one request, many parcels, with a result per parcel.
const BULK_LIMIT = 200;

const orderIdList = (value) => {
  if (!Array.isArray(value) || value.length === 0) fail("orderIds must be a non-empty list");
  if (value.length > BULK_LIMIT) fail(`At most ${BULK_LIMIT} parcels can be changed at a time`);
  // Duplicates are dropped so one parcel is never processed twice in the same request.
  return [...new Set(value.map((id) => toPositiveInt(id, "orderId")))];
};

const bulkAssignInput = (body = {}) => {
  const unassign = body.riderId === null || body.riderId === undefined || body.riderId === "";
  return {
    orderIds: orderIdList(body.orderIds),
    riderId: unassign ? null : toPositiveInt(body.riderId, "riderId"),
    note: toText(body.note, "note", { max: 500 }),
  };
};

const bulkStatusInput = (body = {}) => {
  if (!PARCEL_STATUSES.includes(body.parcelStatus)) {
    fail(`parcelStatus must be one of: ${PARCEL_STATUSES.join(", ")}`);
  }
  return {
    orderIds: orderIdList(body.orderIds),
    parcelStatus: body.parcelStatus,
    reason: toText(body.reason, "reason", { max: 500 }),
  };
};

// Phase 4b: claims, payroll and workforce settings.
const claimInput = (body = {}) => ({
  orderId: toPositiveInt(body.orderId, "orderId"),
  riderId: body.riderId === undefined || body.riderId === null || body.riderId === "" ? null : toPositiveInt(body.riderId, "riderId"),
  reasonCode: toText(body.reasonCode, "reasonCode", { max: 64, required: true }),
  amount: toMoney(body.amount, "amount"),
  note: toText(body.note, "note", { max: 500 }),
});

const claimDecisionInput = (body = {}) => {
  if (!["approve", "reject"].includes(body.decision)) fail("decision must be approve or reject");
  return { decision: body.decision, note: toText(body.note, "note", { max: 500 }) };
};

const configInput = (body = {}) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("settings must be an object");
  return body;
};

module.exports = {
  riderInput,
  suggestQuery,
  bulkAssignInput,
  bulkStatusInput,
  BULK_LIMIT,
  assignInput,
  statusInput,
  depositInput,
  parcelQuery,
  riderQuery,
  idParam,
  normalizePhone,
  suspendInput,
  rangeQuery,
  claimInput,
  claimDecisionInput,
  configInput,
};

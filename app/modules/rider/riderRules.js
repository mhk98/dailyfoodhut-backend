// Pure business rules for the rider module. No database access here, so they can be
// unit-tested directly. Each check returns null when allowed, or an error object
// { statusCode, message } that the service turns into an ApiError.

const { ENUM_USER_ROLE } = require("../../enums/user");

const PARCEL_STATUSES = [
  "in_review",
  "in_transit",
  "waiting_for_delivery",
  "delivered",
  "returned",
];

// Values stored before the status set was renamed. Read side only.
const LEGACY_PARCEL_STATUS = {
  pending_pickup: "in_review",
  picked_up: "waiting_for_delivery",
  failed: "returned",
};

// Current parcel status of a stored value (null = never set = in_review).
const normalizeParcelStatus = (value) => {
  if (!value) return "in_review";
  if (PARCEL_STATUSES.includes(value)) return value;
  return LEGACY_PARCEL_STATUS[value] || "in_review";
};

// Closed parcels: their COD and rider are final. Reopening needs a reason and rider_manage.
const TERMINAL_STATUSES = ["delivered", "returned"];

// Statuses that only make sense once a rider holds the parcel.
const NEEDS_RIDER_STATUSES = ["in_transit", "waiting_for_delivery", "delivered"];

// Order statuses (from the order module) that a rider must not be given or move parcels for.
// Removing a rider from such an order is still allowed, to clean up a wrong assignment.
const INACTIVE_ORDER_STATUSES = ["incomplete", "cancelled", "cancelled_approval_pending"];

// Largest single cash handover accepted in one entry (BDT).
const MAX_DEPOSIT_AMOUNT = 200000;

// The same rider and amount within this window is treated as a double submit.
const DUPLICATE_DEPOSIT_WINDOW_MS = 60 * 1000;

const MIN_REASON_LENGTH = 3;

const fail = (statusCode, message) => ({ statusCode, message });

// Rule: a status change must be valid for this parcel.
// Returns null (allowed), or an error. Returns { noop: true } when nothing changes.
const checkStatusChange = ({ from, to, riderId, reason, canReopen }) => {
  if (from === to) return { noop: true };

  if (NEEDS_RIDER_STATUSES.includes(to) && !riderId) {
    return fail(409, "Assign a rider before changing this parcel's status");
  }

  if (TERMINAL_STATUSES.includes(from)) {
    if (!canReopen) {
      return fail(403, "Only rider managers can reopen a closed parcel");
    }
    if (String(reason || "").trim().length < MIN_REASON_LENGTH) {
      return fail(422, "A reason is required to reopen a closed parcel");
    }
  }

  return null;
};

// Phase 3: rank riders for a parcel's area. A rider whose area matches the customer's area or
// district comes first ("exact" before "partial"); then the rider with the fewest open parcels.
// Riders with no area match are still listed, after the matching ones, so the admin can pick anyone.
const normArea = (value) => String(value || "").trim().toLowerCase();

const areaMatch = (riderArea, targets) => {
  const area = normArea(riderArea);
  if (!area) return "none";
  let best = "none";
  for (const target of targets) {
    if (area === target) return "exact";
    if (area.includes(target) || target.includes(area)) best = "partial";
  }
  return best;
};

const rankRidersForArea = (riders = [], { area, district } = {}) => {
  const targets = [normArea(area), normArea(district)].filter(Boolean);
  const order = { exact: 2, partial: 1, none: 0 };
  return riders
    .map((rider) => ({ ...rider, match: areaMatch(rider.area, targets) }))
    .sort(
      (a, b) =>
        order[b.match] - order[a.match] ||
        (a.openCount || 0) - (b.openCount || 0) ||
        String(a.name || "").localeCompare(String(b.name || "")),
    );
};

// Phase 3: only a user with the rider role and an active account can be linked to a rider.
const checkRiderUser = (user) => {
  if (!user) return fail(400, "Linked user account not found");
  if (user.role !== ENUM_USER_ROLE.RIDER) {
    return fail(422, "The linked user must have the rider role");
  }
  if (user.status === "Inactive") {
    return fail(422, "The linked user account is deactivated");
  }
  return null;
};

// Phase 3: a rider in the rider app can only move a parcel to these statuses by hand.
// Delivered goes through OTP or photo (attempts), and reopening is admin only.
const RIDER_SELF_STATUSES = ["in_transit", "waiting_for_delivery"];

const checkRiderSelfStatus = ({ to }) => {
  if (!RIDER_SELF_STATUSES.includes(to)) {
    return fail(403, "Riders can only set In transit or Waiting for delivery. Use the delivery attempt for delivered or failed.");
  }
  return null;
};

// Rule: an incomplete or cancelled order cannot get a rider or move. `action` is "assign"
// (give or change a rider) or "status" (move the parcel). Unassigning is always allowed.
const checkOrderState = ({ orderStatus, action }) => {
  if (action === "unassign") return null;
  const key = String(orderStatus || "").toLowerCase();
  if (INACTIVE_ORDER_STATUSES.includes(key)) {
    return fail(409, `This order is ${key.replace(/_/g, " ")}; rider changes are not allowed`);
  }
  return null;
};

// Rule: a closed parcel keeps its rider, so its COD stays with the right person.
const checkRiderChange = ({ parcelStatus, fromRiderId, toRiderId }) => {
  const sameRider = Number(fromRiderId || 0) === Number(toRiderId || 0);
  if (sameRider) return null;
  if (TERMINAL_STATUSES.includes(parcelStatus)) {
    return fail(409, "A delivered or returned parcel cannot change rider");
  }
  return null;
};

// Rule: a cash handover must be a positive amount, within the cap, and must not exceed
// what the rider owes. Duplicate detection is separate because it needs recent rows.
const checkDeposit = ({ amount, balance }) => {
  if (!Number.isFinite(amount) || amount <= 0) {
    return fail(400, "Amount must be greater than 0");
  }
  if (amount > MAX_DEPOSIT_AMOUNT) {
    return fail(422, `A single deposit cannot exceed ${MAX_DEPOSIT_AMOUNT}`);
  }
  const owed = Math.max(0, Number(balance) || 0);
  if (amount > owed + 0.001) {
    return fail(422, `Deposit exceeds the outstanding COD balance (${owed.toFixed(2)})`);
  }
  return null;
};

// Rule: the same rider + amount inside the window is a double submit.
const isDuplicateDeposit = ({ amount, recent, now = Date.now() }) =>
  recent.some(
    (row) =>
      Math.abs(Number(row.amount) - amount) < 0.001 &&
      now - new Date(row.createdAt).getTime() <= DUPLICATE_DEPOSIT_WINDOW_MS,
  );

// Rule: a rider with open parcels or unsettled COD cannot be deleted.
const checkRiderDelete = ({ openParcels, balance }) => {
  if (openParcels > 0) {
    return fail(409, `Rider has ${openParcels} open parcel(s); reassign them first`);
  }
  if ((Number(balance) || 0) > 0.005) {
    return fail(409, `Rider still owes COD (${Number(balance).toFixed(2)}); settle it first`);
  }
  return null;
};

// ── Phase 4 ──────────────────────────────────────────────────

const MIN_SUSPEND_REASON_LENGTH = 5;

// Rule: suspending a rider needs a written reason and no open parcels (reassign them first).
// A suspended rider is stored as status "inactive" with suspendedAt set, so the existing
// active-only checks (assignment, rider app) block them without extra code.
const checkSuspend = ({ suspendedAt, reason, openParcels }) => {
  if (suspendedAt) return fail(409, "Rider is already suspended");
  if (String(reason || "").trim().length < MIN_SUSPEND_REASON_LENGTH) {
    return fail(422, `A suspension reason of at least ${MIN_SUSPEND_REASON_LENGTH} characters is required`);
  }
  if (Number(openParcels) > 0) {
    return fail(409, `Rider has ${openParcels} open parcel(s); reassign them before suspending`);
  }
  return null;
};

const checkReinstate = ({ suspendedAt }) => {
  if (!suspendedAt) return fail(409, "Rider is not suspended");
  return null;
};

// Rule: a suspended rider cannot be made active through a plain edit; reinstate them instead,
// so the suspension reason is cleared on purpose.
const checkEditStatus = ({ suspendedAt, nextStatus }) => {
  if (suspendedAt && nextStatus === "active") {
    return fail(409, "Use reinstate to make a suspended rider active");
  }
  return null;
};

// Rule: one open attendance shift per rider.
const checkCheckIn = ({ openShift }) => {
  if (openShift) return fail(409, "You are already checked in");
  return null;
};

const checkCheckOut = ({ openShift }) => {
  if (!openShift) return fail(409, "You are not checked in");
  return null;
};

// SLA: time since the rider was assigned, while the parcel is still open. The default limits
// are in hours and can be changed with env vars (RIDER_PICKUP_SLA_HOURS, RIDER_DELIVERY_SLA_HOURS).
const DEFAULT_SLA_HOURS = { pickup: 3, delivery: 24 };

const slaLimits = (env = {}) => {
  const read = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  };
  return {
    pickup: read(env.RIDER_PICKUP_SLA_HOURS, DEFAULT_SLA_HOURS.pickup),
    delivery: read(env.RIDER_DELIVERY_SLA_HOURS, DEFAULT_SLA_HOURS.delivery),
  };
};

// Returns { stage, hours, limitHours } when the parcel has passed its limit, otherwise null.
// `in_review` is the pickup stage; in transit or waiting is the delivery stage.
// The pickup clock starts at assignment. The delivery clock starts at pickup (pickedUpAt), so a rider
// is not charged for the time the parcel waited for them to collect it. Without a pickup record,
// the delivery clock falls back to assignment.
const slaBreach = ({ parcelStatus, assignedAt, pickedUpAt = null, now = Date.now(), limits = DEFAULT_SLA_HOURS }) => {
  if (!assignedAt) return null;
  const status = normalizeParcelStatus(parcelStatus);
  if (TERMINAL_STATUSES.includes(status)) return null;
  const stage = status === "in_review" ? "pickup" : "delivery";
  const limitHours = limits[stage];
  const startedAt = stage === "pickup" ? assignedAt : pickedUpAt || assignedAt;
  const hours = (now - new Date(startedAt).getTime()) / 3600000;
  if (!(hours > limitHours)) return null;
  return { stage, hours: Math.round(hours * 10) / 10, limitHours };
};

// Per-rider numbers from delivery attempts. Each attempt is matched to the latest assignment of the
// same parcel that started before it, so a parcel moved between riders counts for the right rider.
// `attempts`: [{ orderId, outcome, collectedAmount, createdAt }]
// `assignments`: [{ orderId, assignedAt }] (this rider's assignments only)
const computeRiderMetrics = ({ attempts = [], assignments = [], limits = DEFAULT_SLA_HOURS }) => {
  let delivered = 0;
  let failed = 0;
  let onTime = 0;
  let collected = 0;
  let hoursTotal = 0;
  let hoursCount = 0;

  for (const attempt of attempts) {
    const at = new Date(attempt.createdAt).getTime();
    if (attempt.outcome === "failed") {
      failed += 1;
      continue;
    }
    if (attempt.outcome !== "delivered") continue;
    delivered += 1;
    collected += Number(attempt.collectedAmount) || 0;
    // The latest assignment that started before this attempt. Its clock starts at pickup when known.
    const current = assignments
      .filter((row) => Number(row.orderId) === Number(attempt.orderId))
      .filter((row) => new Date(row.assignedAt).getTime() <= at)
      .sort((a, b) => new Date(b.assignedAt) - new Date(a.assignedAt))[0];
    if (!current) continue;
    const started =
      current.pickedUpAt && new Date(current.pickedUpAt).getTime() <= at
        ? new Date(current.pickedUpAt).getTime()
        : new Date(current.assignedAt).getTime();
    const hours = (at - started) / 3600000;
    hoursTotal += hours;
    hoursCount += 1;
    if (hours <= limits.delivery) onTime += 1;
  }

  const attemptTotal = delivered + failed;
  const round = (value) => Math.round(value * 10) / 10;
  return {
    deliveredCount: delivered,
    failedCount: failed,
    successRate: attemptTotal ? round((delivered / attemptTotal) * 100) : null,
    onTimeRate: hoursCount ? round((onTime / hoursCount) * 100) : null,
    codCollected: Math.round(collected * 100) / 100,
    avgHoursToDeliver: hoursCount ? round(hoursTotal / hoursCount) : null,
  };
};

module.exports = {
  checkSuspend,
  checkReinstate,
  checkEditStatus,
  checkCheckIn,
  checkCheckOut,
  DEFAULT_SLA_HOURS,
  slaLimits,
  slaBreach,
  computeRiderMetrics,
  PARCEL_STATUSES,
  normalizeParcelStatus,
  TERMINAL_STATUSES,
  NEEDS_RIDER_STATUSES,
  MAX_DEPOSIT_AMOUNT,
  checkStatusChange,
  INACTIVE_ORDER_STATUSES,
  checkOrderState,
  checkRiderChange,
  checkDeposit,
  isDuplicateDeposit,
  checkRiderDelete,
  RIDER_SELF_STATUSES,
  checkRiderSelfStatus,
  checkRiderUser,
  rankRidersForArea,
};

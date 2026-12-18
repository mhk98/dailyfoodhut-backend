// Phase 4: suspension, attendance, SLA alerts and per-rider metrics.
// Rules live in riderRules.js (pure, tested). This file only loads data and writes rows.
const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const Rules = require("./riderRules");
const { recordRiderAudit } = require("./riderAudit");

const CLOSED_DB_VALUES = ["delivered", "returned", "failed"];

const throwIfRuleFails = (rule) => {
  if (rule) throw new ApiError(rule.statusCode, rule.message);
};

const openParcelsWhere = (riderId) => ({
  riderId,
  [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }],
});

const suspensionSnapshot = (rider) => ({
  status: rider.status,
  suspendedAt: rider.suspendedAt ?? null,
  suspendedReason: rider.suspendedReason ?? null,
});

// ── Suspension ──────────────────────────────────────────────

const suspendRider = async (id, reason, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const rider = await db.rider.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!rider) throw new ApiError(404, "Rider not found");
    const openParcels = await db.order.count({ where: openParcelsWhere(rider.Id), transaction });
    throwIfRuleFails(Rules.checkSuspend({ suspendedAt: rider.suspendedAt, reason, openParcels }));

    const before = suspensionSnapshot(rider);
    const cleanReason = String(reason).trim();
    await rider.update({ status: "inactive", suspendedAt: new Date(), suspendedReason: cleanReason }, { transaction });
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: rider.Id,
        action: "rider_suspended",
        before,
        after: suspensionSnapshot(rider),
        note: cleanReason,
      },
      { transaction },
    );
    return rider;
  });

const reinstateRider = async (id, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const rider = await db.rider.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!rider) throw new ApiError(404, "Rider not found");
    throwIfRuleFails(Rules.checkReinstate({ suspendedAt: rider.suspendedAt }));

    const before = suspensionSnapshot(rider);
    await rider.update({ status: "active", suspendedAt: null, suspendedReason: null }, { transaction });
    await recordRiderAudit(
      actor,
      { entityType: "rider", entityId: rider.Id, action: "rider_reinstated", before, after: suspensionSnapshot(rider) },
      { transaction },
    );
    return rider;
  });

// ── Attendance ──────────────────────────────────────────────

const openShiftOf = (riderId, transaction) =>
  db.riderAttendance.findOne({ where: { riderId, checkOutAt: null }, transaction });

const checkIn = async (rider) => {
  const openShift = await openShiftOf(rider.Id);
  throwIfRuleFails(Rules.checkCheckIn({ openShift }));
  return db.riderAttendance.create({ riderId: rider.Id, checkInAt: new Date() });
};

const checkOut = async (rider) => {
  const openShift = await openShiftOf(rider.Id);
  throwIfRuleFails(Rules.checkCheckOut({ openShift }));
  await openShift.update({ checkOutAt: new Date() });
  return openShift;
};

const currentShift = async (rider) => (await openShiftOf(rider.Id)) || null;

// Shifts that started inside [from, to).
const listShifts = (riderId, { from, to }) =>
  db.riderAttendance.findAll({
    where: { riderId, checkInAt: { [Op.gte]: from, [Op.lt]: to } },
    order: [["checkInAt", "DESC"]],
    limit: 200,
  });

// When each parcel was picked up: the parcel status changed to in_transit (audit trail).
// Returns Map<orderId, Date[]>, oldest first.
const pickupTimesFor = async (assignments = []) => {
  const orderIds = [...new Set(assignments.map((row) => String(row.orderId)))];
  if (!orderIds.length) return new Map();
  const rows = await db.riderAuditLog.findAll({
    where: { entityType: "parcel", entityId: orderIds, action: "parcel_status_changed" },
    attributes: ["entityId", "after", "createdAt"],
    order: [["createdAt", "ASC"]],
    raw: true,
  });
  const pickups = new Map();
  for (const row of rows) {
    const after = typeof row.after === "string" ? JSON.parse(row.after) : row.after;
    if (after?.parcelStatus !== "in_transit") continue;
    const key = Number(row.entityId);
    if (!pickups.has(key)) pickups.set(key, []);
    pickups.get(key).push(new Date(row.createdAt));
  }
  return pickups;
};

// The first pickup of this assignment: after it started and before it ended (or now). Null if none.
const pickupFor = (pickups, assignment, endAt = Date.now()) => {
  const start = new Date(assignment.assignedAt).getTime();
  const end = new Date(endAt).getTime();
  const found = (pickups.get(Number(assignment.orderId)) || []).find((time) => time.getTime() >= start && time.getTime() <= end);
  return found || null;
};

// ── SLA ────────────────────────────────────────────────────

// Open parcels whose current rider has passed the pickup or delivery limit since assignment.
const listLateParcels = async ({ now = Date.now(), limits = Rules.slaLimits(process.env) } = {}) => {
  const current = await db.riderAssignment.findAll({
    where: { unassignedAt: null },
    attributes: ["orderId", "riderId", "riderName", "assignedAt"],
    limit: 1000,
    raw: true,
  });
  if (!current.length) return [];
  const pickups = await pickupTimesFor(current);

  const orders = await db.order.findAll({
    where: {
      Id: current.map((row) => row.orderId),
      [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }],
    },
    attributes: ["Id", "orderId", "riderId", "parcelStatus", "customerArea", "customerDistrict"],
    raw: true,
  });
  const orderById = new Map(orders.map((order) => [Number(order.Id), order]));

  const late = [];
  for (const assignment of current) {
    const order = orderById.get(Number(assignment.orderId));
    // The parcel must still belong to the rider of this assignment row.
    if (!order || Number(order.riderId) !== Number(assignment.riderId)) continue;
    const breach = Rules.slaBreach({
      parcelStatus: order.parcelStatus,
      assignedAt: assignment.assignedAt,
      pickedUpAt: pickupFor(pickups, assignment, now),
      now,
      limits,
    });
    if (!breach) continue;
    late.push({
      orderId: order.Id,
      orderCode: order.orderId,
      riderId: assignment.riderId,
      riderName: assignment.riderName,
      parcelStatus: order.parcelStatus || "in_review",
      customerArea: order.customerArea,
      customerDistrict: order.customerDistrict,
      assignedAt: assignment.assignedAt,
      ...breach,
    });
  }
  return late.sort((a, b) => b.hours - a.hours);
};

// ── Metrics ────────────────────────────────────────────────

// Numbers for one rider over [from, to). Attempts are matched to this rider's assignments.
const riderMetrics = async (riderId, { from, to }) => {
  const attempts = await db.deliveryAttempt.findAll({
    where: { riderId, createdAt: { [Op.gte]: from, [Op.lt]: to } },
    attributes: ["orderId", "outcome", "collectedAmount", "createdAt"],
    raw: true,
  });
  const orderIds = [...new Set(attempts.map((row) => row.orderId))];
  const assignments = orderIds.length
    ? await db.riderAssignment.findAll({
        where: { riderId, orderId: orderIds },
        attributes: ["orderId", "assignedAt", "unassignedAt"],
        raw: true,
      })
    : [];
  const pickups = await pickupTimesFor(assignments);
  const withPickups = assignments.map((row) => ({
    ...row,
    pickedUpAt: pickupFor(pickups, row, row.unassignedAt || Date.now()),
  }));
  return {
    riderId,
    from,
    to,
    ...Rules.computeRiderMetrics({ attempts, assignments: withPickups, limits: Rules.slaLimits(process.env) }),
  };
};

module.exports = {
  suspendRider,
  reinstateRider,
  checkIn,
  checkOut,
  currentShift,
  listShifts,
  listLateParcels,
  riderMetrics,
};

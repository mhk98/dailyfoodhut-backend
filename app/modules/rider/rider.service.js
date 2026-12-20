const { Op } = require("sequelize");
const db = require("../../../models");
const { metaText } = require("../order/orderFilters");
const { parseVariantWeight } = require("../../../shared/productVariants");
const ApiError = require("../../../error/ApiError");
const { recordRiderAudit } = require("./riderAudit");
const Rules = require("./riderRules");
const Ledger = require("./ledgerService");
const DeliveryService = require("./deliveryService");

// Internal parcel flow for riders. Separate from courier sync (courierSync.worker.js).
const { PARCEL_STATUSES, TERMINAL_STATUSES } = Rules;

// Values stored before the status set was renamed. Read side only: they are shown
// and filtered under their new name, and any write stores the new value.
const LEGACY_STATUS = {
  pending_pickup: "in_review",
  picked_up: "waiting_for_delivery",
  failed: "returned",
};

// Every raw DB value that counts as each status (null = never set = in_review).
const DB_VALUES_BY_STATUS = {
  in_review: [null, "in_review", "pending_pickup"],
  in_transit: ["in_transit"],
  waiting_for_delivery: ["waiting_for_delivery", "picked_up"],
  delivered: ["delivered"],
  returned: ["returned", "failed"],
};

// Raw DB values that mean a parcel is closed (legacy "failed" counts as returned).
const CLOSED_DB_VALUES = ["delivered", "returned", "failed"];

const MAX_LIMIT = 200;
const RIDER_STATUSES = ["active", "inactive"];

const clean = (value) => String(value ?? "").trim();

const normalizeStatus = (value) => {
  if (!value) return "in_review";
  if (PARCEL_STATUSES.includes(value)) return value;
  return LEGACY_STATUS[value] || "in_review";
};

// Throws the ApiError that a rule result describes.
const throwIfRuleFails = (rule) => {
  if (rule) throw new ApiError(rule.statusCode, rule.message);
};

const riderSnapshot = (rider) => ({
  name: rider.name,
  phone: rider.phone,
  area: rider.area,
  vehicleType: rider.vehicleType,
  status: rider.status,
  note: rider.note,
  userId: rider.userId ?? null,
});

// ── Riders ───────────────────────────────────────────────────

const listRiders = async (query = {}) => {
  const where = {};
  if (query.status && RIDER_STATUSES.includes(query.status)) where.status = query.status;
  if (query.search) {
    const like = `%${clean(query.search)}%`;
    where[Op.or] = [{ name: { [Op.like]: like } }, { phone: { [Op.like]: like } }];
  }
  const riders = await db.rider.findAll({ where, order: [["name", "ASC"]] });
  const counts = await openCountsByRider(riders.map((rider) => rider.Id));
  return riders.map((rider) => ({ ...rider.toJSON(), openCount: counts.get(rider.Id) || 0 }));
};

// Open (not delivered or returned) parcels per rider, in one query.
const openCountsByRider = async (riderIds = []) => {
  if (!riderIds.length) return new Map();
  const rows = await db.order.findAll({
    attributes: ["riderId", [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "total"]],
    where: {
      riderId: riderIds,
      [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }],
    },
    group: ["riderId"],
    raw: true,
  });
  return new Map(rows.map((row) => [Number(row.riderId), Number(row.total) || 0]));
};

// Active riders ranked for a parcel's area (see riderRules.rankRidersForArea).
const suggestRiders = async (query = {}) => {
  const riders = await listRiders({ status: "active" });
  return Rules.rankRidersForArea(riders, query);
};

const validateRider = (payload = {}) => {
  const name = clean(payload.name);
  const phone = clean(payload.phone);
  if (!name) throw new ApiError(400, "Rider name is required");
  if (!phone) throw new ApiError(400, "Rider phone is required");
  const status = RIDER_STATUSES.includes(payload.status) ? payload.status : "active";
  return {
    name,
    phone,
    area: clean(payload.area) || null,
    vehicleType: clean(payload.vehicleType) || null,
    note: clean(payload.note) || null,
    status,
    userId: payload.userId ?? null,
  };
};

// A login can belong to one rider only, and must be an active user with the rider role.
const assertUserLinkable = async (userId, exceptId, transaction) => {
  if (!userId) return;
  const user = await db.user.findByPk(userId, { attributes: ["Id", "role", "status"], transaction });
  throwIfRuleFails(Rules.checkRiderUser(user ? user.get({ plain: true }) : null));
  const where = { userId };
  if (exceptId) where.Id = { [Op.ne]: exceptId };
  const linked = await db.rider.count({ where, transaction });
  if (linked > 0) throw new ApiError(409, "This user account is already linked to another rider");
};

// One active rider per phone number. Soft-deleted riders do not count (paranoid query).
const assertPhoneFree = async (phone, exceptId, transaction) => {
  const where = { phone };
  if (exceptId) where.Id = { [Op.ne]: exceptId };
  const taken = await db.rider.count({ where, transaction });
  if (taken > 0) throw new ApiError(409, "Another rider already uses this phone number");
};

const createRider = async (payload, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const data = validateRider(payload);
    await assertPhoneFree(data.phone, null, transaction);
    await assertUserLinkable(data.userId, null, transaction);
    const rider = await db.rider.create(data, { transaction });
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: rider.Id,
        action: "rider_created",
        after: riderSnapshot(rider),
      },
      { transaction },
    );
    return rider;
  });

const updateRider = async (id, payload, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const rider = await db.rider.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!rider) throw new ApiError(404, "Rider not found");
    const before = riderSnapshot(rider);
    const data = validateRider({ ...rider.toJSON(), ...payload });
    throwIfRuleFails(Rules.checkEditStatus({ suspendedAt: rider.suspendedAt, nextStatus: data.status }));
    await assertPhoneFree(data.phone, rider.Id, transaction);
    await assertUserLinkable(data.userId, rider.Id, transaction);
    await rider.update(data, { transaction });
    const after = riderSnapshot(rider);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      await recordRiderAudit(
        actor,
        { entityType: "rider", entityId: rider.Id, action: "rider_updated", before, after },
        { transaction },
      );
    }
    return rider;
  });

// COD still owed by a rider, from the ledger. Runs inside a transaction.
const riderBalance = (riderId, transaction) => Ledger.riderBalance(riderId, transaction);

const openParcelCount = (riderId, transaction) =>
  db.order.count({
    where: {
      riderId,
      [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }],
    },
    transaction,
  });

const deleteRider = async (id, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const rider = await db.rider.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!rider) throw new ApiError(404, "Rider not found");

    // Sequential: queries inside one transaction share a connection.
    const openParcels = await openParcelCount(rider.Id, transaction);
    const balance = await riderBalance(rider.Id, transaction);
    throwIfRuleFails(Rules.checkRiderDelete({ openParcels, balance }));

    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: rider.Id,
        action: "rider_deleted",
        before: riderSnapshot(rider),
      },
      { transaction },
    );
    await rider.destroy({ transaction });
    // Delivered parcels keep riderId and riderName: they are the history of past COD.
    return { Id: rider.Id };
  });

// ── Parcels ──────────────────────────────────────────────────

// The order's note is JSON text: items (name, variant, qty) and paymentStatus live there.
const parseOrderNote = (note) => {
  if (note && typeof note === "object") return note;
  try {
    const value = JSON.parse(note || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
};

// Item summary, total weight in kg (from weight variants, null if none), and payment status for one parcel row.
const parcelDetails = (row) => {
  const meta = parseOrderNote(row.note);
  const items = Array.isArray(meta.items) ? meta.items : [];
  const itemSummary =
    items.map((item) => `${item.name}${item.variant ? ` (${item.variant})` : ""} x${item.qty || 1}`).join(", ") ||
    row.productName ||
    "";
  let grams = 0;
  let hasWeight = false;
  items.forEach((item) => {
    const weight = parseVariantWeight(item.options || { variant: item.variant });
    if (!weight) return;
    hasWeight = true;
    grams += (weight.unit === "kg" ? weight.amount * 1000 : weight.amount) * (Number(item.qty) || 1);
  });
  return {
    itemSummary,
    weightKg: hasWeight ? Math.round(grams) / 1000 : null,
    paymentStatus: String(meta.paymentStatus || "pending").toLowerCase(),
  };
};

const listParcels = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || 50));

  const where = {};
  if (query.riderId === "unassigned") {
    where.riderId = null;
  } else if (query.riderId) {
    const riderId = Number(query.riderId);
    if (!Number.isInteger(riderId) || riderId <= 0) {
      throw new ApiError(400, "Invalid rider id");
    }
    where.riderId = riderId;
  }
  if (query.parcelStatus && PARCEL_STATUSES.includes(query.parcelStatus)) {
    where.parcelStatus = { [Op.in]: DB_VALUES_BY_STATUS[query.parcelStatus] };
  }
  if (query.paymentStatus) {
    // Payment status lives in the order's JSON note; a missing value counts as "pending", as in the order list.
    where[Op.and] = [
      db.sequelize.literal(
        `LOWER(TRIM(COALESCE(${metaText("$.paymentStatus")}, 'pending'))) = ${db.sequelize.escape(String(query.paymentStatus).toLowerCase())}`
      ),
    ];
  }
  if (query.search) {
    const like = `%${clean(query.search)}%`;
    where[Op.or] = [
      { orderId: { [Op.like]: like } },
      { customerName: { [Op.like]: like } },
      { customerPhone: { [Op.like]: like } },
    ];
  }

  const { rows, count } = await db.order.findAndCountAll({
    where,
    attributes: [
      "Id",
      "orderId",
      "customerName",
      "customerPhone",
      "customerArea",
      "customerDistrict",
      "productName",
      "quantity",
      "totalBill",
      "advance",
      "note",
      "status",
      "parcelStatus",
      "parcelStatusAt",
      "riderId",
      "riderName",
      "riderAssignedAt",
      "createdAt",
    ],
    order: [["Id", "DESC"]],
    limit,
    offset: (page - 1) * limit,
  });

  // Counts per status for the summary cards (legacy values folded into their new status).
  // Quantity and amount are summed per status too, for the summary cards.
  const grouped = await db.order.findAll({
    attributes: [
      "parcelStatus",
      [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "total"],
      [db.sequelize.fn("SUM", db.sequelize.col("quantity")), "quantity"],
      [db.sequelize.fn("SUM", db.sequelize.col("totalBill")), "amount"],
    ],
    group: ["parcelStatus"],
    raw: true,
  });
  const counts = Object.fromEntries(PARCEL_STATUSES.map((s) => [s, 0]));
  const totals = Object.fromEntries(PARCEL_STATUSES.map((s) => [s, { quantity: 0, amount: 0 }]));
  grouped.forEach((row) => {
    const status = normalizeStatus(row.parcelStatus);
    counts[status] += Number(row.total) || 0;
    totals[status].quantity += Number(row.quantity) || 0;
    totals[status].amount += Number(row.amount) || 0;
  });

  return {
    data: rows.map((row) => {
      const json = row.toJSON();
      return { ...json, ...parcelDetails(json), parcelStatus: normalizeStatus(json.parcelStatus) };
    }),
    meta: { page, limit, total: count, counts, totals },
  };
};

const assignRider = async (orderId, riderId, actor, { note } = {}) =>
  db.sequelize.transaction(async (transaction) => {
    const order = await db.order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) throw new ApiError(404, "Order not found");

    const fromRiderId = order.riderId;
    const fromRiderName = order.riderName;
    const isUnassign = riderId === null || riderId === undefined || riderId === "";
    throwIfRuleFails(
      Rules.checkOrderState({ orderStatus: order.status, action: isUnassign ? "unassign" : "assign" }),
    );

    let target = null;
    if (!isUnassign) {
      target = await db.rider.findByPk(Number(riderId), { transaction });
      if (!target || target.status !== "active") throw new ApiError(400, "Active rider not found");
    }

    const parcelStatus = normalizeStatus(order.parcelStatus);
    throwIfRuleFails(
      Rules.checkRiderChange({
        parcelStatus,
        fromRiderId,
        toRiderId: target ? target.Id : null,
      }),
    );

    // A parcel already in transit or waiting cannot lose its rider without a status change first.
    if (isUnassign && Rules.NEEDS_RIDER_STATUSES.includes(parcelStatus)) {
      throw new ApiError(409, "Change this parcel's status before removing its rider");
    }

    if (Number(fromRiderId || 0) === Number(target?.Id || 0)) {
      return order; // Same rider again: nothing to record.
    }

    if (isUnassign) {
      await order.update(
        { riderId: null, riderName: null, riderAssignedAt: null },
        { transaction },
      );
    } else {
      await order.update(
        {
          riderId: target.Id,
          riderName: target.name,
          riderAssignedAt: new Date(),
          parcelStatus,
          parcelStatusAt: order.parcelStatusAt || new Date(),
        },
        { transaction },
      );
    }

    // Assignment history: close the open row (if any), then open one for the new rider.
    const now = new Date();
    await db.riderAssignment.update(
      {
        unassignedAt: now,
        unassignedById: actor?.id ?? null,
        unassignedByName: actor?.name ?? null,
      },
      { where: { orderId: order.Id, unassignedAt: null }, transaction },
    );
    if (!isUnassign) {
      await db.riderAssignment.create(
        {
          orderId: order.Id,
          riderId: target.Id,
          riderName: target.name,
          assignedById: actor?.id ?? null,
          assignedByName: actor?.name ?? null,
          assignedAt: now,
          note: clean(note) || null,
        },
        { transaction },
      );
    }

    const action = isUnassign
      ? "parcel_unassigned"
      : fromRiderId
        ? "parcel_reassigned"
        : "parcel_assigned";
    await recordRiderAudit(
      actor,
      {
        entityType: "parcel",
        entityId: order.Id,
        action,
        before: { riderId: fromRiderId ?? null, riderName: fromRiderName ?? null },
        after: { riderId: target?.Id ?? null, riderName: target?.name ?? null },
        note: clean(note) || null,
      },
      { transaction },
    );
    return order;
  });

const updateParcelStatus = async (
  orderId,
  parcelStatus,
  actor,
  { reason, canReopen = false, canOverride = false } = {},
) => {
  if (!PARCEL_STATUSES.includes(parcelStatus)) throw new ApiError(400, "Invalid parcel status");

  return db.sequelize.transaction(async (transaction) => {
    const order = await db.order.findByPk(orderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!order) throw new ApiError(404, "Order not found");
    throwIfRuleFails(Rules.checkOrderState({ orderStatus: order.status, action: "status" }));

    const from = normalizeStatus(order.parcelStatus);
    const rule = Rules.checkStatusChange({
      from,
      to: parcelStatus,
      riderId: order.riderId,
      reason,
      canReopen,
    });
    if (rule?.noop) return order;
    throwIfRuleFails(rule);

    // Marking delivered by hand skips the OTP/photo proof, so it needs an override and a reason.
    if (parcelStatus === "delivered") {
      if (!canOverride) {
        throw new ApiError(403, "Delivery needs an OTP or photo from the rider; only rider managers can override");
      }
      if (String(reason || "").trim().length < 3) {
        throw new ApiError(422, "A reason of at least 3 characters is required to override delivery");
      }
      await DeliveryService.overrideDelivered({ order, reason: clean(reason), actor, transaction });
    }

    // Reopening a delivered parcel cancels its COD, so the rider no longer owes it.
    if (from === "delivered" && parcelStatus !== "delivered") {
      await Ledger.reverseCollected({ orderId: order.Id, reason: clean(reason), actor, transaction });
    }

    await order.update({ parcelStatus, parcelStatusAt: new Date() }, { transaction });
    await recordRiderAudit(
      actor,
      {
        entityType: "parcel",
        entityId: order.Id,
        action: TERMINAL_STATUSES.includes(from) ? "parcel_reopened" : "parcel_status_changed",
        before: { parcelStatus: from },
        after: { parcelStatus },
        note: clean(reason) || null,
      },
      { transaction },
    );
    return order;
  });
};

// Every rider a parcel has had, newest first. The row with unassignedAt = null is current.
const listAssignmentHistory = async (orderId) => {
  const order = await db.order.findByPk(orderId, { attributes: ["Id"] });
  if (!order) throw new ApiError(404, "Order not found");
  return db.riderAssignment.findAll({
    where: { orderId: order.Id },
    order: [["assignedAt", "DESC"], ["Id", "DESC"]],
  });
};

// ── Collection payment (COD) ─────────────────────────────────

// Per-rider COD from the ledger. deliveredCount counts delivered parcels still on the rider.
const getCollections = async () => {
  const riders = await db.rider.findAll({ order: [["name", "ASC"]] });
  const ledger = await Ledger.ledgerTotals();
  const deliveredCounts = await db.order.findAll({
    where: { riderId: { [Op.ne]: null }, parcelStatus: "delivered" },
    attributes: ["riderId", [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "total"]],
    group: ["riderId"],
    raw: true,
  });
  const delivered = new Map(deliveredCounts.map((row) => [row.riderId, Number(row.total) || 0]));

  const rows = riders.map((rider) => {
    const t = ledger.get(rider.Id) || { balance: 0, codDue: 0, deposited: 0 };
    return {
      riderId: rider.Id,
      name: rider.name,
      phone: rider.phone,
      status: rider.status,
      deliveredCount: delivered.get(rider.Id) || 0,
      codDue: t.codDue,
      deposited: t.deposited,
      balance: t.balance,
    };
  });

  const totals = rows.reduce(
    (sum, row) => ({
      codDue: sum.codDue + row.codDue,
      deposited: sum.deposited + row.deposited,
      balance: sum.balance + row.balance,
    }),
    { codDue: 0, deposited: 0, balance: 0 },
  );

  return { rows, totals };
};

const addDeposit = async (riderId, payload = {}, actor) =>
  db.sequelize.transaction(async (transaction) => {
    // Row lock: two deposits for the same rider run one after the other, so each sees
    // the balance the previous one left.
    const rider = await db.rider.findByPk(riderId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!rider) throw new ApiError(404, "Rider not found");

    const amount = Math.round(Number(payload.amount) * 100) / 100;
    const balance = await riderBalance(rider.Id, transaction);
    throwIfRuleFails(Rules.checkDeposit({ amount, balance }));

    const recent = await db.riderDeposit.findAll({
      where: {
        riderId: rider.Id,
        createdAt: { [Op.gte]: new Date(Date.now() - Rules.DUPLICATE_DEPOSIT_WINDOW_MS) },
      },
      attributes: ["amount", "createdAt"],
      raw: true,
      transaction,
    });
    if (Rules.isDuplicateDeposit({ amount, recent })) {
      throw new ApiError(409, "The same deposit was just recorded; wait a minute before retrying");
    }

    const deposit = await db.riderDeposit.create(
      {
        riderId: rider.Id,
        amount,
        note: clean(payload.note) || null,
      },
      { transaction },
    );
    await Ledger.postHandedOver({
      riderId: rider.Id,
      depositId: deposit.Id,
      amount,
      actor,
      note: clean(payload.note) || null,
      transaction,
    });
    await recordRiderAudit(
      actor,
      {
        entityType: "deposit",
        entityId: deposit.Id,
        action: "deposit_recorded",
        before: { riderId: rider.Id, balance },
        after: { riderId: rider.Id, amount, balance: balance - amount },
        note: clean(payload.note) || null,
      },
      { transaction },
    );
    return deposit;
  });

// ── Bulk actions ─────────────────────────────────────────────
// Each parcel runs in its own transaction, exactly like a single change. One bad parcel
// does not stop the others: the result lists what failed and why.

const runEach = async (orderIds, change) => {
  const failed = [];
  let updated = 0;
  for (const orderId of orderIds) {
    try {
      await change(orderId);
      updated += 1;
    } catch (error) {
      failed.push({ orderId, message: error.message || "Change failed" });
    }
  }
  return { updated, failed };
};

const bulkAssign = (orderIds, riderId, actor, { note } = {}) =>
  runEach(orderIds, (orderId) => assignRider(orderId, riderId, actor, { note }));

const bulkStatus = (orderIds, parcelStatus, actor, options = {}) =>
  runEach(orderIds, (orderId) => updateParcelStatus(orderId, parcelStatus, actor, options));

module.exports = {
  PARCEL_STATUSES,
  listRiders,
  createRider,
  updateRider,
  deleteRider,
  listParcels,
  assignRider,
  updateParcelStatus,
  getCollections,
  addDeposit,
  listAssignmentHistory,
  bulkAssign,
  bulkStatus,
  suggestRiders,
};

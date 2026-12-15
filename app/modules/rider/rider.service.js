const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");

// Internal parcel flow for riders. Separate from courier sync (courierSync.worker.js).
const PARCEL_STATUSES = [
  "in_review",
  "in_transit",
  "waiting_for_delivery",
  "delivered",
  "returned",
];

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

const MAX_LIMIT = 200;
const RIDER_STATUSES = ["active", "inactive"];

const clean = (value) => String(value ?? "").trim();

const normalizeStatus = (value) => {
  if (!value) return "in_review";
  if (PARCEL_STATUSES.includes(value)) return value;
  return LEGACY_STATUS[value] || "in_review";
};

// ── Riders ───────────────────────────────────────────────────

const listRiders = async (query = {}) => {
  const where = {};
  if (query.status && RIDER_STATUSES.includes(query.status)) where.status = query.status;
  if (query.search) {
    const like = `%${clean(query.search)}%`;
    where[Op.or] = [{ name: { [Op.like]: like } }, { phone: { [Op.like]: like } }];
  }
  return db.rider.findAll({ where, order: [["name", "ASC"]] });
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
  };
};

const createRider = async (payload) => db.rider.create(validateRider(payload));

const updateRider = async (id, payload) => {
  const rider = await db.rider.findByPk(id);
  if (!rider) throw new ApiError(404, "Rider not found");
  await rider.update(validateRider({ ...rider.toJSON(), ...payload }));
  return rider;
};

const deleteRider = async (id) => {
  const rider = await db.rider.findByPk(id);
  if (!rider) throw new ApiError(404, "Rider not found");
  await rider.destroy();
  // Parcels keep their history; they just lose the rider link.
  await db.order.update({ riderId: null, riderName: null }, { where: { riderId: rider.Id } });
  return { Id: rider.Id };
};

// ── Parcels ──────────────────────────────────────────────────

const listParcels = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || 50));

  const where = {};
  if (query.riderId === "unassigned") {
    where.riderId = null;
  } else if (query.riderId) {
    where.riderId = Number(query.riderId);
  }
  if (query.parcelStatus && PARCEL_STATUSES.includes(query.parcelStatus)) {
    where.parcelStatus = { [Op.in]: DB_VALUES_BY_STATUS[query.parcelStatus] };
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
      "totalBill",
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
  const grouped = await db.order.findAll({
    attributes: ["parcelStatus", [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "total"]],
    group: ["parcelStatus"],
    raw: true,
  });
  const counts = Object.fromEntries(PARCEL_STATUSES.map((s) => [s, 0]));
  grouped.forEach((row) => {
    counts[normalizeStatus(row.parcelStatus)] += Number(row.total) || 0;
  });

  return {
    data: rows.map((row) => ({ ...row.toJSON(), parcelStatus: normalizeStatus(row.parcelStatus) })),
    meta: { page, limit, total: count, counts },
  };
};

const assignRider = async (orderId, riderId) => {
  const order = await db.order.findByPk(orderId);
  if (!order) throw new ApiError(404, "Order not found");

  if (riderId === null || riderId === undefined || riderId === "") {
    await order.update({ riderId: null, riderName: null, riderAssignedAt: null });
    return order;
  }

  const rider = await db.rider.findByPk(Number(riderId));
  if (!rider || rider.status !== "active") throw new ApiError(400, "Active rider not found");

  await order.update({
    riderId: rider.Id,
    riderName: rider.name,
    riderAssignedAt: new Date(),
    parcelStatus: normalizeStatus(order.parcelStatus),
    parcelStatusAt: order.parcelStatusAt || new Date(),
  });
  return order;
};

const updateParcelStatus = async (orderId, parcelStatus) => {
  if (!PARCEL_STATUSES.includes(parcelStatus)) throw new ApiError(400, "Invalid parcel status");
  const order = await db.order.findByPk(orderId);
  if (!order) throw new ApiError(404, "Order not found");
  await order.update({ parcelStatus, parcelStatusAt: new Date() });
  return order;
};

// ── Collection payment (COD) ─────────────────────────────────

// COD a rider must hand over for one delivered parcel: the order total minus what the
// customer already paid (advance). Fully prepaid orders therefore come to zero.
const codDueOf = (order) =>
  Math.max(0, (Number(order.totalBill) || 0) - (Number(order.advance) || 0));

const getCollections = async () => {
  const riders = await db.rider.findAll({ order: [["name", "ASC"]] });

  const delivered = await db.order.findAll({
    where: { riderId: { [Op.ne]: null }, parcelStatus: "delivered" },
    attributes: ["riderId", "totalBill", "advance"],
    raw: true,
  });
  const due = new Map();
  delivered.forEach((order) => {
    const entry = due.get(order.riderId) || { count: 0, amount: 0 };
    entry.count += 1;
    entry.amount += codDueOf(order);
    due.set(order.riderId, entry);
  });

  const deposits = await db.riderDeposit.findAll({
    attributes: ["riderId", [db.sequelize.fn("SUM", db.sequelize.col("amount")), "total"]],
    group: ["riderId"],
    raw: true,
  });
  const deposited = new Map(deposits.map((row) => [row.riderId, Number(row.total) || 0]));

  const rows = riders.map((rider) => {
    const d = due.get(rider.Id) || { count: 0, amount: 0 };
    const paid = deposited.get(rider.Id) || 0;
    return {
      riderId: rider.Id,
      name: rider.name,
      phone: rider.phone,
      status: rider.status,
      deliveredCount: d.count,
      codDue: d.amount,
      deposited: paid,
      balance: d.amount - paid,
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

const addDeposit = async (riderId, payload = {}) => {
  const rider = await db.rider.findByPk(riderId);
  if (!rider) throw new ApiError(404, "Rider not found");
  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, "Amount must be greater than 0");
  return db.riderDeposit.create({
    riderId: rider.Id,
    amount: Math.round(amount * 100) / 100,
    note: clean(payload.note) || null,
  });
};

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
};

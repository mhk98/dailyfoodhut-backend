// COD ledger, adjustments, settlement batches and COD reports.
// The ledger is append-only: rows are never edited, except settlementId which links a row
// to the batch that settled it.

const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const { recordRiderAudit } = require("./riderAudit");
const Rules = require("./deliveryRules");

const DAY_MS = 24 * 60 * 60 * 1000;
const money = (value) => Math.round(Number(value || 0) * 100) / 100;

const throwIfFails = (rule) => {
  if (rule) throw new ApiError(rule.statusCode, rule.message);
};

// Cash owed for a delivered parcel: order total minus the advance already paid.
const codDueOf = (order) =>
  Math.max(0, money(Number(order.totalBill) || 0) - money(Number(order.advance) || 0));

// ── Posting ──────────────────────────────────────────────────

const postCollected = ({ riderId, orderId, amount, actor, transaction }) => {
  if (!(amount > 0)) return null; // prepaid parcel: nothing is owed, so no row
  return db.codLedger.create(
    {
      riderId,
      orderId,
      type: "collected",
      amount: money(amount),
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
    },
    { transaction },
  );
};

// Cancels every collected row of an order with a negative copy. Rows already reversed are skipped.
const reverseCollected = async ({ orderId, reason, actor, transaction }) => {
  const originals = await db.codLedger.findAll({
    where: { orderId, type: "collected", reversesId: null },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const reversals = [];
  for (const original of originals) {
    const alreadyReversed = await db.codLedger.count({
      where: { reversesId: original.Id },
      transaction,
    });
    throwIfFails(Rules.checkReversible({ original, alreadyReversed: alreadyReversed > 0 }));
    reversals.push(
      await db.codLedger.create(
        {
          riderId: original.riderId,
          orderId,
          type: "collected",
          amount: -money(original.amount),
          reversesId: original.Id,
          reason: String(reason || "").trim() || null,
          actorId: actor?.id ?? null,
          actorName: actor?.name ?? null,
        },
        { transaction },
      ),
    );
  }
  return reversals;
};

const postHandedOver = ({ riderId, depositId, amount, actor, note, transaction }) =>
  db.codLedger.create(
    {
      riderId,
      type: "handed_over",
      amount: -money(amount),
      depositId,
      reason: note || null,
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
    },
    { transaction },
  );

// ── Balances ─────────────────────────────────────────────────

// Per-rider totals from the ledger: balance (owed), codDue (collected, net of reversals),
// deposited (handed over). Pass riderIds to limit the query.
const ledgerTotals = async ({ riderIds, transaction } = {}) => {
  const where = riderIds ? { riderId: { [Op.in]: riderIds } } : {};
  const rows = await db.codLedger.findAll({
    where,
    attributes: ["riderId", "type", [db.sequelize.fn("SUM", db.sequelize.col("amount")), "total"]],
    group: ["riderId", "type"],
    raw: true,
    transaction,
  });
  const byRider = new Map();
  for (const row of rows) {
    const entry = byRider.get(row.riderId) || { balance: 0, codDue: 0, deposited: 0 };
    const total = money(row.total);
    entry.balance += total;
    if (row.type === "collected") entry.codDue += total;
    if (row.type === "handed_over") entry.deposited += -total;
    byRider.set(row.riderId, entry);
  }
  return byRider;
};

const riderBalance = async (riderId, transaction) => {
  const totals = await ledgerTotals({ riderIds: [riderId], transaction });
  return money(totals.get(riderId)?.balance || 0);
};

// ── Adjustments ──────────────────────────────────────────────

const createAdjustment = async (riderId, { amount, reason }, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const rider = await db.rider.findByPk(riderId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!rider) throw new ApiError(404, "Rider not found");
    const value = money(amount);
    throwIfFails(Rules.checkAdjustment({ amount: value, reason }));
    const row = await db.codLedger.create(
      {
        riderId: rider.Id,
        type: "adjusted",
        amount: value,
        reason: String(reason).trim(),
        actorId: actor?.id ?? null,
        actorName: actor?.name ?? null,
      },
      { transaction },
    );
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: rider.Id,
        action: "cod_adjusted",
        after: { amount: value, ledgerId: row.Id },
        note: String(reason).trim(),
      },
      { transaction },
    );
    return row;
  });

const listLedger = async (riderId, { limit = 100, offset = 0 } = {}) =>
  db.codLedger.findAndCountAll({
    where: { riderId },
    order: [["createdAt", "DESC"], ["Id", "DESC"]],
    limit: Math.min(200, limit),
    offset,
  });

// ── Settlement batches ───────────────────────────────────────

const unsettledRows = (riderId, transaction) =>
  db.codLedger.findAll({
    where: { riderId, settlementId: null },
    attributes: ["Id", "amount"],
    raw: true,
    transaction,
  });

const createSettlement = async (riderId, { note } = {}, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const rider = await db.rider.findByPk(riderId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!rider) throw new ApiError(404, "Rider not found");

    const open = await db.codSettlement.count({
      where: { riderId: rider.Id, status: "open" },
      transaction,
    });
    if (open > 0) throw new ApiError(409, "This rider already has an open settlement");

    const rows = await unsettledRows(rider.Id, transaction);
    if (rows.length === 0) throw new ApiError(409, "Nothing to settle for this rider");
    const expected = money(rows.reduce((sum, row) => sum + Number(row.amount), 0));

    const batch = await db.codSettlement.create(
      {
        riderId: rider.Id,
        status: "open",
        expectedAmount: expected,
        rowCount: rows.length,
        note: String(note || "").trim() || null,
        createdById: actor?.id ?? null,
        createdByName: actor?.name ?? null,
      },
      { transaction },
    );
    await db.codLedger.update(
      { settlementId: batch.Id },
      { where: { Id: rows.map((row) => row.Id) }, transaction },
    );
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: rider.Id,
        action: "settlement_opened",
        after: { settlementId: batch.Id, expectedAmount: expected, rowCount: rows.length },
      },
      { transaction },
    );
    return batch;
  });

const loadBatch = (id, transaction) =>
  db.codSettlement.findByPk(id, { transaction, lock: transaction?.LOCK?.UPDATE });

const verifySettlement = async (id, { receivedAmount }, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const batch = await loadBatch(id, transaction);
    throwIfFails(
      Rules.checkSettlementVerify({
        batch,
        verifierId: actor?.id,
        receivedAmount,
      }),
    );
    await batch.update(
      {
        status: "verified",
        receivedAmount: money(receivedAmount),
        verifiedById: actor?.id ?? null,
        verifiedByName: actor?.name ?? null,
        verifiedAt: new Date(),
      },
      { transaction },
    );
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: batch.riderId,
        action: "settlement_verified",
        after: { settlementId: batch.Id, receivedAmount: money(receivedAmount) },
      },
      { transaction },
    );
    return batch;
  });

const closeSettlement = async (id, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const batch = await loadBatch(id, transaction);
    throwIfFails(Rules.checkSettlementClose({ batch }));
    await batch.update({ status: "closed", closedById: actor?.id ?? null, closedAt: new Date() }, { transaction });
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: batch.riderId,
        action: "settlement_closed",
        after: { settlementId: batch.Id },
      },
      { transaction },
    );
    return batch;
  });

// Cancelling frees the rows so the next batch can include them.
const cancelSettlement = async (id, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const batch = await loadBatch(id, transaction);
    throwIfFails(Rules.checkSettlementCancel({ batch }));
    await db.codLedger.update(
      { settlementId: null },
      { where: { settlementId: batch.Id }, transaction },
    );
    await batch.update({ status: "cancelled" }, { transaction });
    await recordRiderAudit(
      actor,
      {
        entityType: "rider",
        entityId: batch.riderId,
        action: "settlement_cancelled",
        after: { settlementId: batch.Id },
      },
      { transaction },
    );
    return batch;
  });

const listSettlements = async ({ riderId, status, limit = 50, offset = 0 } = {}) => {
  const where = {};
  if (riderId) where.riderId = riderId;
  if (status) where.status = status;
  return db.codSettlement.findAndCountAll({
    where,
    order: [["Id", "DESC"]],
    limit: Math.min(200, limit),
    offset,
  });
};

const getSettlement = async (id) => {
  const batch = await db.codSettlement.findByPk(id);
  if (!batch) throw new ApiError(404, "Settlement not found");
  const entries = await db.codLedger.findAll({
    where: { settlementId: batch.Id },
    order: [["Id", "ASC"]],
  });
  return { batch, entries };
};

// ── Reports ──────────────────────────────────────────────────

// Dhaka is UTC+6 with no daylight saving, so a day is fixed.
const dayRange = (date) => {
  const start = new Date(`${date}T00:00:00+06:00`);
  if (Number.isNaN(start.getTime())) throw new ApiError(400, "date must be YYYY-MM-DD");
  return { start, end: new Date(start.getTime() + DAY_MS) };
};

const dailyReport = async ({ date }) => {
  const { start, end } = dayRange(date);
  const attempts = await db.deliveryAttempt.findAll({
    where: { createdAt: { [Op.gte]: start, [Op.lt]: end } },
    attributes: ["riderId", "outcome", "reasonCode", "collectedAmount"],
    raw: true,
  });
  const totals = { delivered: 0, failed: 0, collected: 0 };
  const byRider = new Map();
  for (const row of attempts) {
    const entry = byRider.get(row.riderId) || { riderId: row.riderId, delivered: 0, failed: 0, collected: 0 };
    if (row.outcome === "delivered") {
      totals.delivered += 1;
      entry.delivered += 1;
      totals.collected = money(totals.collected + Number(row.collectedAmount));
      entry.collected = money(entry.collected + Number(row.collectedAmount));
    } else {
      totals.failed += 1;
      entry.failed += 1;
    }
    byRider.set(row.riderId, entry);
  }
  return { date, totals, riders: [...byRider.values()] };
};

const codAgingReport = async ({ now = Date.now() } = {}) => {
  const rows = await db.codLedger.findAll({
    where: { settlementId: null },
    attributes: ["riderId", "amount", "createdAt"],
    raw: true,
  });
  const buckets = Object.fromEntries(Rules.AGING_BUCKETS.map((b) => [b.key, 0]));
  const byRider = new Map();
  for (const row of rows) {
    const key = Rules.agingBucketOf(row.createdAt, now);
    buckets[key] = money(buckets[key] + Number(row.amount));
    const entry = byRider.get(row.riderId) || { riderId: row.riderId, balance: 0, buckets: Object.fromEntries(Rules.AGING_BUCKETS.map((b) => [b.key, 0])) };
    entry.balance = money(entry.balance + Number(row.amount));
    entry.buckets[key] = money(entry.buckets[key] + Number(row.amount));
    byRider.set(row.riderId, entry);
  }
  const total = money(Object.values(buckets).reduce((sum, value) => sum + value, 0));
  return {
    buckets: Rules.AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: buckets[b.key] })),
    total,
    riders: [...byRider.values()].filter((r) => Math.abs(r.balance) > 0.005),
  };
};

const failedReasonReport = async ({ from, to }) => {
  const where = { outcome: "failed" };
  if (from || to) {
    where.createdAt = {};
    if (from) where.createdAt[Op.gte] = dayRange(from).start;
    if (to) where.createdAt[Op.lt] = dayRange(to).end;
  }
  const rows = await db.deliveryAttempt.findAll({
    where,
    attributes: ["reasonCode", [db.sequelize.fn("COUNT", db.sequelize.col("Id")), "total"]],
    group: ["reasonCode"],
    raw: true,
  });
  const reasons = rows.map((row) => ({
    reasonCode: row.reasonCode || "unknown",
    label: Rules.FAILED_REASONS[row.reasonCode] || "Unknown",
    total: Number(row.total) || 0,
  }));
  reasons.sort((a, b) => b.total - a.total);
  return { reasons, total: reasons.reduce((sum, r) => sum + r.total, 0) };
};

module.exports = {
  codDueOf,
  money,
  postCollected,
  reverseCollected,
  postHandedOver,
  ledgerTotals,
  riderBalance,
  createAdjustment,
  listLedger,
  createSettlement,
  verifySettlement,
  closeSettlement,
  cancelSettlement,
  listSettlements,
  getSettlement,
  dailyReport,
  codAgingReport,
  failedReasonReport,
};

// Phase 4b: workforce settings, payroll runs, claims, scheduled summary emails and route planning.
// The rules are in workforceRules.js (pure). This file loads and stores the data.
const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const Rules = require("./workforceRules");
const RiderRules = require("./riderRules");
const Geocode = require("./geocode.service");
const { recordRiderAudit } = require("./riderAudit");
const sendEmail = require("../../middlewares/sendEmail");

const CONFIG_TYPE = "rider_workforce";
const DAY_MS = 24 * 3600 * 1000;
const CLOSED_DB_VALUES = ["delivered", "returned", "failed"];

const throwIfRuleFails = (rule) => {
  if (rule) throw new ApiError(rule.statusCode, rule.message);
};

// ── Settings ─────────────────────────────────────────────────

const getConfig = async () => {
  const row = await db.siteSetting.findOne({ where: { settingType: CONFIG_TYPE } });
  let stored = row?.data || {};
  if (typeof stored === "string") {
    try {
      stored = JSON.parse(stored);
    } catch {
      stored = {};
    }
  }
  return Rules.normalizeConfig(stored);
};

// Saves the whole settings object. The report timestamp is set by the system, not the form.
const saveConfig = async (input, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const current = await getConfig();
    const next = Rules.normalizeConfig({ ...current, ...input });
    next.reports.lastSentAt = current.reports.lastSentAt;
    const errors = Rules.validateConfig(next);
    if (errors.length) throw new ApiError(422, errors.join("; "));

    const row = await db.siteSetting.findOne({ where: { settingType: CONFIG_TYPE }, transaction });
    if (row) await row.update({ data: next }, { transaction });
    else await db.siteSetting.create({ settingType: CONFIG_TYPE, data: next }, { transaction });

    await recordRiderAudit(
      actor,
      { entityType: "workforce_config", entityId: CONFIG_TYPE, action: "config_updated", before: current, after: next },
      { transaction },
    );
    return next;
  });

// ── Payroll ──────────────────────────────────────────────────

// One payroll run for [from, to). Riders with no attempts and no shifts in the period get no line.
const createPayrollRun = async ({ from, to }, actor) => {
  const config = await getConfig();

  const attempts = await db.deliveryAttempt.findAll({
    where: { createdAt: { [Op.gte]: from, [Op.lt]: to } },
    attributes: ["orderId", "riderId", "outcome", "reasonCode"],
    raw: true,
  });
  const orderIds = [...new Set(attempts.map((row) => row.orderId))];
  const orders = orderIds.length
    ? await db.order.findAll({ where: { Id: orderIds }, attributes: ["Id", "customerArea", "totalBill"], raw: true })
    : [];
  const orderById = new Map(orders.map((row) => [Number(row.Id), row]));

  const shifts = await db.riderAttendance.findAll({
    where: { checkInAt: { [Op.gte]: from, [Op.lt]: to }, checkOutAt: { [Op.ne]: null } },
    attributes: ["riderId", "checkInAt", "checkOutAt"],
    raw: true,
  });

  const deliveriesBy = new Map();
  for (const row of attempts) {
    const order = orderById.get(Number(row.orderId)) || {};
    if (!deliveriesBy.has(row.riderId)) deliveriesBy.set(row.riderId, []);
    deliveriesBy.get(row.riderId).push({ zone: order.customerArea, value: order.totalBill, outcome: row.outcome, reasonCode: row.reasonCode });
  }
  const shiftsBy = new Map();
  for (const row of shifts) {
    if (!shiftsBy.has(row.riderId)) shiftsBy.set(row.riderId, []);
    shiftsBy.get(row.riderId).push({ checkInAt: row.checkInAt, checkOutAt: row.checkOutAt });
  }

  const activeIds = [...new Set([...deliveriesBy.keys(), ...shiftsBy.keys()])];
  const riders = activeIds.length
    ? await db.rider.findAll({ where: { Id: activeIds }, attributes: ["Id", "name"], raw: true })
    : [];
  const lines = riders
    .map((rider) =>
      Rules.buildPayslip({
        rider,
        deliveries: deliveriesBy.get(rider.Id) || [],
        shifts: shiftsBy.get(rider.Id) || [],
        config,
      }),
    )
    .sort((a, b) => a.riderName.localeCompare(b.riderName));

  const totals = {
    riders: lines.length,
    base: round(lines.reduce((sum, line) => sum + line.base, 0)),
    attendancePay: round(lines.reduce((sum, line) => sum + line.attendancePay, 0)),
    commission: round(lines.reduce((sum, line) => sum + line.commission, 0)),
    total: round(lines.reduce((sum, line) => sum + line.total, 0)),
  };

  const run = await db.payrollRun.create({
    periodFrom: from,
    periodTo: to,
    status: "draft",
    lines: JSON.stringify(lines),
    totals: JSON.stringify(totals),
    configSnapshot: JSON.stringify(config),
    createdById: actor?.id ?? null,
    createdByName: actor?.name ?? null,
  });
  return present(run, { withLines: true });
};

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

const parseJson = (value) => {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const present = (run, { withLines = false } = {}) => {
  const out = {
    Id: run.Id,
    periodFrom: run.periodFrom,
    periodTo: run.periodTo,
    status: run.status,
    totals: parseJson(run.totals),
    createdByName: run.createdByName,
    createdAt: run.createdAt,
  };
  if (withLines) {
    out.lines = parseJson(run.lines) || [];
    out.config = parseJson(run.configSnapshot);
  }
  return out;
};

const listPayrollRuns = async () => {
  const rows = await db.payrollRun.findAll({ order: [["Id", "DESC"]], limit: 50 });
  return rows.map((row) => present(row));
};

const getPayrollRun = async (id) => {
  const row = await db.payrollRun.findByPk(id);
  if (!row) throw new ApiError(404, "Payroll run not found");
  return present(row, { withLines: true });
};

// ── Claims ───────────────────────────────────────────────────

const createClaim = async (input, actor) => {
  const config = await getConfig();
  const order = await db.order.findByPk(input.orderId, { attributes: ["Id", "riderId"] });
  if (!order) throw new ApiError(404, "Order not found");
  throwIfRuleFails(Rules.checkClaim({ amount: input.amount, reasonCode: input.reasonCode, claims: config.claims }));

  const reason = config.claims.reasons.find((row) => row.code === input.reasonCode);
  const approved = Rules.autoApprove({ amount: input.amount, claims: config.claims });
  const now = new Date();
  const claim = await db.riderClaim.create({
    orderId: order.Id,
    riderId: input.riderId || order.riderId || null,
    reasonCode: reason.code,
    reasonLabel: reason.label,
    amount: input.amount,
    status: approved ? "approved" : "open",
    note: input.note || null,
    createdById: actor?.id ?? null,
    createdByName: actor?.name ?? null,
    decidedById: null,
    decidedByName: approved ? "auto" : null,
    decidedAt: approved ? now : null,
  });
  return claim;
};

const listClaims = async (query = {}) => {
  const where = {};
  if (["open", "approved", "rejected", "paid"].includes(query.status)) where.status = query.status;
  return db.riderClaim.findAll({ where, order: [["Id", "DESC"]], limit: 200 });
};

const decideClaim = async (id, input, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const claim = await db.riderClaim.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!claim) throw new ApiError(404, "Claim not found");
    if (claim.status !== "open") throw new ApiError(409, "This claim is already decided");
    throwIfRuleFails(Rules.checkDecision(input, claim, actor));

    const before = { status: claim.status };
    await claim.update(
      {
        status: input.decision === "approve" ? "approved" : "rejected",
        note: input.note || claim.note,
        decidedById: actor?.id ?? null,
        decidedByName: actor?.name ?? null,
        decidedAt: new Date(),
      },
      { transaction },
    );
    await recordRiderAudit(
      actor,
      { entityType: "rider_claim", entityId: claim.Id, action: `claim_${input.decision}d`, before, after: { status: claim.status }, note: input.note || null },
      { transaction },
    );
    return claim;
  });

// Approving a payroll run makes it final. The payslips and CSV then match what was approved.
const approvePayrollRun = async (id, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const run = await db.payrollRun.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!run) throw new ApiError(404, "Payroll run not found");
    throwIfRuleFails(Rules.checkPayrollApprove(run, actor));
    await run.update(
      { status: "approved", approvedById: actor?.id ?? null, approvedByName: actor?.name ?? null, approvedAt: new Date() },
      { transaction },
    );
    await recordRiderAudit(
      actor,
      { entityType: "payroll_run", entityId: run.Id, action: "payroll_approved", before: { status: "draft" }, after: { status: "approved" } },
      { transaction },
    );
    return present(run, { withLines: true });
  });

// CSV of one payroll run. The file is built from the stored lines, not recalculated.
const payrollCsv = async (id) => {
  const run = await getPayrollRun(id);
  return { filename: `payroll-${run.Id}-${new Date(run.periodFrom).toISOString().slice(0, 10)}.csv`, body: Rules.payslipsToCsv(run.lines) };
};

// Marks an approved claim as paid. The payment itself happens outside the system; this records it.
const payClaim = async (id, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const claim = await db.riderClaim.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!claim) throw new ApiError(404, "Claim not found");
    throwIfRuleFails(Rules.checkClaimPay(claim, actor));
    await claim.update(
      { status: "paid", paidById: actor?.id ?? null, paidByName: actor?.name ?? null, paidAt: new Date() },
      { transaction },
    );
    await recordRiderAudit(
      actor,
      { entityType: "rider_claim", entityId: claim.Id, action: "claim_paid", before: { status: "approved" }, after: { status: "paid" } },
      { transaction },
    );
    return claim;
  });

// ── Scheduled summary email ──────────────────────────────────

// Numbers for the email: delivered, failed and COD collected since `from`, plus parcels still open.
const reportSummary = async (from, to) => {
  const attempts = await db.deliveryAttempt.findAll({
    where: { createdAt: { [Op.gte]: from, [Op.lt]: to } },
    attributes: ["outcome", "collectedAmount"],
    raw: true,
  });
  const openParcels = await db.order.count({
    where: { riderId: { [Op.ne]: null }, [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }] },
  });
  return {
    delivered: attempts.filter((row) => row.outcome === "delivered").length,
    failed: attempts.filter((row) => row.outcome === "failed").length,
    collected: round(attempts.reduce((sum, row) => sum + (Number(row.collectedAmount) || 0), 0)),
    openParcels,
  };
};

const reportHtml = (summary, frequency, to) => `
  <h2>Daily Food Hut rider summary (${frequency === "weekly" ? "weekly" : "daily"})</h2>
  <p>Generated: ${to.toISOString()}</p>
  <table cellpadding="6" border="1" style="border-collapse:collapse">
    <tr><td>Delivered</td><td>${summary.delivered}</td></tr>
    <tr><td>Failed</td><td>${summary.failed}</td></tr>
    <tr><td>COD collected</td><td>${summary.collected}</td></tr>
    <tr><td>Open parcels now</td><td>${summary.openParcels}</td></tr>
  </table>`;

// Sends the summary when it is due. Called from an admin endpoint (or a cron job that calls it).
// `sender` can be replaced in tests; the default is the app's sendEmail (needs SMTP_PASS).
const runDueReports = async ({ now = new Date(), sender = sendEmail } = {}) => {
  const config = await getConfig();
  if (!Rules.isReportDue({ reports: config.reports, now: now.getTime() })) {
    return { sent: false, reason: config.reports.enabled ? "Not due yet" : "Reports are off" };
  }
  const days = config.reports.frequency === "weekly" ? 7 : 1;
  const from = new Date(now.getTime() - days * DAY_MS);
  const summary = await reportSummary(from, now);
  const subject = `Daily Food Hut rider summary (${config.reports.frequency})`;
  const html = reportHtml(summary, config.reports.frequency, now);

  const results = [];
  for (const to of config.reports.recipients) {
    const ok = await sender({ to, subject, htmlContent: html });
    results.push({ to, ok: Boolean(ok) });
  }
  const sentCount = results.filter((row) => row.ok).length;
  if (sentCount > 0) {
    const next = { ...config, reports: { ...config.reports, lastSentAt: now.toISOString() } };
    const row = await db.siteSetting.findOne({ where: { settingType: CONFIG_TYPE } });
    if (row) await row.update({ data: next });
  }
  return {
    sent: sentCount > 0,
    delivered: sentCount,
    failed: results.filter((row) => !row.ok).map((row) => row.to),
    summary,
    hint: sentCount === 0 && results.length ? "Email was not sent. Check SMTP_PASS and SMTP settings." : undefined,
  };
};

// ── Route ────────────────────────────────────────────────────

// The open parcels of one rider, grouped into stops (see workforceRules.planRoute).
const routeForRider = async (riderId) => {
  const rows = await db.order.findAll({
    where: { riderId, [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }] },
    attributes: ["Id", "orderId", "customerName", "customerPhone", "customerArea", "customerDistrict", "parcelStatus"],
    raw: true,
  });
  const points = await Geocode.coordinatesFor(rows.map((row) => row.Id));
  const parcels = rows.map((row) => {
    const point = points.get(Number(row.Id));
    return {
      ...row,
      parcelStatus: RiderRules.normalizeParcelStatus(row.parcelStatus),
      lat: point ? point.lat : null,
      lng: point ? point.lng : null,
    };
  });
  return Rules.planRoute(parcels);
};

module.exports = {
  getConfig,
  saveConfig,
  createPayrollRun,
  listPayrollRuns,
  getPayrollRun,
  createClaim,
  listClaims,
  decideClaim,
  approvePayrollRun,
  payrollCsv,
  payClaim,
  runDueReports,
  reportSummary,
  routeForRider,
};

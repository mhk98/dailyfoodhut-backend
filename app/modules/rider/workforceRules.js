// Phase 4b: configurable workforce rules (commission, payroll, claims, report schedule, route).
// Pure functions only: no database, no network. The numbers come from the rider_workforce
// setting, which the admin edits. DEFAULT_CONFIG is demo data so the flows can be run now;
// replace it from the admin settings screen before using the figures for real pay.

const fail = (statusCode, message) => ({ statusCode, message });
const isNonNegative = (value) => Number.isFinite(Number(value)) && Number(value) >= 0;
const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const norm = (value) => String(value || "").trim().toLowerCase();

const DEFAULT_CONFIG = {
  commission: {
    perDelivery: 30, // BDT per delivered parcel
    percentOfValue: 0, // extra % of the parcel value (totalBill)
    zoneRates: [{ zone: "Dhanmondi", perDelivery: 40 }], // overrides perDelivery for an area
    valueBonuses: [{ minValue: 1000, bonus: 10 }], // flat bonus when the parcel value is at least minValue
    failedPenalty: 0, // BDT deducted per failed attempt whose reason is in penaltyReasons
    penaltyReasons: ["other"], // failed reasons that are the rider's fault; a customer who is not there is not penalised
  },
  payroll: {
    basePerPeriod: 5000, // fixed pay per period
    attendanceBonusPerDay: 100, // BDT for each day with at least one qualifying shift
    minShiftHours: 4, // a shift shorter than this does not count toward the day bonus
  },
  claims: {
    reasons: [
      { code: "damaged", label: "পণ্য নষ্ট" },
      { code: "lost", label: "পণ্য হারিয়েছে" },
      { code: "cod_short", label: "COD ঘাটতি" },
    ],
    maxAmount: 5000, // largest single claim (BDT)
    autoApproveUpTo: 0, // claims at or below this amount are approved on creation (0 = none)
  },
  reports: {
    enabled: false, // nothing is sent until this is on and recipients are set
    recipients: [],
    frequency: "daily", // daily | weekly
    reportType: "delivery_summary",
    lastSentAt: null,
  },
};

// Merge a stored config over the defaults. Arrays are replaced as a whole, never merged.
const normalizeConfig = (stored = {}) => {
  const out = {};
  for (const section of Object.keys(DEFAULT_CONFIG)) {
    out[section] = { ...DEFAULT_CONFIG[section], ...(stored?.[section] || {}) };
  }
  return out;
};

// Returns a list of human-readable problems. Empty list = valid.
const validateConfig = (cfg) => {
  const errors = [];
  const c = cfg.commission;
  for (const key of ["perDelivery", "failedPenalty"]) {
    if (!isNonNegative(c[key])) errors.push(`commission.${key} must be 0 or more`);
  }
  if (!Array.isArray(c.penaltyReasons) || c.penaltyReasons.some((code) => !String(code || "").trim())) {
    errors.push("commission.penaltyReasons must be a list of reason codes");
  }
  if (!isNonNegative(c.percentOfValue) || Number(c.percentOfValue) > 100) {
    errors.push("commission.percentOfValue must be between 0 and 100");
  }
  (c.zoneRates || []).forEach((row, i) => {
    if (!String(row.zone || "").trim()) errors.push(`commission.zoneRates[${i}].zone is required`);
    if (!isNonNegative(row.perDelivery)) errors.push(`commission.zoneRates[${i}].perDelivery must be 0 or more`);
  });
  (c.valueBonuses || []).forEach((row, i) => {
    if (!isNonNegative(row.minValue)) errors.push(`commission.valueBonuses[${i}].minValue must be 0 or more`);
    if (!isNonNegative(row.bonus)) errors.push(`commission.valueBonuses[${i}].bonus must be 0 or more`);
  });

  const p = cfg.payroll;
  if (!isNonNegative(p.basePerPeriod)) errors.push("payroll.basePerPeriod must be 0 or more");
  if (!isNonNegative(p.attendanceBonusPerDay)) errors.push("payroll.attendanceBonusPerDay must be 0 or more");
  if (!isNonNegative(p.minShiftHours)) errors.push("payroll.minShiftHours must be 0 or more");

  const k = cfg.claims;
  if (!isNonNegative(k.maxAmount)) errors.push("claims.maxAmount must be 0 or more");
  if (!isNonNegative(k.autoApproveUpTo) || Number(k.autoApproveUpTo) > Number(k.maxAmount)) {
    errors.push("claims.autoApproveUpTo must be 0 or more and not above maxAmount");
  }
  const codes = new Set();
  (k.reasons || []).forEach((row, i) => {
    if (!String(row.code || "").trim()) errors.push(`claims.reasons[${i}].code is required`);
    else if (codes.has(row.code)) errors.push(`claims.reasons[${i}].code "${row.code}" is used twice`);
    codes.add(row.code);
    if (!String(row.label || "").trim()) errors.push(`claims.reasons[${i}].label is required`);
  });

  const r = cfg.reports;
  if (!["daily", "weekly"].includes(r.frequency)) errors.push("reports.frequency must be daily or weekly");
  if (!Array.isArray(r.recipients)) errors.push("reports.recipients must be a list");
  else {
    r.recipients.forEach((mail) => {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(mail))) errors.push(`reports.recipients: "${mail}" is not an email`);
    });
  }
  if (r.enabled && (!r.recipients || r.recipients.length === 0)) {
    errors.push("reports.recipients is required when reports are enabled");
  }
  return errors;
};

// Commission for one rider over a period.
// `deliveries`: [{ zone, value, outcome: "delivered" | "failed" }]
const computeCommission = (deliveries = [], commission = DEFAULT_CONFIG.commission) => {
  const zoneRate = new Map((commission.zoneRates || []).map((row) => [norm(row.zone), Number(row.perDelivery)]));
  let total = 0;
  let deliveredCount = 0;
  let failedCount = 0;
  let deliveredAmount = 0;
  for (const row of deliveries) {
    if (row.outcome === "failed") {
      failedCount += 1;
      if ((commission.penaltyReasons || []).includes(row.reasonCode)) {
        total -= Number(commission.failedPenalty) || 0;
      }
      continue;
    }
    if (row.outcome !== "delivered") continue;
    deliveredCount += 1;
    const value = Number(row.value) || 0;
    deliveredAmount += value;
    const base = zoneRate.has(norm(row.zone)) ? zoneRate.get(norm(row.zone)) : Number(commission.perDelivery) || 0;
    const percent = (value * (Number(commission.percentOfValue) || 0)) / 100;
    const bonus = (commission.valueBonuses || [])
      .filter((tier) => value >= Number(tier.minValue))
      .reduce((best, tier) => Math.max(best, Number(tier.bonus) || 0), 0);
    total += base + percent + bonus;
  }
  return {
    deliveredCount,
    failedCount,
    deliveredAmount: round2(deliveredAmount),
    total: round2(total),
  };
};

// Days with at least one shift of minShiftHours or more. The day is the Dhaka date (UTC+6) of check-in,
// so two qualifying shifts on one day pay the bonus once.
const dhakaDay = (value) => new Date(new Date(value).getTime() + 6 * 3600 * 1000).toISOString().slice(0, 10);
const shiftHoursOf = (shift) =>
  shift.checkOutAt ? (new Date(shift.checkOutAt) - new Date(shift.checkInAt)) / 3600000 : 0;
const attendanceDays = (shifts = [], minShiftHours = 0) => {
  const days = new Set();
  for (const shift of shifts) {
    if (!shift.checkOutAt) continue;
    if (shiftHoursOf(shift) >= Number(minShiftHours || 0)) days.add(dhakaDay(shift.checkInAt));
  }
  return days.size;
};

// One payslip line. Pay = base + day bonus for qualifying attendance + commission.
// Hours are shown for information only; they do not set the pay.
const buildPayslip = ({ rider, deliveries = [], shifts = [], config = DEFAULT_CONFIG }) => {
  const commission = computeCommission(deliveries, config.commission);
  const base = Number(config.payroll.basePerPeriod) || 0;
  const days = attendanceDays(shifts, config.payroll.minShiftHours);
  const attendancePay = round2(days * (Number(config.payroll.attendanceBonusPerDay) || 0));
  const shiftHours = round2(shifts.reduce((sum, shift) => sum + shiftHoursOf(shift), 0));
  return {
    riderId: rider.Id,
    riderName: rider.name,
    base: round2(base),
    shiftHours,
    attendanceDays: days,
    attendancePay,
    deliveredCount: commission.deliveredCount,
    failedCount: commission.failedCount,
    commission: commission.total,
    total: round2(base + attendancePay + commission.total),
  };
};

// Claim rule: amount positive and within the cap, reason must be a configured code.
const checkClaim = ({ amount, reasonCode, claims = DEFAULT_CONFIG.claims }) => {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return fail(400, "Claim amount must be greater than 0");
  if (value > Number(claims.maxAmount)) return fail(422, `A claim cannot exceed ${claims.maxAmount}`);
  if (!(claims.reasons || []).some((row) => row.code === reasonCode)) {
    return fail(422, "Unknown claim reason. Ask the admin to add it in the rider settings.");
  }
  return null;
};

// Claim is approved on creation when the amount is at or below autoApproveUpTo (and above 0).
const autoApprove = ({ amount, claims = DEFAULT_CONFIG.claims }) => {
  const value = Number(amount);
  return value > 0 && value <= Number(claims.autoApproveUpTo || 0);
};

// Rejecting needs a note. Approving keeps the stored amount.
// The person who created a claim cannot approve or reject it. `claim` and `actor` are optional so
// the input-only check still works on its own.
const checkDecision = ({ decision, note }, claim = null, actor = null) => {
  if (!["approve", "reject"].includes(decision)) return fail(400, "decision must be approve or reject");
  if (decision === "reject" && String(note || "").trim().length < 3) {
    return fail(422, "A note of at least 3 characters is required to reject a claim");
  }
  if (claim?.createdById && actor?.id && Number(claim.createdById) === Number(actor.id)) {
    return fail(403, "The person who created a claim cannot approve or reject it");
  }
  return null;
};

// Report due: enabled, has recipients, and the period since the last send has passed.
const DAY_MS = 24 * 3600 * 1000;
const isReportDue = ({ reports = DEFAULT_CONFIG.reports, now = Date.now() }) => {
  if (!reports.enabled || !(reports.recipients || []).length) return false;
  if (!reports.lastSentAt) return true;
  const period = reports.frequency === "weekly" ? 7 * DAY_MS : DAY_MS;
  return now - new Date(reports.lastSentAt).getTime() >= period;
};

// Route for one rider's open parcels, grouped by area. Pickups (in_review) come first, then
// deliveries. Areas with more parcels come first.
// Delivery stops that have coordinates are ordered by nearest neighbour (starting from the largest
// area). Stops without coordinates follow, in the area order above. Pickups stay in area order,
// because the merchant's location is not stored.
const GeoRules = require("./geocodeRules");

const planRoute = (parcels = []) => {
  const stageOf = (status) => (status === "in_review" || !status ? "pickup" : "deliver");
  const groups = new Map();
  for (const row of parcels) {
    const stage = stageOf(row.parcelStatus);
    const area = String(row.customerArea || "").trim() || "এলাকা নেই";
    const key = `${stage}|${norm(area)}`;
    if (!groups.has(key)) groups.set(key, { stage, area, parcels: [] });
    groups.get(key).parcels.push({
      Id: row.Id,
      orderId: row.orderId,
      customerName: row.customerName || null,
      customerPhone: row.customerPhone || null,
      parcelStatus: row.parcelStatus || "in_review",
      lat: Number.isFinite(row.lat) ? row.lat : null,
      lng: Number.isFinite(row.lng) ? row.lng : null,
    });
  }
  const sorted = [...groups.values()]
    .map((group) => ({
      ...group,
      center: GeoRules.centroidOf(group.parcels.map((p) => (p.lat == null || p.lng == null ? null : { lat: p.lat, lng: p.lng }))),
    }))
    .sort(
      (a, b) =>
        (a.stage === b.stage ? 0 : a.stage === "pickup" ? -1 : 1) ||
        b.parcels.length - a.parcels.length ||
        a.area.localeCompare(b.area),
    );
  const pickups = sorted.filter((group) => group.stage === "pickup");
  const deliveries = sorted.filter((group) => group.stage === "deliver");
  const located = deliveries.filter((group) => group.center);
  const unlocated = deliveries.filter((group) => !group.center);
  const stops = [
    ...pickups,
    ...(located.length ? GeoRules.nearestNeighbourOrder(located, (group) => group.center) : []),
    ...unlocated,
  ];
  return {
    stops,
    counts: {
      pickup: parcels.filter((row) => stageOf(row.parcelStatus) === "pickup").length,
      deliver: parcels.filter((row) => stageOf(row.parcelStatus) === "deliver").length,
    },
  };
};

// Payroll: only a draft run can be approved, and not by the person who created it.
// An approved run is final (its payslips are the record).
const checkPayrollApprove = (run, actor) => {
  if (run.status !== "draft") return fail(409, "Only a draft payroll run can be approved");
  if (!actor?.id) return fail(403, "The approver is not known");
  if (run.createdById && Number(run.createdById) === Number(actor.id)) {
    return fail(403, "The person who created a payroll run cannot approve it");
  }
  return null;
};

// Claims: only an approved claim can be marked paid, and not by the person who approved it,
// so one person cannot both decide and pay. Auto-approved claims have no approver, so anyone may pay them.
const checkClaimPay = (claim, actor) => {
  if (claim.status !== "approved") return fail(409, "Only an approved claim can be marked paid");
  if (!actor?.id) return fail(403, "The payer is not known");
  if (claim.decidedById && Number(claim.decidedById) === Number(actor.id)) {
    return fail(403, "The person who approved a claim cannot mark it paid");
  }
  return null;
};

// Payslip lines as CSV. A BOM at the start makes Excel read Bengali text correctly.
const CSV_COLUMNS = [
  ["riderId", "Rider ID"],
  ["riderName", "Rider"],
  ["shiftHours", "Shift hours"],
  ["attendanceDays", "Attendance days"],
  ["base", "Base"],
  ["attendancePay", "Attendance pay"],
  ["deliveredCount", "Delivered"],
  ["failedCount", "Failed"],
  ["commission", "Commission"],
  ["total", "Total"],
];
const csvCell = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const payslipsToCsv = (lines = []) => {
  const header = CSV_COLUMNS.map(([, label]) => csvCell(label)).join(",");
  const rows = lines.map((line) => CSV_COLUMNS.map(([key]) => csvCell(line[key])).join(","));
  return "\uFEFF" + [header, ...rows].join("\r\n") + "\r\n";
};

module.exports = {
  checkPayrollApprove,
  checkClaimPay,
  payslipsToCsv,
  DEFAULT_CONFIG,
  normalizeConfig,
  validateConfig,
  computeCommission,
  buildPayslip,
  attendanceDays,
  checkClaim,
  autoApprove,
  checkDecision,
  isReportDue,
  planRoute,
};

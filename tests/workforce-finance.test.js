// Phase 4b pure rules: settings validation, commission, payslip, claims, report schedule, route.
// No database here: this file must not require models (that would connect to the live DB).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../app/modules/rider/workforceRules');

const DAY = 24 * 3600 * 1000;

test('defaults are valid and reports stay off until recipients are set', () => {
  const cfg = W.normalizeConfig({});
  assert.deepEqual(W.validateConfig(cfg), []);
  assert.equal(cfg.reports.enabled, false);
  assert.deepEqual(cfg.reports.recipients, []);
});

test('normalizeConfig: stored values override defaults, arrays are replaced whole', () => {
  const cfg = W.normalizeConfig({ commission: { perDelivery: 50, zoneRates: [] } });
  assert.equal(cfg.commission.perDelivery, 50);
  assert.deepEqual(cfg.commission.zoneRates, []);
  assert.equal(cfg.payroll.attendanceBonusPerDay, 100); // untouched section keeps its default
});

test('validateConfig: reports every bad field', () => {
  const cfg = W.normalizeConfig({
    commission: { perDelivery: -1, percentOfValue: 150, zoneRates: [{ zone: '', perDelivery: 5 }] },
    claims: { maxAmount: 100, autoApproveUpTo: 500, reasons: [{ code: 'a', label: 'x' }, { code: 'a', label: 'y' }] },
    reports: { enabled: true, recipients: ['not-an-email'], frequency: 'monthly' },
  });
  const errors = W.validateConfig(cfg).join(' | ');
  assert.match(errors, /perDelivery must be 0 or more/);
  assert.match(errors, /percentOfValue/);
  assert.match(errors, /zoneRates\[0\]\.zone is required/);
  assert.match(errors, /autoApproveUpTo/);
  assert.match(errors, /"a" is used twice/);
  assert.match(errors, /"not-an-email" is not an email/);
  assert.match(errors, /frequency must be daily or weekly/);
});

test('validateConfig: reports enabled without recipients is refused', () => {
  const cfg = W.normalizeConfig({ reports: { enabled: true, recipients: [] } });
  assert.match(W.validateConfig(cfg).join(' '), /recipients is required when reports are enabled/);
});

test('computeCommission: base rate, zone override, value bonus, percent and failed penalty', () => {
  const commission = {
    perDelivery: 30,
    percentOfValue: 1,
    zoneRates: [{ zone: 'Dhanmondi', perDelivery: 40 }],
    valueBonuses: [{ minValue: 1000, bonus: 10 }],
    failedPenalty: 15,
    penaltyReasons: ['other'],
  };
  const deliveries = [
    { zone: 'Dhanmondi', value: 500, outcome: 'delivered' }, // 40 + 5 (1%) + 0 bonus = 45
    { zone: 'Mirpur', value: 1200, outcome: 'delivered' }, // 30 + 12 + 10 bonus = 52
    { zone: 'Mirpur', value: 900, outcome: 'failed', reasonCode: 'other' }, // -15: rider's fault
    { zone: 'Mirpur', value: 900, outcome: 'failed', reasonCode: 'customer_unavailable' }, // 0: not penalised
  ];
  const r = W.computeCommission(deliveries, commission);
  assert.equal(r.deliveredCount, 2);
  assert.equal(r.failedCount, 2);
  assert.equal(r.deliveredAmount, 1700);
  assert.equal(r.total, 82); // 45 + 52 - 15 (the customer-unavailable failure costs nothing)
});

test('computeCommission: zone matching ignores case and spaces', () => {
  const commission = { perDelivery: 30, zoneRates: [{ zone: ' dhanmondi ', perDelivery: 40 }] };
  const r = W.computeCommission([{ zone: 'DHANMONDI', value: 0, outcome: 'delivered' }], commission);
  assert.equal(r.total, 40);
});

test('buildPayslip: base + day bonus + commission; hours do not set the pay', () => {
  const config = W.normalizeConfig({ payroll: { basePerPeriod: 5000, attendanceBonusPerDay: 100, minShiftHours: 4 } });
  const line = W.buildPayslip({
    rider: { Id: 7, name: 'Rahim' },
    deliveries: [{ zone: 'Mirpur', value: 0, outcome: 'delivered' }],
    shifts: [{ checkInAt: '2026-12-10T03:00:00Z', checkOutAt: '2026-12-10T11:30:00Z' }], // 8.5h, one day
    config,
  });
  assert.equal(line.attendanceDays, 1);
  assert.equal(line.attendancePay, 100);
  assert.equal(line.shiftHours, 8.5);
  assert.equal(line.commission, 30);
  assert.equal(line.total, 5130);
});

test('attendance: short shifts do not count, and two shifts on one Dhaka day pay once', () => {
  const config = W.normalizeConfig({ payroll: { attendanceBonusPerDay: 100, minShiftHours: 4 } });
  const shifts = [
    { checkInAt: '2026-12-10T01:00:00Z', checkOutAt: '2026-12-10T03:00:00Z' }, // 2h: no
    { checkInAt: '2026-12-10T03:00:00Z', checkOutAt: '2026-12-10T06:00:00Z' }, // 3h: no
    { checkInAt: '2026-12-10T04:00:00Z', checkOutAt: '2026-12-10T09:00:00Z' }, // 5h: day 10 Dhaka
    { checkInAt: '2026-12-10T12:00:00Z', checkOutAt: '2026-12-10T17:00:00Z' }, // 5h: same day
    { checkInAt: '2026-12-11T04:00:00Z', checkOutAt: null }, // still open: no
  ];
  assert.equal(W.attendanceDays(shifts, config.payroll.minShiftHours), 1);
  // 18:30 UTC is 00:30 Dhaka the next day, so it is a different Dhaka day
  const late = [{ checkInAt: '2026-12-10T18:30:00Z', checkOutAt: '2026-12-10T23:30:00Z' }];
  assert.equal(W.attendanceDays(late, 4), 1);
  assert.equal(W.attendanceDays([...shifts, ...late], 4), 2);
});

test('checkClaim: amount, cap and configured reason', () => {
  const claims = W.DEFAULT_CONFIG.claims;
  assert.equal(W.checkClaim({ amount: 300, reasonCode: 'damaged', claims }), null);
  assert.equal(W.checkClaim({ amount: 0, reasonCode: 'damaged', claims }).statusCode, 400);
  assert.equal(W.checkClaim({ amount: 'abc', reasonCode: 'damaged', claims }).statusCode, 400);
  assert.equal(W.checkClaim({ amount: 99999, reasonCode: 'damaged', claims }).statusCode, 422);
  assert.equal(W.checkClaim({ amount: 300, reasonCode: 'made_up', claims }).statusCode, 422);
});

test('autoApprove: only when the amount is above 0 and within autoApproveUpTo', () => {
  const claims = { ...W.DEFAULT_CONFIG.claims, autoApproveUpTo: 100 };
  assert.equal(W.autoApprove({ amount: 80, claims }), true);
  assert.equal(W.autoApprove({ amount: 150, claims }), false);
  assert.equal(W.autoApprove({ amount: 0, claims }), false);
  assert.equal(W.autoApprove({ amount: 80, claims: W.DEFAULT_CONFIG.claims }), false); // default is off
});

test('checkDecision: reject needs a note, decision must be approve or reject', () => {
  assert.equal(W.checkDecision({ decision: 'approve', note: '' }), null);
  assert.equal(W.checkDecision({ decision: 'reject', note: 'ab' }).statusCode, 422);
  assert.equal(W.checkDecision({ decision: 'reject', note: 'proof missing' }), null);
  assert.equal(W.checkDecision({ decision: 'maybe' }).statusCode, 400);
});

test('checkDecision: the creator of a claim cannot approve or reject it', () => {
  const claim = { createdById: 7 };
  assert.equal(W.checkDecision({ decision: 'approve' }, claim, { id: 7 }).statusCode, 403);
  assert.equal(W.checkDecision({ decision: 'reject', note: 'proof missing' }, claim, { id: 7 }).statusCode, 403);
  assert.equal(W.checkDecision({ decision: 'approve' }, claim, { id: 8 }), null);
  assert.equal(W.checkDecision({ decision: 'approve' }, { createdById: null }, { id: 7 }), null);
});

test('isReportDue: off, no recipients, first send, then once per period', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const base = { ...W.DEFAULT_CONFIG.reports, enabled: true, recipients: ['a@b.co'] };
  assert.equal(W.isReportDue({ reports: { ...base, enabled: false }, now }), false);
  assert.equal(W.isReportDue({ reports: { ...base, recipients: [] }, now }), false);
  assert.equal(W.isReportDue({ reports: base, now }), true);
  const sentRecently = new Date(now - 2 * 3600 * 1000).toISOString();
  assert.equal(W.isReportDue({ reports: { ...base, lastSentAt: sentRecently }, now }), false);
  const sentYesterday = new Date(now - DAY - 1000).toISOString();
  assert.equal(W.isReportDue({ reports: { ...base, lastSentAt: sentYesterday }, now }), true);
  assert.equal(W.isReportDue({ reports: { ...base, frequency: 'weekly', lastSentAt: sentYesterday }, now }), false);
});

test('planRoute: pickups before deliveries, larger areas first, legacy-free input', () => {
  const parcels = [
    { Id: 1, orderId: 'A1', customerArea: 'Mirpur', parcelStatus: 'in_review' },
    { Id: 2, orderId: 'A2', customerArea: 'Dhanmondi', parcelStatus: 'in_transit' },
    { Id: 3, orderId: 'A3', customerArea: 'Dhanmondi', parcelStatus: 'in_transit' },
    { Id: 4, orderId: 'A4', customerArea: 'Gulshan', parcelStatus: 'waiting_for_delivery' },
    { Id: 5, orderId: 'A5', customerArea: '', parcelStatus: 'in_review' },
  ];
  const route = W.planRoute(parcels);
  assert.deepEqual(route.stops.map((s) => `${s.stage}:${s.area}`), [
    'pickup:Mirpur',
    'pickup:এলাকা নেই',
    'deliver:Dhanmondi',
    'deliver:Gulshan',
  ]);
  assert.deepEqual(route.stops[2].parcels.map((p) => p.Id), [2, 3]);
  assert.deepEqual(route.counts, { pickup: 2, deliver: 3 });
});

test('planRoute: empty input gives no stops', () => {
  assert.deepEqual(W.planRoute([]), { stops: [], counts: { pickup: 0, deliver: 0 } });
});

test('checkPayrollApprove: only a draft run can be approved', () => {
  assert.equal(W.checkPayrollApprove({ status: 'draft', createdById: 1 }, { id: 2 }), null);
  assert.equal(W.checkPayrollApprove({ status: 'approved' }, { id: 2 }).statusCode, 409);
  assert.equal(W.checkPayrollApprove({ status: 'draft', createdById: 1 }, { id: 1 }).statusCode, 403, 'creator cannot approve');
  assert.equal(W.checkPayrollApprove({ status: 'draft' }, {}).statusCode, 403, 'unknown approver');
});

test('checkClaimPay: only an approved claim can be marked paid', () => {
  assert.equal(W.checkClaimPay({ status: 'approved', decidedById: 4 }, { id: 5 }), null);
  assert.equal(W.checkClaimPay({ status: 'open' }, { id: 5 }).statusCode, 409);
  assert.equal(W.checkClaimPay({ status: 'paid' }, { id: 5 }).statusCode, 409);
  assert.equal(W.checkClaimPay({ status: 'approved', decidedById: 4 }, { id: 4 }).statusCode, 403, 'approver cannot pay');
  assert.equal(W.checkClaimPay({ status: 'approved' }, {}).statusCode, 403, 'unknown payer');
});

test('payslipsToCsv: BOM, header, quoting of commas and quotes, empty list gives header only', () => {
  const csv = W.payslipsToCsv([
    { riderId: 1, riderName: 'Rahim, "Jr"', shiftHours: 8, attendanceDays: 1, base: 5000, attendancePay: 160, deliveredCount: 2, failedCount: 0, commission: 80, total: 5240 },
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff, 'starts with a BOM for Excel');
  const [header, row] = csv.slice(1).split('\r\n');
  assert.equal(header, 'Rider ID,Rider,Shift hours,Attendance days,Base,Attendance pay,Delivered,Failed,Commission,Total');
  assert.equal(row, '1,"Rahim, ""Jr""",8,1,5000,160,2,0,80,5240');
  assert.equal(W.payslipsToCsv([]).slice(1), 'Rider ID,Rider,Shift hours,Attendance days,Base,Attendance pay,Delivered,Failed,Commission,Total\r\n');
});

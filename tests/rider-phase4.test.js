// Phase 4 pure rules and input checks: suspension, attendance, SLA, metrics, date range.
// No database here: this file must not require models (that would connect to the live DB).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Rules = require('../app/modules/rider/riderRules');
const V = require('../app/modules/rider/riderValidation');

const HOUR = 3600000;

test('checkSuspend: needs a real reason, no open parcels, and not already suspended', () => {
  assert.equal(Rules.checkSuspend({ suspendedAt: null, reason: 'fraud case 12', openParcels: 0 }), null);
  assert.equal(Rules.checkSuspend({ suspendedAt: null, reason: 'ab', openParcels: 0 }).statusCode, 422);
  assert.equal(Rules.checkSuspend({ suspendedAt: null, reason: '   ', openParcels: 0 }).statusCode, 422);
  assert.equal(Rules.checkSuspend({ suspendedAt: null, reason: 'fraud case 12', openParcels: 2 }).statusCode, 409);
  assert.equal(Rules.checkSuspend({ suspendedAt: new Date(), reason: 'fraud case 12', openParcels: 0 }).statusCode, 409);
});

test('checkReinstate: only a suspended rider can be reinstated', () => {
  assert.equal(Rules.checkReinstate({ suspendedAt: new Date() }), null);
  assert.equal(Rules.checkReinstate({ suspendedAt: null }).statusCode, 409);
});

test('checkEditStatus: a suspended rider cannot become active through a plain edit', () => {
  assert.equal(Rules.checkEditStatus({ suspendedAt: new Date(), nextStatus: 'active' }).statusCode, 409);
  assert.equal(Rules.checkEditStatus({ suspendedAt: new Date(), nextStatus: 'inactive' }), null);
  assert.equal(Rules.checkEditStatus({ suspendedAt: null, nextStatus: 'active' }), null);
});

test('attendance: one open shift at a time', () => {
  assert.equal(Rules.checkCheckIn({ openShift: null }), null);
  assert.equal(Rules.checkCheckIn({ openShift: { Id: 1 } }).statusCode, 409);
  assert.equal(Rules.checkCheckOut({ openShift: { Id: 1 } }), null);
  assert.equal(Rules.checkCheckOut({ openShift: null }).statusCode, 409);
});

test('slaLimits: defaults, and env overrides only when positive numbers', () => {
  assert.deepEqual(Rules.slaLimits({}), { pickup: 3, delivery: 24 });
  assert.deepEqual(Rules.slaLimits({ RIDER_PICKUP_SLA_HOURS: '1.5', RIDER_DELIVERY_SLA_HOURS: '-4' }), {
    pickup: 1.5,
    delivery: 24,
  });
  assert.deepEqual(Rules.slaLimits({ RIDER_DELIVERY_SLA_HOURS: 'abc' }), { pickup: 3, delivery: 24 });
});

test('slaBreach: pickup stage for in_review, delivery stage after pickup, never for closed parcels', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const assignedAt = new Date(now - 4 * HOUR);
  const pickup = Rules.slaBreach({ parcelStatus: 'in_review', assignedAt, now });
  assert.equal(pickup.stage, 'pickup');
  assert.equal(pickup.limitHours, 3);
  assert.equal(pickup.hours, 4);
  assert.equal(Rules.slaBreach({ parcelStatus: 'in_review', assignedAt: new Date(now - 2 * HOUR), now }), null, '2h is inside the 3h pickup limit');

  assert.equal(Rules.slaBreach({ parcelStatus: 'in_transit', assignedAt, now }), null);
  const delivery = Rules.slaBreach({
    parcelStatus: 'waiting_for_delivery',
    assignedAt: new Date(now - 30 * HOUR),
    now,
  });
  assert.equal(delivery.stage, 'delivery');
  assert.equal(delivery.limitHours, 24);

  assert.equal(Rules.slaBreach({ parcelStatus: 'delivered', assignedAt: new Date(now - 99 * HOUR), now }), null);
  assert.equal(Rules.slaBreach({ parcelStatus: 'in_review', assignedAt: null, now }), null);
});

test('slaBreach: legacy status values are read as their new status', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const assignedAt = new Date(now - 5 * HOUR);
  assert.equal(Rules.slaBreach({ parcelStatus: 'pending_pickup', assignedAt, now }).stage, 'pickup');
  assert.equal(Rules.slaBreach({ parcelStatus: 'failed', assignedAt, now }), null);
});

test('computeRiderMetrics: counts, success rate, on-time rate and COD', () => {
  const base = Date.parse('2026-12-10T08:00:00Z');
  const assignments = [
    { orderId: 1, assignedAt: new Date(base) },
    { orderId: 2, assignedAt: new Date(base) },
    { orderId: 3, assignedAt: new Date(base) },
  ];
  const attempts = [
    { orderId: 1, outcome: 'delivered', collectedAmount: 500, createdAt: new Date(base + 5 * HOUR) },
    { orderId: 2, outcome: 'delivered', collectedAmount: 250.5, createdAt: new Date(base + 30 * HOUR) },
    { orderId: 3, outcome: 'failed', collectedAmount: 0, createdAt: new Date(base + 2 * HOUR) },
  ];
  const m = Rules.computeRiderMetrics({ attempts, assignments });
  assert.equal(m.deliveredCount, 2);
  assert.equal(m.failedCount, 1);
  assert.equal(m.successRate, 66.7);
  assert.equal(m.onTimeRate, 50); // order 1 within 24h, order 2 took 30h
  assert.equal(m.codCollected, 750.5);
  assert.equal(m.avgHoursToDeliver, 17.5);
});

test('computeRiderMetrics: an attempt is matched to the latest assignment before it', () => {
  const base = Date.parse('2026-12-10T08:00:00Z');
  const assignments = [
    { orderId: 9, assignedAt: new Date(base) },
    { orderId: 9, assignedAt: new Date(base + 20 * HOUR) }, // reassigned to this rider later
  ];
  const attempts = [
    { orderId: 9, outcome: 'delivered', collectedAmount: 100, createdAt: new Date(base + 22 * HOUR) },
  ];
  const m = Rules.computeRiderMetrics({ attempts, assignments });
  assert.equal(m.avgHoursToDeliver, 2);
  assert.equal(m.onTimeRate, 100);
});

test('computeRiderMetrics: empty input gives nulls, not NaN', () => {
  const m = Rules.computeRiderMetrics({ attempts: [], assignments: [] });
  assert.deepEqual(m, {
    deliveredCount: 0,
    failedCount: 0,
    successRate: null,
    onTimeRate: null,
    codCollected: 0,
    avgHoursToDeliver: null,
  });
});

test('suspendInput: reason is trimmed and required by the rule later', () => {
  assert.equal(V.suspendInput({ reason: '  late payments  ' }).reason, 'late payments');
  assert.equal(V.suspendInput({}).reason, '');
  assert.throws(() => V.suspendInput({ reason: 'x'.repeat(501) }), /at most 500/);
});

test('rangeQuery: default is the last 30 days, to is exclusive', () => {
  const now = new Date('2026-12-18T00:00:00Z');
  const { from, to } = V.rangeQuery({}, now);
  assert.equal(to.getTime(), now.getTime());
  assert.equal(now.getTime() - from.getTime(), 30 * 24 * HOUR);
});

test('rangeQuery: rejects bad dates, reversed ranges and ranges over a year', () => {
  assert.throws(() => V.rangeQuery({ from: 'not-a-date' }), /valid date/);
  assert.throws(() => V.rangeQuery({ from: '2026-12-10', to: '2026-12-01' }), /before/);
  assert.throws(() => V.rangeQuery({ from: '2024-01-01', to: '2026-12-01' }), /one year/);
  const range = V.rangeQuery({ from: '2026-12-01', to: '2026-12-08' });
  assert.equal(range.from.toISOString().slice(0, 10), '2026-12-01');
});

test('delivery clock starts at pickup, not at assignment', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const assignedAt = new Date(now - 30 * HOUR); // assigned 30h ago
  const pickedRecently = new Date(now - 2 * HOUR); // but picked up 2h ago
  assert.equal(Rules.slaBreach({ parcelStatus: 'in_transit', assignedAt, pickedUpAt: pickedRecently, now }), null);
  const pickedLongAgo = new Date(now - 30 * HOUR);
  const breach = Rules.slaBreach({ parcelStatus: 'in_transit', assignedAt, pickedUpAt: pickedLongAgo, now });
  assert.equal(breach.stage, 'delivery');
  assert.equal(breach.hours, 30);
  // No pickup record: falls back to assignment time, as before
  assert.equal(Rules.slaBreach({ parcelStatus: 'in_transit', assignedAt, now }).hours, 30);
});

test('computeRiderMetrics: delivery time is counted from pickup when it is known', () => {
  const base = Date.parse('2026-12-10T08:00:00Z');
  const assignments = [{ orderId: 4, assignedAt: new Date(base), pickedUpAt: new Date(base + 10 * HOUR) }];
  const attempts = [{ orderId: 4, outcome: 'delivered', collectedAmount: 0, createdAt: new Date(base + 12 * HOUR) }];
  const m = Rules.computeRiderMetrics({ attempts, assignments });
  assert.equal(m.avgHoursToDeliver, 2, '2h after pickup, not 12h after assignment');
  assert.equal(m.onTimeRate, 100);
});

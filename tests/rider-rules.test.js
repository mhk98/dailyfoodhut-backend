const { test } = require('node:test');
const assert = require('node:assert/strict');
const Rules = require('../app/modules/rider/riderRules');

test('status: same status is a no-op', () => {
  assert.deepEqual(Rules.checkStatusChange({ from: 'in_transit', to: 'in_transit', riderId: 1 }), { noop: true });
});

test('status: moving to transit/waiting/delivered needs a rider', () => {
  for (const to of ['in_transit', 'waiting_for_delivery', 'delivered']) {
    const rule = Rules.checkStatusChange({ from: 'in_review', to, riderId: null });
    assert.equal(rule.statusCode, 409, to);
  }
});

test('status: returning to in_review without rider is allowed', () => {
  assert.equal(Rules.checkStatusChange({ from: 'in_transit', to: 'in_review', riderId: null }), null);
});

test('status: normal forward move is allowed', () => {
  assert.equal(Rules.checkStatusChange({ from: 'in_review', to: 'in_transit', riderId: 3 }), null);
});

test('status: closed parcel cannot be reopened without rider_manage', () => {
  const rule = Rules.checkStatusChange({
    from: 'delivered', to: 'in_transit', riderId: 3, reason: 'customer disputed', canReopen: false,
  });
  assert.equal(rule.statusCode, 403);
});

test('status: reopening needs a real reason', () => {
  const rule = Rules.checkStatusChange({ from: 'returned', to: 'in_review', riderId: 3, reason: ' ', canReopen: true });
  assert.equal(rule.statusCode, 422);
});

test('status: reopen with reason and permission is allowed', () => {
  assert.equal(
    Rules.checkStatusChange({ from: 'delivered', to: 'waiting_for_delivery', riderId: 3, reason: 'wrong entry', canReopen: true }),
    null,
  );
});

test('rider change: closed parcel keeps its rider', () => {
  const rule = Rules.checkRiderChange({ parcelStatus: 'delivered', fromRiderId: 2, toRiderId: 5 });
  assert.equal(rule.statusCode, 409);
});

test('rider change: same rider is never a change', () => {
  assert.equal(Rules.checkRiderChange({ parcelStatus: 'delivered', fromRiderId: 2, toRiderId: 2 }), null);
  assert.equal(Rules.checkRiderChange({ parcelStatus: 'in_review', fromRiderId: null, toRiderId: null }), null);
});

test('rider change: open parcel can be reassigned', () => {
  assert.equal(Rules.checkRiderChange({ parcelStatus: 'in_transit', fromRiderId: 2, toRiderId: 5 }), null);
});

test('deposit: rejects zero, negative, NaN and over-cap amounts', () => {
  assert.equal(Rules.checkDeposit({ amount: 0, balance: 500 }).statusCode, 400);
  assert.equal(Rules.checkDeposit({ amount: -10, balance: 500 }).statusCode, 400);
  assert.equal(Rules.checkDeposit({ amount: NaN, balance: 500 }).statusCode, 400);
  assert.equal(Rules.checkDeposit({ amount: Rules.MAX_DEPOSIT_AMOUNT + 1, balance: 1e9 }).statusCode, 422);
});

test('deposit: cannot exceed what the rider owes', () => {
  assert.equal(Rules.checkDeposit({ amount: 600, balance: 500 }).statusCode, 422);
  assert.equal(Rules.checkDeposit({ amount: 500, balance: 500 }), null);
});

test('deposit: rider with negative balance (credit) cannot deposit more', () => {
  assert.equal(Rules.checkDeposit({ amount: 10, balance: -200 }).statusCode, 422);
});

test('deposit: duplicate within a minute is detected, older one is not', () => {
  const now = Date.parse('2026-12-18T10:00:00Z');
  const recent = [{ amount: 300, createdAt: new Date(now - 20 * 1000) }];
  assert.equal(Rules.isDuplicateDeposit({ amount: 300, recent, now }), true);
  assert.equal(Rules.isDuplicateDeposit({ amount: 301, recent, now }), false);
  const old = [{ amount: 300, createdAt: new Date(now - 5 * 60 * 1000) }];
  assert.equal(Rules.isDuplicateDeposit({ amount: 300, recent: old, now }), false);
});

test('delete: blocked by open parcels', () => {
  assert.equal(Rules.checkRiderDelete({ openParcels: 2, balance: 0 }).statusCode, 409);
});

test('delete: blocked by unsettled COD, allowed when settled or in credit', () => {
  assert.equal(Rules.checkRiderDelete({ openParcels: 0, balance: 150 }).statusCode, 409);
  assert.equal(Rules.checkRiderDelete({ openParcels: 0, balance: 0 }), null);
  assert.equal(Rules.checkRiderDelete({ openParcels: 0, balance: -50 }), null);
});

test('order state: incomplete and cancelled orders cannot get a rider or move', () => {
  for (const orderStatus of ['incomplete', 'cancelled', 'cancelled_approval_pending', 'Cancelled']) {
    assert.equal(Rules.checkOrderState({ orderStatus, action: 'assign' }).statusCode, 409, orderStatus);
    assert.equal(Rules.checkOrderState({ orderStatus, action: 'status' }).statusCode, 409, orderStatus);
  }
});

test('order state: removing a rider is always allowed, even for cancelled orders', () => {
  assert.equal(Rules.checkOrderState({ orderStatus: 'cancelled', action: 'unassign' }), null);
});

test('order state: normal and courier statuses are allowed', () => {
  for (const orderStatus of ['pending', 'in_courier', 'delivered', 'returned', 'on_hold']) {
    assert.equal(Rules.checkOrderState({ orderStatus, action: 'assign' }), null, orderStatus);
  }
});

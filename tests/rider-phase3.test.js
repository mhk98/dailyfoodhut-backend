// Phase 3 pure rules and input checks: rider app rules, user link, bulk inputs.
// No database here: this file must not require models (that would connect to the live DB).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../app/modules/rider/riderValidation');
const Rules = require('../app/modules/rider/riderRules');

const throwsWith = (fn, status) => {
  try {
    fn();
  } catch (error) {
    assert.equal(error.statusCode, status, error.message);
    return error.message;
  }
  assert.fail('expected an error');
};

test('riderInput: userId is only checked when sent in a partial update', () => {
  assert.deepEqual(V.riderInput({ name: 'A' }, { partial: true }).userId, undefined);
  assert.equal(V.riderInput({ userId: 7 }, { partial: true }).userId, 7);
  assert.equal(V.riderInput({ userId: '' }, { partial: true }).userId, null);
  assert.equal(V.riderInput({ userId: null }, { partial: true }).userId, null);
});

test('riderInput: userId must be a positive whole number', () => {
  throwsWith(() => V.riderInput({ userId: 'abc' }, { partial: true }), 400);
  throwsWith(() => V.riderInput({ userId: 0 }, { partial: true }), 400);
  throwsWith(() => V.riderInput({ userId: 1.5 }, { partial: true }), 400);
});

test('bulkAssignInput: removes duplicate parcels and keeps the rider id', () => {
  const out = V.bulkAssignInput({ orderIds: [5, '5', 9], riderId: 3, note: 'morning run' });
  assert.deepEqual(out.orderIds, [5, 9]);
  assert.equal(out.riderId, 3);
  assert.equal(out.note, 'morning run');
});

test('bulkAssignInput: empty riderId means unassign', () => {
  assert.equal(V.bulkAssignInput({ orderIds: [1], riderId: '' }).riderId, null);
  assert.equal(V.bulkAssignInput({ orderIds: [1] }).riderId, null);
});

test('bulkAssignInput: rejects an empty list, a list over the limit, and bad ids', () => {
  throwsWith(() => V.bulkAssignInput({ orderIds: [] }), 400);
  throwsWith(() => V.bulkAssignInput({}), 400);
  const tooMany = Array.from({ length: V.BULK_LIMIT + 1 }, (_, i) => i + 1);
  throwsWith(() => V.bulkAssignInput({ orderIds: tooMany }), 400);
  throwsWith(() => V.bulkAssignInput({ orderIds: ['x'] }), 400);
});

test('bulkStatusInput: needs a known status and a non-empty list', () => {
  const ok = V.bulkStatusInput({ orderIds: [2], parcelStatus: 'in_transit' });
  assert.equal(ok.parcelStatus, 'in_transit');
  throwsWith(() => V.bulkStatusInput({ orderIds: [2], parcelStatus: 'teleported' }), 400);
  throwsWith(() => V.bulkStatusInput({ orderIds: [], parcelStatus: 'in_transit' }), 400);
});

test('rider self-service: rider may only set pickup and transit by hand', () => {
  assert.equal(Rules.checkRiderSelfStatus({ to: 'in_transit' }), null);
  assert.equal(Rules.checkRiderSelfStatus({ to: 'waiting_for_delivery' }), null);
  assert.equal(Rules.checkRiderSelfStatus({ to: 'delivered' }).statusCode, 403);
  assert.equal(Rules.checkRiderSelfStatus({ to: 'returned' }).statusCode, 403);
  assert.equal(Rules.checkRiderSelfStatus({ to: 'in_review' }).statusCode, 403);
});

test('user link: only an active rider-role user can be linked', () => {
  assert.equal(Rules.checkRiderUser({ role: 'rider', status: 'Active' }), null);
  assert.equal(Rules.checkRiderUser({ role: 'rider', status: null }), null);
  assert.equal(Rules.checkRiderUser({ role: 'admin', status: 'Active' }).statusCode, 422);
  assert.equal(Rules.checkRiderUser({ role: 'user', status: 'Active' }).statusCode, 422);
  assert.equal(Rules.checkRiderUser({ role: 'rider', status: 'Inactive' }).statusCode, 422);
  assert.equal(Rules.checkRiderUser(null).statusCode, 400);
});

test('rider role: built-in role value is "rider"', () => {
  const { ENUM_USER_ROLE } = require('../app/enums/user');
  assert.equal(ENUM_USER_ROLE.RIDER, 'rider');
});

test('suggestions: same area first, then fewest open parcels, then name', () => {
  const riders = [
    { Id: 1, name: 'Karim', area: 'Mirpur', openCount: 5 },
    { Id: 2, name: 'Rahim', area: 'Mirpur-10', openCount: 1 },
    { Id: 3, name: 'Jamal', area: 'Dhanmondi', openCount: 0 },
    { Id: 4, name: 'Abdul', area: '', openCount: 0 },
    { Id: 5, name: 'Zakir', area: 'mirpur', openCount: 2 },
  ];
  const ranked = Rules.rankRidersForArea(riders, { area: 'Mirpur', district: 'Dhaka' });
  // Exact match (case ignored) first, fewest open parcels first: Zakir (2) before Karim (5).
  // Then the partial match, then the rest: Abdul and Jamal both have 0 open, so name decides.
  assert.deepEqual(ranked.map((r) => r.Id), [5, 1, 2, 4, 3]);
  assert.equal(ranked[0].match, 'exact');
  assert.equal(ranked[2].match, 'partial');
  assert.equal(ranked[4].match, 'none');
});

test('suggestions: no parcel area still returns every rider, least loaded first', () => {
  const riders = [
    { Id: 1, name: 'A', area: 'X', openCount: 3 },
    { Id: 2, name: 'B', area: 'Y', openCount: 1 },
  ];
  const ranked = Rules.rankRidersForArea(riders, {});
  assert.deepEqual(ranked.map((r) => r.Id), [2, 1]);
  assert.ok(ranked.every((r) => r.match === 'none'));
});

test('suggestQuery: trims and keeps area and district, empty when missing', () => {
  assert.deepEqual(V.suggestQuery({ area: ' Mirpur ', district: 'Dhaka' }), { area: 'Mirpur', district: 'Dhaka' });
  assert.deepEqual(V.suggestQuery({}), { area: '', district: '' });
});

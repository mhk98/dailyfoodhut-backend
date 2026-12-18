const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../app/modules/rider/riderValidation');

const reject = (fn, pattern) => {
  assert.throws(fn, (error) => {
    assert.equal(error.statusCode, 400);
    assert.match(error.message, pattern);
    return true;
  });
};

test('phone: accepts local, +880 and 880 forms and stores the local form', () => {
  assert.equal(V.normalizePhone('01712345678'), '01712345678');
  assert.equal(V.normalizePhone('+8801712-345 678'), '01712345678');
  assert.equal(V.normalizePhone('8801712345678'), '01712345678');
});

test('phone: rejects short, foreign and malformed numbers', () => {
  reject(() => V.normalizePhone('0171234567'), /valid Bangladesh/);
  reject(() => V.normalizePhone('02123456789'), /valid Bangladesh/);
  reject(() => V.normalizePhone('abc'), /valid Bangladesh/);
  reject(() => V.normalizePhone(''), /valid Bangladesh/);
});

test('rider create: requires name and phone, drops unknown fields', () => {
  reject(() => V.riderInput({ phone: '01712345678' }), /Rider name is required/);
  reject(() => V.riderInput({ name: 'Rahim' }), /valid Bangladesh/);
  const out = V.riderInput({ name: ' Rahim ', phone: '01712345678', Id: 99, createdAt: 'x' });
  assert.deepEqual(out, {
    name: 'Rahim',
    phone: '01712345678',
    area: null,
    userId: null,
    vehicleType: null,
    note: null,
    status: 'active',
  });
});

test('rider update: partial body only returns the sent fields', () => {
  assert.deepEqual(V.riderInput({ status: 'inactive' }, { partial: true }), { status: 'inactive' });
  assert.deepEqual(V.riderInput({}, { partial: true }), {});
});

test('rider: status must be active or inactive', () => {
  reject(() => V.riderInput({ name: 'A', phone: '01712345678', status: 'banned' }), /active or inactive/);
});

test('rider name and note length limits', () => {
  reject(() => V.riderInput({ name: 'x'.repeat(121), phone: '01712345678' }), /at most 120/);
  reject(() => V.riderInput({ name: 'A', phone: '01712345678', note: 'x'.repeat(1001) }), /at most 1000/);
});

test('assign: null or empty riderId means unassign; numeric string is accepted', () => {
  assert.deepEqual(V.assignInput({ riderId: null }), { riderId: null, note: null });
  assert.deepEqual(V.assignInput({ riderId: '' }), { riderId: null, note: null });
  assert.equal(V.assignInput({ riderId: '12' }).riderId, 12);
  reject(() => V.assignInput({ riderId: 'abc' }), /positive whole number/);
  reject(() => V.assignInput({ riderId: -3 }), /positive whole number/);
  reject(() => V.assignInput({ riderId: 1.5 }), /positive whole number/);
});

test('status: only known parcel statuses pass', () => {
  assert.equal(V.statusInput({ parcelStatus: 'in_transit' }).parcelStatus, 'in_transit');
  reject(() => V.statusInput({ parcelStatus: 'lost' }), /parcelStatus must be one of/);
  reject(() => V.statusInput({}), /parcelStatus must be one of/);
});

test('deposit: amount must be a positive number with at most two decimals', () => {
  assert.equal(V.depositInput({ amount: '500' }).amount, 500);
  assert.equal(V.depositInput({ amount: 12.5 }).amount, 12.5);
  reject(() => V.depositInput({}), /amount is required/);
  reject(() => V.depositInput({ amount: 'abc' }), /must be a number/);
  reject(() => V.depositInput({ amount: 10.123 }), /2 decimal/);
});

test('parcel query: accepts UI values including empty strings and "unassigned"', () => {
  assert.deepEqual(
    V.parcelQuery({ search: '', parcelStatus: '', riderId: '', page: '2', limit: '50' }),
    { page: 2, limit: 50 },
  );
  assert.equal(V.parcelQuery({ riderId: 'unassigned' }).riderId, 'unassigned');
  assert.equal(V.parcelQuery({ riderId: '7' }).riderId, 7);
  reject(() => V.parcelQuery({ riderId: 'all' }), /positive whole number/);
  reject(() => V.parcelQuery({ limit: '500' }), /at most 200/);
  reject(() => V.parcelQuery({ parcelStatus: 'nope' }), /not a known status/);
});

test('rider query and id param', () => {
  reject(() => V.riderQuery({ status: 'all' }), /active or inactive/);
  assert.equal(V.idParam('5'), 5);
  reject(() => V.idParam('x', 'orderId'), /orderId must be a positive/);
});

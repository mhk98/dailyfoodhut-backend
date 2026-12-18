const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../app/modules/rider/deliveryRules');
const V = require('../app/modules/rider/deliveryValidation');

const code = (statusCode) => (rule) => assert.equal(rule?.statusCode, statusCode, JSON.stringify(rule));

test('otp: hash is stable per order and code, and differs otherwise', () => {
  const a = R.hashOtp('secret', 10, '123456');
  assert.equal(a, R.hashOtp('secret', 10, '123456'));
  assert.notEqual(a, R.hashOtp('secret', 11, '123456'));
  assert.notEqual(a, R.hashOtp('secret', 10, '123457'));
  assert.notEqual(a, R.hashOtp('other', 10, '123456'));
});

test('otp: code is always six digits, including leading zeros', () => {
  assert.equal(R.otpCodeFrom(() => 7), '000007');
  assert.equal(R.otpCodeFrom(() => 999999), '999999');
});

test('otp: safeEqualHex compares equal hashes only', () => {
  const h = R.hashOtp('s', 1, '000001');
  assert.equal(R.safeEqualHex(h, h), true);
  assert.equal(R.safeEqualHex(h, R.hashOtp('s', 1, '000002')), false);
  assert.equal(R.safeEqualHex('', ''), false);
});

test('otp: usable only when present, unused, unexpired and under the wrong-try limit', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  const fresh = { expiresAt: new Date(now + 60000), verifiedAt: null, wrongTries: 0 };
  assert.equal(R.checkOtpUsable({ proof: null, now }).statusCode, 422);
  assert.equal(R.checkOtpUsable({ proof: fresh, now }), null);
  assert.equal(R.checkOtpUsable({ proof: { ...fresh, verifiedAt: new Date() }, now }).statusCode, 422);
  assert.equal(R.checkOtpUsable({ proof: { ...fresh, expiresAt: new Date(now - 1) }, now }).statusCode, 422);
  assert.equal(R.checkOtpUsable({ proof: { ...fresh, wrongTries: R.OTP_MAX_WRONG_TRIES }, now }).statusCode, 429);
});

test('otp: resend throttle is one minute', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  assert.equal(R.checkOtpResend({ latestCreatedAt: new Date(now - 10000), now }).statusCode, 429);
  assert.equal(R.checkOtpResend({ latestCreatedAt: new Date(now - 61000), now }), null);
  assert.equal(R.checkOtpResend({ latestCreatedAt: null, now }), null);
});

test('attempt: needs a rider and a parcel that is in transit or waiting', () => {
  code(409)(R.checkCanAttempt({ parcelStatus: 'in_transit', riderId: null }));
  code(409)(R.checkCanAttempt({ parcelStatus: 'in_review', riderId: 4 }));
  code(409)(R.checkCanAttempt({ parcelStatus: 'delivered', riderId: 4 }));
  assert.equal(R.checkCanAttempt({ parcelStatus: 'waiting_for_delivery', riderId: 4 }), null);
  assert.equal(R.checkCanAttempt({ parcelStatus: 'in_transit', riderId: 4 }), null);
});

test('delivered: needs proof and exact COD amount', () => {
  code(422)(R.checkDelivered({ hasProof: false, collected: 500, codDue: 500 }));
  code(422)(R.checkDelivered({ hasProof: true, collected: 400, codDue: 500 }));
  code(422)(R.checkDelivered({ hasProof: true, collected: 600, codDue: 500 }));
  assert.equal(R.checkDelivered({ hasProof: true, collected: 500, codDue: 500 }), null);
  assert.equal(R.checkDelivered({ hasProof: true, collected: 0, codDue: 0 }), null);
  code(400)(R.checkDelivered({ hasProof: true, collected: -1, codDue: 0 }));
});

test('failed reason: only known codes pass', () => {
  assert.equal(R.checkFailedReason('customer_unavailable'), null);
  assert.equal(R.checkFailedReason('other'), null);
  code(400)(R.checkFailedReason('lost_in_space'));
  code(400)(R.checkFailedReason(undefined));
});

test('ledger: balance is the sum of signed rows', () => {
  const rows = [{ amount: 500 }, { amount: 300 }, { amount: -200 }, { amount: -100 }];
  assert.equal(R.balanceOf(rows), 500);
  assert.equal(R.balanceOf([]), 0);
});

test('reversal: only an unreversed original can be reversed', () => {
  code(404)(R.checkReversible({ original: null, alreadyReversed: false }));
  code(409)(R.checkReversible({ original: { Id: 1, reversesId: 9 }, alreadyReversed: false }));
  code(409)(R.checkReversible({ original: { Id: 1, reversesId: null }, alreadyReversed: true }));
  assert.equal(R.checkReversible({ original: { Id: 1, reversesId: null }, alreadyReversed: false }), null);
});

test('adjustment: non-zero, bounded, with a reason', () => {
  code(400)(R.checkAdjustment({ amount: 0, reason: 'fix' }));
  code(422)(R.checkAdjustment({ amount: 10, reason: 'ab' }));
  code(422)(R.checkAdjustment({ amount: 300000, reason: 'big' }));
  assert.equal(R.checkAdjustment({ amount: -50, reason: 'typo fix' }), null);
});

test('settlement verify: open only, verifier differs from creator, amount must match', () => {
  const batch = { status: 'open', createdById: 1, expectedAmount: 1000 };
  code(404)(R.checkSettlementVerify({ batch: null, verifierId: 2, receivedAmount: 1000 }));
  code(409)(R.checkSettlementVerify({ batch: { ...batch, status: 'verified' }, verifierId: 2, receivedAmount: 1000 }));
  code(403)(R.checkSettlementVerify({ batch, verifierId: 1, receivedAmount: 1000 }));
  code(422)(R.checkSettlementVerify({ batch, verifierId: 2, receivedAmount: 900 }));
  assert.equal(R.checkSettlementVerify({ batch, verifierId: 2, receivedAmount: 1000 }), null);
});

test('settlement close: verified only; cancel: open only', () => {
  code(409)(R.checkSettlementClose({ batch: { status: 'open' } }));
  assert.equal(R.checkSettlementClose({ batch: { status: 'verified' } }), null);
  code(409)(R.checkSettlementCancel({ batch: { status: 'verified' } }));
  assert.equal(R.checkSettlementCancel({ batch: { status: 'open' } }), null);
});

test('aging: buckets by whole days since creation', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const daysAgo = (n) => new Date(now - n * 24 * 3600 * 1000);
  assert.equal(R.agingBucketOf(daysAgo(0), now), '0_1');
  assert.equal(R.agingBucketOf(daysAgo(1), now), '0_1');
  assert.equal(R.agingBucketOf(daysAgo(2), now), '2_3');
  assert.equal(R.agingBucketOf(daysAgo(5), now), '4_7');
  assert.equal(R.agingBucketOf(daysAgo(30), now), '8_plus');
});

test('validation: attempt input rules', () => {
  assert.throws(() => V.attemptInput({ outcome: 'maybe' }), /outcome must be/);
  assert.throws(() => V.attemptInput({ outcome: 'failed' }), /reasonCode must be one of/);
  assert.equal(V.attemptInput({ outcome: 'failed', reasonCode: 'refused' }).reasonCode, 'refused');
  assert.throws(() => V.attemptInput({ outcome: 'delivered', otp: '12ab56' }), /6-digit/);
  assert.equal(V.attemptInput({ outcome: 'delivered', otp: '004321' }).otp, '004321');
  assert.equal(V.attemptInput({ outcome: 'delivered', collectedAmount: '250' }).collectedAmount, 250);
  assert.throws(() => V.attemptInput({ outcome: 'delivered', collectedAmount: 10.123 }), /2 decimal/);
});

test('validation: adjustment, settlement, ledger and report queries', () => {
  assert.throws(() => V.adjustmentInput({ amount: 0, reason: 'x' }), /must not be zero/);
  assert.equal(V.adjustmentInput({ amount: '-40', reason: ' fix ' }).reason, 'fix');
  assert.throws(() => V.settlementVerifyInput({}), /receivedAmount is required/);
  assert.throws(() => V.ledgerQuery({}), /riderId must be/);
  assert.equal(V.ledgerQuery({ riderId: '3' }).riderId, 3);
  assert.throws(() => V.settlementsQuery({ status: 'paid' }), /not a known/);
  assert.throws(() => V.dailyQuery({}), /date is required/);
  assert.throws(() => V.dailyQuery({ date: '19-12-2026' }), /YYYY-MM-DD/);
  assert.equal(V.dailyQuery({ date: '2026-12-19' }).date, '2026-12-19');
  assert.equal(V.failedQuery({}).from, null);
});

// Phase 3 carry-over: Web Push rules and service. The service uses a fake models module and a fake
// sender: nothing reaches a database or a push service. This file must not require models directly.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const R = require('../app/modules/rider/pushRules');

const modelsPath = path.resolve(__dirname, '../models/index.js');
const state = { rows: [] };
const fakeDb = {
  pushSubscription: {
    upsert: async (row) => {
      const i = state.rows.findIndex((r) => r.endpointHash === row.endpointHash);
      if (i >= 0) state.rows[i] = { ...state.rows[i], ...row };
      else state.rows.push({ Id: state.rows.length + 1, ...row });
    },
    findAll: async ({ where }) => state.rows.filter((r) => r.userId === where.userId).map((r) => ({ ...r })),
    destroy: async ({ where }) => {
      const before = state.rows.length;
      state.rows = state.rows.filter((r) => !(
        (where.Id === undefined || r.Id === where.Id) &&
        (where.userId === undefined || r.userId === where.userId) &&
        (where.endpointHash === undefined || r.endpointHash === where.endpointHash)
      ));
      return before - state.rows.length;
    },
  },
};
require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: fakeDb };
const Push = require('../app/modules/rider/push.service');

const SUB = (n = 1) => ({
  endpoint: `https://push.example.test/send/${n}`,
  keys: { p256dh: `p256-${n}`, auth: `auth-${n}` },
});
const VAPID = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.test' };

beforeEach(() => {
  state.rows = [];
});

// ── pure rules ──

test('isConfigured: needs both keys and a mailto: or https: subject', () => {
  assert.equal(R.isConfigured(VAPID), true);
  assert.equal(R.isConfigured({ ...VAPID, VAPID_PRIVATE_KEY: '' }), false);
  assert.equal(R.isConfigured({ ...VAPID, VAPID_SUBJECT: 'ops@example.test' }), false);
  assert.equal(R.isConfigured({}), false);
});

test('validateSubscription: accepts a browser subscription, refuses bad ones', () => {
  assert.equal(R.validateSubscription(SUB()), null);
  assert.equal(R.validateSubscription(null).statusCode, 400);
  assert.equal(R.validateSubscription({ ...SUB(), endpoint: 'http://insecure.test/x' }).statusCode, 400);
  assert.equal(R.validateSubscription({ ...SUB(), endpoint: 'https://' + 'a'.repeat(600) }).statusCode, 400);
  assert.equal(R.validateSubscription({ endpoint: SUB().endpoint, keys: { auth: 'x' } }).statusCode, 400);
  assert.equal(R.validateSubscription({ endpoint: SUB().endpoint, keys: { p256dh: 'x' } }).statusCode, 400);
});

test('endpointHash: stable, and different for different endpoints', () => {
  assert.equal(R.endpointHash('https://a'), R.endpointHash('https://a'));
  assert.notEqual(R.endpointHash('https://a'), R.endpointHash('https://b'));
  assert.equal(R.endpointHash('https://a').length, 64);
});

test('buildPayload: JSON with title, body and a safe url; relative or external urls become "/"', () => {
  const p = JSON.parse(R.buildPayload({ title: 'নতুন parcel', body: '2 টি', url: '/rider' }));
  assert.deepEqual([p.title, p.body, p.url], ['নতুন parcel', '2 টি', '/rider']);
  assert.equal(JSON.parse(R.buildPayload({ url: 'https://evil.test' })).url, '/');
  assert.equal(JSON.parse(R.buildPayload({ url: '//evil.test' })).url, '/');
});

test('buildPayload: long text is cut, and the payload stays under the size limit', () => {
  const p = JSON.parse(R.buildPayload({ title: 'x'.repeat(500), body: 'y'.repeat(5000) }));
  assert.equal(p.title.length, 80);
  assert.equal(p.body.length, 200);
  assert.ok(Buffer.byteLength(R.buildPayload({ title: 'a'.repeat(80), body: 'ব'.repeat(200) })) <= R.MAX_PAYLOAD_BYTES);
});

test('isGone: only 404 and 410 mean the subscription is dead', () => {
  assert.equal(R.isGone(404), true);
  assert.equal(R.isGone(410), true);
  assert.equal(R.isGone(500), false);
  assert.equal(R.isGone(undefined), false);
});

// ── service ──

test('publicKey: null unless all VAPID values are set', () => {
  assert.equal(Push.publicKey({}), null);
  assert.equal(Push.publicKey(VAPID), 'pub');
});

test('saveSubscription: one row per endpoint; the same browser moves to the new login', async () => {
  await Push.saveSubscription(9, SUB(1), 'Chrome');
  await Push.saveSubscription(9, SUB(1), 'Chrome');
  assert.equal(state.rows.length, 1);
  await Push.saveSubscription(12, SUB(1));
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0].userId, 12);
});

test('saveSubscription: an invalid subscription is refused and nothing is stored', async () => {
  await assert.rejects(Push.saveSubscription(9, { endpoint: 'http://x' }), (e) => e.statusCode === 400);
  assert.equal(state.rows.length, 0);
});

test('removeSubscription: removes only this login\'s row', async () => {
  await Push.saveSubscription(9, SUB(1));
  await Push.saveSubscription(10, SUB(2));
  assert.deepEqual(await Push.removeSubscription(10, SUB(1).endpoint), { removed: 0 });
  assert.deepEqual(await Push.removeSubscription(9, SUB(1).endpoint), { removed: 1 });
  assert.equal(state.rows.length, 1);
});

test('sendToUser: sends to every browser of the login and reports the counts', async () => {
  await Push.saveSubscription(9, SUB(1));
  await Push.saveSubscription(9, SUB(2));
  await Push.saveSubscription(10, SUB(3)); // someone else: must not receive
  const sent = [];
  const sender = async (subscription, body) => sent.push({ endpoint: subscription.endpoint, body: JSON.parse(body) });
  const result = await Push.sendToUser(9, { title: 'হ্যালো', body: 'x' }, { sender, env: VAPID });
  assert.deepEqual(result, { sent: 2, gone: 0, failed: 0 });
  assert.deepEqual(sent.map((s) => s.endpoint).sort(), [SUB(1).endpoint, SUB(2).endpoint]);
  assert.equal(sent[0].body.title, 'হ্যালো');
});

test('sendToUser: a 410 from the push service deletes that row; other errors keep it', async () => {
  await Push.saveSubscription(9, SUB(1));
  await Push.saveSubscription(9, SUB(2));
  const sender = async (subscription) => {
    if (subscription.endpoint === SUB(1).endpoint) throw Object.assign(new Error('gone'), { statusCode: 410 });
    throw Object.assign(new Error('timeout'), { statusCode: 503 });
  };
  const result = await Push.sendToUser(9, {}, { sender, env: VAPID });
  assert.deepEqual(result, { sent: 0, gone: 1, failed: 1 });
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0].endpoint, SUB(2).endpoint);
});

test('sendToUser: does nothing when VAPID is not configured', async () => {
  await Push.saveSubscription(9, SUB(1));
  let calls = 0;
  const result = await Push.sendToUser(9, {}, { sender: async () => (calls += 1), env: {} });
  assert.equal(calls, 0);
  assert.equal(result.skipped, 'not_configured');
});

test('notifyUser: never throws, even when the sender or the lookup fails', async () => {
  await Push.saveSubscription(9, SUB(1));
  const quiet = console.error;
  console.error = () => {};
  try {
    const result = await Push.notifyUser(9, {}, { sender: async () => { throw new Error('boom'); }, env: VAPID });
    assert.deepEqual(result, { sent: 0, gone: 0, failed: 1 });
    const none = await Push.notifyUser(null, {});
    assert.deepEqual(none, { sent: 0, gone: 0, failed: 0 });
  } finally {
    console.error = quiet;
  }
});

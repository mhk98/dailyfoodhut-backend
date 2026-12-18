// Phase 5 geocode service with a fake models module and a fake fetch. No database, no network.
// The fake ignores `where` clauses, so this checks what the service does with the rows and the
// responses (ok / not_found / error, retry limit, rate spacing). It does not check the SQL.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const modelsPath = path.resolve(__dirname, '../models/index.js');
const state = { orders: [], geocodes: [], upserts: [] };
const fakeDb = {
  order: {
    findAll: async () => state.orders.map((o) => ({ ...o })),
  },
  orderGeocode: {
    findAll: async () => state.geocodes.map((g) => ({ ...g })),
    upsert: async (row) => {
      state.upserts.push({ ...row });
      const i = state.geocodes.findIndex((g) => g.orderId === row.orderId);
      if (i >= 0) state.geocodes[i] = { ...state.geocodes[i], ...row };
      else state.geocodes.push({ ...row });
    },
  },
};
require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: fakeDb };
const Geo = require('../app/modules/rider/geocode.service');

// A fetch that answers by the `q` parameter.
const fakeFetch = (answers) => async (url) => {
  const q = new URL(url).searchParams.get('q');
  const answer = answers[q];
  if (answer instanceof Error) throw answer;
  return { ok: true, status: 200, json: async () => answer || [] };
};
const noSleep = async () => {};

beforeEach(() => {
  state.orders = [];
  state.geocodes = [];
  state.upserts = [];
});

test('lookupAddress: sends the query with Bangladesh filter and an identifying User-Agent', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url: new URL(url), init };
    return { ok: true, status: 200, json: async () => [{ lat: '23.75', lon: '90.37' }] };
  };
  const point = await Geo.lookupAddress('Dhanmondi, Bangladesh', { fetchImpl, env: {} });
  assert.deepEqual(point, { lat: 23.75, lng: 90.37 });
  assert.equal(seen.url.searchParams.get('q'), 'Dhanmondi, Bangladesh');
  assert.equal(seen.url.searchParams.get('countrycodes'), 'bd');
  assert.equal(seen.url.searchParams.get('format'), 'json');
  assert.match(seen.init.headers['User-Agent'], /DailyFoodHut/);
});

test('lookupAddress: NOMINATIM_USER_AGENT overrides the default', async () => {
  let ua = null;
  await Geo.lookupAddress('x', {
    fetchImpl: async (url, init) => ((ua = init.headers['User-Agent']), { ok: true, status: 200, json: async () => [] }),
    env: { NOMINATIM_USER_AGENT: 'custom-agent/2.0' },
  });
  assert.equal(ua, 'custom-agent/2.0');
});

test('lookupAddress: HTTP error throws (so the caller records an error, not not_found)', async () => {
  await assert.rejects(
    Geo.lookupAddress('x', { fetchImpl: async () => ({ ok: false, status: 429, json: async () => [] }), env: {} }),
    /429/,
  );
});

test('geocodePending: stores ok and not_found rows, and skips orders already done', async () => {
  // The DB filter (assigned + open orders) is in the query and is not checked here: the fake ignores where.
  state.orders = [
    { Id: 1, note: 'Address: House 1, Road 2', customerArea: 'Dhanmondi', customerDistrict: 'Dhaka' },
    { Id: 2, note: 'Address: Nowhere Land', customerArea: '', customerDistrict: '' },
    { Id: 3, note: '', customerArea: 'Gulshan', customerDistrict: 'Dhaka' },
  ];
  state.geocodes = [{ orderId: 3, status: 'ok', attempts: 1, lat: 23.79, lng: 90.41 }]; // already done
  const fetchImpl = fakeFetch({
    'House 1, Road 2, Dhanmondi, Dhaka, Bangladesh': [{ lat: '23.74', lon: '90.37' }],
    'Nowhere Land, Bangladesh': [],
  });
  const result = await Geo.geocodePending({ fetchImpl, sleep: noSleep, delayMs: 0, env: {} });
  assert.deepEqual(result, { checked: 2, ok: 1, notFound: 1, failed: 0 });
  const byId = Object.fromEntries(state.upserts.map((u) => [u.orderId, u]));
  assert.equal(byId[1].status, 'ok');
  assert.equal(byId[1].lat, 23.74);
  assert.equal(byId[2].status, 'not_found');
  assert.equal(byId[3], undefined); // order 3 was skipped
});

test('geocodePending: a network error is saved as error with attempts, and the run continues', async () => {
  state.orders = [
    { Id: 1, note: 'Address: A', customerArea: '', customerDistrict: '' },
    { Id: 2, note: 'Address: B', customerArea: '', customerDistrict: '' },
  ];
  const fetchImpl = fakeFetch({ 'A, Bangladesh': new Error('socket hang up'), 'B, Bangladesh': [{ lat: '23.7', lon: '90.4' }] });
  const result = await Geo.geocodePending({ fetchImpl, sleep: noSleep, delayMs: 0, env: {} });
  assert.deepEqual(result, { checked: 2, ok: 1, notFound: 0, failed: 1 });
  const failed = state.upserts.find((u) => u.orderId === 1);
  assert.equal(failed.status, 'error');
  assert.equal(failed.attempts, 1);
  assert.match(failed.lastError, /socket hang up/);
});

test('geocodePending: an error row is retried until the retry limit, then left alone', async () => {
  state.orders = [{ Id: 1, note: 'Address: A', customerArea: '', customerDistrict: '' }];
  state.geocodes = [{ orderId: 1, status: 'error', attempts: 3 }];
  let calls = 0;
  const fetchImpl = async () => ((calls += 1), { ok: true, status: 200, json: async () => [] });
  const result = await Geo.geocodePending({ fetchImpl, sleep: noSleep, delayMs: 0, env: {} });
  assert.equal(calls, 0);
  assert.equal(result.checked, 0);
});

test('geocodePending: waits between requests, not before the first one', async () => {
  state.orders = [1, 2, 3].map((Id) => ({ Id, note: `Address: S${Id}`, customerArea: '', customerDistrict: '' }));
  const waits = [];
  const fetchImpl = fakeFetch({});
  await Geo.geocodePending({ fetchImpl, sleep: async (ms) => waits.push(ms), delayMs: 1100, env: {} });
  assert.deepEqual(waits, [1100, 1100]);
});

test('geocodePending: limit caps the number of requests in one run', async () => {
  state.orders = [1, 2, 3, 4].map((Id) => ({ Id, note: `Address: S${Id}`, customerArea: '', customerDistrict: '' }));
  const result = await Geo.geocodePending({ limit: 2, fetchImpl: fakeFetch({}), sleep: noSleep, delayMs: 0, env: {} });
  assert.equal(result.checked, 2);
});

test('coordinatesFor: returns numbers for ok rows only', async () => {
  state.geocodes = [
    { orderId: 1, status: 'ok', lat: '23.7400000', lng: '90.3700000' },
    { orderId: 2, status: 'not_found', lat: null, lng: null },
  ];
  const map = await Geo.coordinatesFor([1, 2]);
  assert.deepEqual(map.get(1), { lat: 23.74, lng: 90.37 });
  assert.equal(map.has(2), false);
  assert.equal((await Geo.coordinatesFor([])).size, 0);
});

test('geocode worker: on by default, off only with GEOCODE_ENABLED=false; disabled worker never calls', async () => {
  const { createGeocodeWorker, isEnabled } = require('../app/modules/rider/geocode.worker');
  assert.equal(isEnabled({}), true);
  assert.equal(isEnabled({ GEOCODE_ENABLED: 'false' }), false);
  assert.equal(isEnabled({ GEOCODE_ENABLED: ' FALSE ' }), false);
  let calls = 0;
  const worker = createGeocodeWorker({
    ready: Promise.resolve(),
    service: { geocodePending: async () => ((calls += 1), { checked: 0 }) },
    enabled: false,
    logger: { log() {}, error() {} },
    intervalMs: 1e9,
  });
  worker.start();
  await worker.stop();
  assert.equal(calls, 0);
});

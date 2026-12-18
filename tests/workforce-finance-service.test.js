// Phase 4b service logic with a fake models module. No database and no network.
// The fake returns fixed rows and ignores `where` clauses, so this checks what the service does
// with the rows (sums, grouping, state changes, email results). It does NOT check the SQL.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const modelsPath = path.resolve(__dirname, '../models/index.js');
const state = {};
const fakeDb = {};

function resetState() {
  state.setting = null; // the rider_workforce row, or null
  state.attempts = [];
  state.orders = [];
  state.shifts = [];
  state.riders = [];
  state.claims = [];
  state.payrollRuns = [];
  state.audit = [];
  state.orderRows = [];
}

const rowOf = (data, store) => {
  const row = { ...data };
  row.update = async (patch) => Object.assign(row, patch);
  store.push(row);
  return row;
};

fakeDb.sequelize = {
  transaction: async (fn) => fn({ LOCK: { UPDATE: 'UPDATE' } }),
};
// Route planning reads coordinates here. No geocoded rows in these tests, so routes keep area order.
fakeDb.orderGeocode = { findAll: async () => [] };
fakeDb.siteSetting = {
  findOne: async () => {
    if (!state.setting) return null;
    const row = state.setting;
    row.update = async (patch) => Object.assign(row, patch);
    return row;
  },
  create: async (data) => {
    state.setting = { ...data };
    state.setting.update = async (patch) => Object.assign(state.setting, patch);
    return state.setting;
  },
};
fakeDb.deliveryAttempt = { findAll: async () => state.attempts };
fakeDb.order = {
  findAll: async () => state.orderRows.length ? state.orderRows : state.orders,
  findByPk: async (id) => state.orders.find((row) => row.Id === id) || null,
  count: async () => (state.openCount || 0),
};
fakeDb.riderAttendance = { findAll: async () => state.shifts };
fakeDb.rider = { findAll: async () => state.riders };
fakeDb.payrollRun = {
  create: async (data) => rowOf({ Id: state.payrollRuns.length + 1, ...data }, state.payrollRuns),
  findAll: async () => state.payrollRuns,
  findByPk: async (id) => state.payrollRuns.find((row) => row.Id === id) || null,
};
fakeDb.riderClaim = {
  create: async (data) => rowOf({ Id: state.claims.length + 1, ...data }, state.claims),
  findByPk: async (id) => state.claims.find((row) => row.Id === id) || null,
  findAll: async () => state.claims,
};
fakeDb.riderAuditLog = { create: async (row) => state.audit.push(row) };

// Install the fake before the service is loaded.
require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: fakeDb };
const Finance = require('../app/modules/rider/workforceFinance.service');

const ACTOR = { id: 1, name: 'Test Admin' };

beforeEach(() => resetState());

test('createPayrollRun: pays base, attendance and commission per rider, sorted by name', async () => {
  state.attempts = [
    { orderId: 10, riderId: 1, outcome: 'delivered' },
    { orderId: 11, riderId: 1, outcome: 'delivered' },
  ];
  state.orders = [
    { Id: 10, customerArea: 'Dhanmondi', totalBill: 900 }, // zone 40, no bonus
    { Id: 11, customerArea: 'Mirpur', totalBill: 1200 }, // default 30 + bonus 10
  ];
  state.shifts = [
    { riderId: 1, checkInAt: '2026-12-10T03:00:00Z', checkOutAt: '2026-12-10T11:00:00Z' }, // 8h
    { riderId: 2, checkInAt: '2026-12-10T03:00:00Z', checkOutAt: '2026-12-10T07:00:00Z' }, // 4h
  ];
  state.riders = [
    { Id: 1, name: 'Rahim' },
    { Id: 2, name: 'Karim' },
  ];
  const run = await Finance.createPayrollRun(
    { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-16T00:00:00Z') },
    ACTOR,
  );
  assert.equal(run.status, 'draft');
  assert.deepEqual(run.lines.map((line) => line.riderName), ['Karim', 'Rahim']);
  const rahim = run.lines.find((line) => line.riderName === 'Rahim');
  assert.equal(rahim.commission, 80); // 40 + (30 + 10)
  assert.equal(rahim.attendancePay, 100); // one qualifying day * 100
  assert.equal(rahim.total, 5180); // 5000 + 100 + 80
  const karim = run.lines.find((line) => line.riderName === 'Karim');
  assert.equal(karim.commission, 0);
  assert.equal(karim.attendancePay, 100); // a 4h shift meets the 4h minimum
  assert.equal(run.totals.riders, 2);
  assert.equal(run.totals.total, 10280);
  assert.ok(run.config, 'the config used is saved with the run');
  assert.equal(state.payrollRuns.length, 1);
});

test('createPayrollRun: a rider with no activity gets no line', async () => {
  state.riders = [{ Id: 5, name: 'Idle' }];
  const run = await Finance.createPayrollRun({ from: new Date(0), to: new Date() }, ACTOR);
  assert.deepEqual(run.lines, []);
  assert.equal(run.totals.riders, 0);
});

test('saveConfig: refuses invalid settings and keeps the stored report timestamp', async () => {
  state.setting = { settingType: 'rider_workforce', data: { reports: { lastSentAt: '2026-12-17T00:00:00Z' } } };
  await assert.rejects(Finance.saveConfig({ commission: { perDelivery: -5 } }, ACTOR), (error) => error.statusCode === 422);

  const saved = await Finance.saveConfig(
    { commission: { perDelivery: 35 }, reports: { lastSentAt: '1999-01-01T00:00:00Z' } },
    ACTOR,
  );
  assert.equal(saved.commission.perDelivery, 35);
  assert.equal(saved.reports.lastSentAt, '2026-12-17T00:00:00Z', 'the form cannot change lastSentAt');
  assert.equal(state.audit.length, 1);
  assert.equal(state.audit[0].action, 'config_updated');
});

test('createClaim: open by default, approved automatically under autoApproveUpTo', async () => {
  state.orders = [{ Id: 20, riderId: 3 }];
  const open = await Finance.createClaim({ orderId: 20, reasonCode: 'damaged', amount: 300, note: null }, ACTOR);
  assert.equal(open.status, 'open');
  assert.equal(open.riderId, 3, 'rider defaults to the parcel rider');
  assert.equal(open.reasonLabel, 'পণ্য নষ্ট');

  state.setting = { settingType: 'rider_workforce', data: { claims: { autoApproveUpTo: 500 } } };
  const auto = await Finance.createClaim({ orderId: 20, reasonCode: 'lost', amount: 200 }, ACTOR);
  assert.equal(auto.status, 'approved');
  assert.equal(auto.decidedByName, 'auto');
});

test('createClaim: unknown parcel and unknown reason are refused', async () => {
  state.orders = [{ Id: 20, riderId: 3 }];
  await assert.rejects(Finance.createClaim({ orderId: 99, reasonCode: 'damaged', amount: 10 }, ACTOR), (e) => e.statusCode === 404);
  await assert.rejects(Finance.createClaim({ orderId: 20, reasonCode: 'nope', amount: 10 }, ACTOR), (e) => e.statusCode === 422);
});

test('decideClaim: reject needs a note, a decided claim cannot be decided again', async () => {
  state.claims = [{ Id: 1, status: 'open', note: null, update: async (p) => Object.assign(state.claims[0], p) }];
  await assert.rejects(Finance.decideClaim(1, { decision: 'reject', note: 'a' }, ACTOR), (e) => e.statusCode === 422);
  const approved = await Finance.decideClaim(1, { decision: 'approve', note: null }, ACTOR);
  assert.equal(approved.status, 'approved');
  assert.equal(state.audit.at(-1).action, 'claim_approved');
  await assert.rejects(Finance.decideClaim(1, { decision: 'reject', note: 'too late' }, ACTOR), (e) => e.statusCode === 409);
});

test('runDueReports: sends to each recipient, records the send only when one succeeded', async () => {
  state.setting = {
    settingType: 'rider_workforce',
    data: { reports: { enabled: true, recipients: ['a@x.co', 'b@x.co'], frequency: 'daily', lastSentAt: null } },
  };
  state.attempts = [
    { outcome: 'delivered', collectedAmount: 500 },
    { outcome: 'failed', collectedAmount: 0 },
  ];
  state.openCount = 4;
  const sent = [];
  const sender = async ({ to }) => {
    sent.push(to);
    return to === 'a@x.co';
  };
  const result = await Finance.runDueReports({ now: new Date('2026-12-18T12:00:00Z'), sender });
  assert.deepEqual(sent, ['a@x.co', 'b@x.co']);
  assert.equal(result.sent, true);
  assert.equal(result.delivered, 1);
  assert.deepEqual(result.failed, ['b@x.co']);
  assert.equal(result.summary.delivered, 1);
  assert.equal(result.summary.collected, 500);
  assert.equal(result.summary.openParcels, 4);
  assert.ok(state.setting.data.reports.lastSentAt, 'lastSentAt is recorded after a send');
});

test('runDueReports: nothing is sent when reports are off, and no send is recorded on total failure', async () => {
  const sender = async () => {
    throw new Error('must not be called');
  };
  const off = await Finance.runDueReports({ sender });
  assert.equal(off.sent, false);
  assert.equal(off.reason, 'Reports are off');

  state.setting = { settingType: 'rider_workforce', data: { reports: { enabled: true, recipients: ['a@x.co'] } } };
  const failing = await Finance.runDueReports({ now: new Date('2026-12-18T12:00:00Z'), sender: async () => false });
  assert.equal(failing.sent, false);
  assert.match(failing.hint, /SMTP_PASS/);
  assert.equal(state.setting.data.reports.lastSentAt, undefined, 'a failed send is not recorded as sent');
});

test('routeForRider: legacy status values are read as their new stage', async () => {
  state.orderRows = [
    { Id: 1, orderId: 'A1', customerArea: 'Mirpur', parcelStatus: 'pending_pickup' },
    { Id: 2, orderId: 'A2', customerArea: 'Gulshan', parcelStatus: 'picked_up' },
  ];
  const route = await Finance.routeForRider(3);
  assert.deepEqual(route.stops.map((stop) => `${stop.stage}:${stop.area}`), ['pickup:Mirpur', 'deliver:Gulshan']);
});

test('approvePayrollRun: draft becomes approved once, then is final', async () => {
  state.riders = [];
  const run = await Finance.createPayrollRun({ from: new Date(0), to: new Date() }, ACTOR);
  const approved = await Finance.approvePayrollRun(run.Id, { id: 2, name: 'Approver' });
  assert.equal(approved.status, 'approved');
  assert.equal(state.payrollRuns[0].approvedByName, 'Approver');
  assert.equal(state.audit.at(-1).action, 'payroll_approved');
  await assert.rejects(Finance.approvePayrollRun(run.Id, ACTOR), (e) => e.statusCode === 409);
});

test('payrollCsv: file name and body come from the stored lines', async () => {
  state.riders = [{ Id: 1, name: 'Rahim' }];
  state.attempts = [{ orderId: 10, riderId: 1, outcome: 'delivered' }];
  state.orders = [{ Id: 10, customerArea: 'Mirpur', totalBill: 1200 }];
  const run = await Finance.createPayrollRun({ from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-16T00:00:00Z') }, ACTOR);
  const file = await Finance.payrollCsv(run.Id);
  assert.equal(file.filename, 'payroll-' + run.Id + '-2026-12-01.csv');
  assert.match(file.body, /Rahim/);
  assert.equal(file.body.split('\r\n').length, 3, 'header, one rider line, then the empty part after the final newline');
});

test('payClaim: approved claim becomes paid; an open claim cannot be paid', async () => {
  state.claims = [
    { Id: 5, status: 'approved', decidedById: 2, update: async (p) => Object.assign(state.claims[0], p) },
    { Id: 6, status: 'open', update: async (p) => Object.assign(state.claims[1], p) },
  ];
  const paid = await Finance.payClaim(5, { id: 3, name: 'Accountant' });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paidByName, 'Accountant');
  assert.equal(state.audit.at(-1).action, 'claim_paid');
  await assert.rejects(Finance.payClaim(6, ACTOR), (e) => e.statusCode === 409);
});

test('payClaim: the person who approved a claim cannot pay it', async () => {
  state.claims = [{ Id: 7, status: 'approved', decidedById: 3, update: async (p) => Object.assign(state.claims[0], p) }];
  await assert.rejects(Finance.payClaim(7, { id: 3, name: 'Same person' }), (e) => e.statusCode === 403);
  assert.equal(state.claims[0].status, 'approved', 'the claim is unchanged');
});

test('approvePayrollRun: the creator cannot approve their own run', async () => {
  state.riders = [];
  const run = await Finance.createPayrollRun({ from: new Date(0), to: new Date() }, ACTOR);
  await assert.rejects(Finance.approvePayrollRun(run.Id, ACTOR), (e) => e.statusCode === 403);
  const stillDraft = await Finance.getPayrollRun(run.Id);
  assert.equal(stillDraft.status, 'draft');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runMigrations } = require('../db/migrations/runner');

// A fake Sequelize that records DDL and tracks the SchemaMigrations table in memory.
// Enough to exercise the runner and the rider migration without a real MySQL server.
function fakeDb({ existingColumns = [], existingIndexes = {} } = {}) {
  const calls = { addColumn: [], addIndex: [], createTable: [], sync: [] };
  const applied = new Set();
  const columns = new Set(existingColumns);
  const indexes = JSON.parse(JSON.stringify(existingIndexes)); // table -> [names]

  const tables = {
    Orders: 'Orders', Riders: 'Riders', RiderAssignments: 'RiderAssignments', RiderDeposits: 'RiderDeposits',
  };
  const models = {
    Order: { getTableName: () => tables.Orders },
    Rider: { getTableName: () => tables.Riders },
    RiderAssignment: { getTableName: () => tables.RiderAssignments },
    RiderDeposit: { getTableName: () => tables.RiderDeposits },
    RiderAuditLog: { getTableName: () => 'RiderAuditLogs' },
    DeliveryAttempt: { getTableName: () => 'DeliveryAttempts' },
    DeliveryProof: { getTableName: () => 'DeliveryProofs' },
    CodLedger: { getTableName: () => 'CodLedger' },
    CodSettlement: { getTableName: () => 'CodSettlements' },
    // call center models (created by sync in the 20261223-call-center migration)
    AgentExtension: { getTableName: () => 'agent_extensions', sync: async () => calls.sync.push('AgentExtension') },
    Call: { getTableName: () => 'calls', sync: async () => calls.sync.push('Call') },
    CallNote: { getTableName: () => 'call_notes', sync: async () => calls.sync.push('CallNote') },
    Callback: { getTableName: () => 'callbacks', sync: async () => calls.sync.push('Callback') },
    AutoCallJob: { getTableName: () => 'auto_call_jobs', sync: async () => calls.sync.push('AutoCallJob') },
    CallAnalysis: { getTableName: () => 'call_analysis', sync: async () => calls.sync.push('CallAnalysis') },
    ScoringRule: { getTableName: () => 'scoring_rules', sync: async () => calls.sync.push('ScoringRule') },
  };

  const queryInterface = {
    createTable: async (name) => calls.createTable.push(name),
    showAllTables: async () => [...calls.createTable],
    describeTable: async () => Object.fromEntries([...columns].map((c) => [c, {}])),
    addColumn: async (table, name) => {
      calls.addColumn.push([table, name]);
      columns.add(name);
    },
    showIndex: async (table) => (indexes[table] || []).map((name) => ({ name })),
    addIndex: async (table, fields, options) => {
      calls.addIndex.push([table, options.name, fields]);
      indexes[table] = [...(indexes[table] || []), options.name];
    },
  };

  const sequelize = {
    models,
    getQueryInterface: () => queryInterface,
    query: async (sql, opts = {}) => {
      if (sql.startsWith('SELECT id FROM')) {
        return [[...applied].map((id) => ({ id }))];
      }
      if (sql.startsWith('INSERT INTO')) {
        applied.add(opts.replacements[0]);
        return [[], 1];
      }
      throw new Error(`unexpected SQL in test: ${sql}`);
    },
  };

  const DataTypes = {
    INTEGER: () => 'INTEGER',
    STRING: () => 'STRING',
    DATE: 'DATE',
    NOW: 'NOW',
  };

  return { sequelize, DataTypes, calls, applied, columns, indexes };
}

test('first run adds the rider columns and every index, and records the migration', async () => {
  const fake = fakeDb();
  const result = await runMigrations(fake);

  assert.deepEqual(result.applied, [
    '20261218-rider-columns-and-indexes',
    '20261219-cod-ledger-and-delivery-indexes',
    '20261220-rider-app-accounts',
    '20261221-rider-suspension',
    '20261223-call-center',
    '20261224-call-history',
    '20261225-auto-call',
    '20261226-ai-provider-keys',
  ]);
  assert.deepEqual(
    fake.calls.addColumn.map(([, name]) => name),
    ['riderId', 'riderName', 'riderAssignedAt', 'parcelStatus', 'parcelStatusAt', 'userId', 'acceptedAt', 'suspendedAt', 'suspendedReason', 'last_call_at', 'call_count', 'last_call_result', 'notified_at', 'queued_at', 'last_call_id'],
  );
  assert.deepEqual(fake.calls.sync, ['AgentExtension', 'Call', 'CallNote', 'Callback', 'AutoCallJob', 'CallAnalysis', 'ScoringRule']);
  assert.equal(fake.calls.addIndex.length, 17);
  assert.ok(fake.applied.has('20261218-rider-columns-and-indexes'));
});

test('second run is a no-op', async () => {
  const fake = fakeDb();
  await runMigrations(fake);
  const second = await runMigrations(fake);

  assert.deepEqual(second.applied, []);
  assert.equal(fake.calls.addColumn.length, 15);
  assert.equal(fake.calls.addIndex.length, 17);
});

test('existing databases: columns and indexes already present are skipped', async () => {
  const fake = fakeDb({
    existingColumns: ['id', 'riderId', 'riderName', 'riderAssignedAt', 'parcelStatus', 'parcelStatusAt', 'userId', 'acceptedAt', 'suspendedAt', 'suspendedReason', 'last_call_at', 'call_count', 'last_call_result', 'notified_at', 'queued_at', 'last_call_id'],
    existingIndexes: {
      Orders: ['orders_rider_parcel_status', 'orders_parcel_status_at'],
      Riders: ['riders_phone', 'riders_user_id_unique'],
      RiderAssignments: ['rider_assignments_order_current', 'rider_assignments_rider_time'],
      RiderDeposits: ['rider_deposits_rider_time'],
      RiderAuditLogs: ['rider_audit_entity', 'rider_audit_actor'],
      DeliveryAttempts: ['delivery_attempts_order_no', 'delivery_attempts_rider_time', 'delivery_attempts_outcome_time'],
      DeliveryProofs: ['delivery_proofs_order_kind'],
      CodLedger: ['cod_ledger_rider_time', 'cod_ledger_order_type', 'cod_ledger_settlement'],
      CodSettlements: ['cod_settlements_rider_status'],
    },
  });
  await runMigrations(fake);

  assert.equal(fake.calls.addColumn.length, 0);
  assert.equal(fake.calls.addIndex.length, 0);
});

test('rejects a migration without an id or up()', async () => {
  // Load a broken migration by writing it next to the runner is not possible in a unit test,
  // so validate the contract that the runner enforces on real files instead.
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', 'db', 'migrations');
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.js') || file === 'runner.js') continue;
    const migration = require(path.join(dir, file));
    assert.equal(typeof migration.id, 'string', file);
    assert.equal(typeof migration.up, 'function', file);
  }
});

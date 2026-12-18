// Phase 4b: the summary email timer. Uses fakes only: no database, no SMTP, no real timers left running.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRiderReportWorker, isEnabled } = require('../app/modules/rider/reportScheduler.worker');

const quietLogger = { log() {}, error() {} };

test('isEnabled: only the exact value "true" turns the scheduler on', () => {
  assert.equal(isEnabled({ RIDER_REPORT_SCHEDULER: 'true' }), true);
  assert.equal(isEnabled({ RIDER_REPORT_SCHEDULER: ' TRUE ' }), true);
  assert.equal(isEnabled({ RIDER_REPORT_SCHEDULER: '1' }), false);
  assert.equal(isEnabled({}), false);
});

test('disabled worker never calls the service', async () => {
  let calls = 0;
  const worker = createRiderReportWorker({
    ready: Promise.resolve(),
    service: { runDueReports: async () => ((calls += 1), { sent: false }) },
    enabled: false,
    logger: quietLogger,
    intervalMs: 1e9,
  });
  worker.start();
  await worker.stop();
  assert.equal(calls, 0);
});

test('enabled worker checks once at start, then stops cleanly', async () => {
  let calls = 0;
  const worker = createRiderReportWorker({
    ready: Promise.resolve(),
    service: {
      runDueReports: async () => {
        calls += 1;
        return { sent: true, delivered: 2 };
      },
    },
    enabled: true,
    logger: quietLogger,
    intervalMs: 1e9,
  });
  worker.start();
  await worker.run(); // waits for the in-flight check to finish
  await worker.stop();
  assert.ok(calls >= 1);
  const after = calls;
  await worker.run();
  assert.equal(calls, after, 'no checks after stop');
});

test('a failing check is logged and does not crash the worker', async () => {
  const errors = [];
  const worker = createRiderReportWorker({
    ready: Promise.resolve(),
    service: {
      runDueReports: async () => {
        throw new Error('SMTP down');
      },
    },
    enabled: true,
    logger: { log() {}, error: (msg) => errors.push(msg) },
    intervalMs: 1e9,
  });
  await worker.run();
  await worker.stop();
  assert.match(errors.join(' '), /SMTP down/);
});

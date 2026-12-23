const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createCallCenterService } = require("../app/modules/callCenter/callCenter.service");
const { createMaintenance, DAY_MS } = require("../app/modules/callCenter/maintenance");
const { recordingPath, removeRecordingFile, fileNameFor } = require("../app/modules/callCenter/recordings");
const { validateSettingsInput, normalizeSettings } = require("../app/modules/callCenter/callCenter.settings");
const {
  createFakeAri,
  createFakeRepo,
  createFakeOrderStatus,
  createFakeEmitter,
  createClock,
  DEFAULT_TEST_SETTINGS,
} = require("./helpers/callCenterFakes");

const SILENT = { log() {}, warn() {}, error() {} };
const online = { isOnline: () => true };
const ORDER = { Id: 42, orderId: "DFH-000042", customerName: "Rahim", customerPhone: "01711111111", status: "pending", assignedEmployeeId: 8 };

const setup = (repoOverrides = {}) => {
  const ari = createFakeAri();
  const emitter = createFakeEmitter();
  const orderStatus = createFakeOrderStatus();
  const repo = createFakeRepo({
    settings: DEFAULT_TEST_SETTINGS,
    agents: [{ user_id: 7, extension: "1001", enabled: true }, { user_id: 8, extension: "1002", enabled: true }],
    users: [{ Id: 7, name: "Agent One" }, { Id: 8, name: "Agent Two" }],
    orders: [{ ...ORDER }],
    customers: [],
    statusKeys: ["confirmed", "on_hold", "call_receive_kore_nah"],
    ...repoOverrides,
  });
  const service = createCallCenterService({
    repo, ari, emit: emitter.emit, orderStatus, logger: SILENT, now: createClock(), presence: online,
    agentTimeoutMs: 60000, agentDialTemplate: "PJSIP/{extension}", customerDialTemplate: "PJSIP/trunk/{phone}",
  });
  return { ari, emitter, orderStatus, repo, service };
};

const inbound = { id: "cust-1", caller: { number: "+8801711111111" } };

test("recording: the bridge is recorded as callcenter-<id> once the agent joins, and the file name is saved", async () => {
  const { ari, service, repo } = setup();
  await service.handleStasisStart({ args: ["inbound-customer"] }, inbound);
  const legs = ari.ops.filter((op) => op.type === "originate").map((op) => op.id);
  const callId = repo.state.calls[0].Id;
  await service.handleStasisStart({ args: ["inbound-agent", String(callId), "8"] }, { id: legs[1] });
  const record = ari.ops.find((op) => op.type === "record");
  assert.equal(record.name, `callcenter-${callId}`);
  assert.equal(repo.state.calls[0].recording_url, `callcenter-${callId}.wav`);
  await service.handleChannelGone({ id: "cust-1" });
});

test("recording: a failed record call does not end the call", async () => {
  const { ari, service, repo } = setup();
  ari.recordBridge = async () => { throw new Error("no recording folder"); };
  await service.handleStasisStart({ args: ["inbound-customer"] }, inbound);
  const legs = ari.ops.filter((op) => op.type === "originate").map((op) => op.id);
  await service.handleStasisStart({ args: ["inbound-agent", String(repo.state.calls[0].Id), "8"] }, { id: legs[1] });
  assert.equal(repo.state.calls[0].status, "answered");
  assert.equal(repo.state.calls[0].recording_url ?? null, null);
  await service.handleChannelGone({ id: "cust-1" });
});

test("callback: one click calls the order's customer and the agent takes the callback", async () => {
  const { ari, service, repo } = setup();
  repo.state.callbacks.push({ Id: 5, customer_phone: "8801711111111", order_id: 42, reason: "missed", status: "open" });
  const result = await service.originateCallback({ callbackId: 5, agentUserId: 7 });
  assert.equal(result.order.id, 42);
  assert.equal(ari.ops.find((op) => op.type === "originate").appArgs[2], "7");
  assert.equal(repo.state.callbacks[0].assigned_agent_user_id, 7);
});

test("callback: without an order the customer is called by phone", async () => {
  const { service, repo } = setup({ orders: [] });
  repo.state.callbacks.push({ Id: 6, customer_phone: "8801999999999", order_id: null, reason: "missed", status: "open" });
  const result = await service.originateCallback({ callbackId: 6, agentUserId: 7 });
  assert.equal(result.phone, "8801999999999");
  assert.equal(result.order, null);
});

test("callback: a closed callback cannot be called (404)", async () => {
  const { service, repo } = setup();
  repo.state.callbacks.push({ Id: 7, customer_phone: "8801711111111", reason: "missed", status: "done" });
  await assert.rejects(service.originateCallback({ callbackId: 7, agentUserId: 7 }), (e) => e.statusCode === 404);
});

test("callback: a new outcome for the customer closes the open callbacks", async () => {
  const { service, repo } = setup();
  repo.state.callbacks.push({ Id: 8, customer_phone: "8801711111111", reason: "missed", status: "open" });
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  await service.recordOutcome({ callId, result: "customer_confirmed", actorUserId: 7 });
  assert.equal(repo.state.callbacks[0].status, "done");
});

test("report: totals, results, and per-agent numbers over the calls", async () => {
  const { service, repo } = setup();
  repo.state.calls.push(
    { Id: 1, direction: "inbound", status: "completed", result: "customer_confirmed", agent_user_id: 7, answered_at: new Date(), duration_sec: 60 },
    { Id: 2, direction: "inbound", status: "completed", result: "no_answer", agent_user_id: 7, answered_at: new Date(), duration_sec: 30 },
    { Id: 3, direction: "inbound", status: "missed", result: null, agent_user_id: null, answered_at: null, duration_sec: 0 },
  );
  const report = await service.report({});
  assert.equal(report.total, 3);
  assert.equal(report.answered, 2);
  assert.equal(report.missed, 1);
  assert.equal(report.avgTalkSec, 45);
  assert.equal(report.byResult.no_answer, 1);
  const agent = report.agents.find((a) => a.userId === 7);
  assert.equal(agent.name, "Agent One");
  assert.equal(agent.noAnswer, 1);
  assert.equal(agent.avgTalkSec, 45);
});

test("reminder: a due 'call later' notifies the assigned agent once", async () => {
  const notices = [];
  const clock = createClock();
  const { repo } = setup();
  repo.state.callbacks.push({ Id: 9, customer_phone: "8801711111111", order_id: 42, reason: "later", status: "open", assigned_agent_user_id: 8, due_at: new Date(clock().getTime() - 1000) });
  const maintenance = createMaintenance({
    repo, now: clock, logger: SILENT,
    notify: async (ids, payload) => notices.push({ ids, payload }),
    removeFile: () => true,
  });
  assert.equal(await maintenance.runCallbackReminders(), 1);
  assert.equal(await maintenance.runCallbackReminders(), 0, "not notified twice");
  assert.deepEqual(notices[0].ids, [8]);
  assert.equal(notices[0].payload.type, "call_callback");
});

test("retention: recordings older than the days are deleted; newer ones are kept", async () => {
  const { repo } = setup();
  const now = new Date("2026-12-23T10:00:00Z");
  repo.state.calls.push(
    { Id: 1, recording_url: "callcenter-1.wav", started_at: new Date(now.getTime() - 100 * DAY_MS) },
    { Id: 2, recording_url: "callcenter-2.wav", started_at: new Date(now.getTime() - 10 * DAY_MS) },
  );
  const removed = [];
  const maintenance = createMaintenance({
    repo, now: () => now, logger: SILENT,
    getRetentionDays: async () => 90,
    removeFile: (name) => (removed.push(name), true),
    notify: async () => {},
  });
  assert.equal(await maintenance.runRetention(), 1);
  assert.deepEqual(removed, ["callcenter-1.wav"]);
  assert.equal(repo.state.calls[0].recording_url, null);
  assert.equal(repo.state.calls[1].recording_url, "callcenter-2.wav");
});

test("recording files: only callcenter-<n>.wav names are accepted; nothing can point outside the folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rec-"));
  process.env.CALL_RECORDING_DIR = dir;
  try {
    assert.equal(recordingPath("callcenter-12.wav"), path.join(dir, "callcenter-12.wav"));
    assert.equal(recordingPath("../secret.wav"), null);
    assert.equal(recordingPath("callcenter-12.wav/../../x"), null);
    assert.equal(recordingPath(null), null);
    assert.equal(fileNameFor(12), "callcenter-12.wav");
    assert.equal(removeRecordingFile("../secret.wav"), false);
    assert.equal(removeRecordingFile("callcenter-99.wav"), true, "missing file counts as removed");
  } finally {
    delete process.env.CALL_RECORDING_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("settings: recording retention defaults to 90 days and must be 1–3650", () => {
  assert.equal(normalizeSettings({}).recordingRetentionDays, 90);
  assert.equal(normalizeSettings({ recordingRetentionDays: 30 }).recordingRetentionDays, 30);
  assert.ok(validateSettingsInput({ recordingRetentionDays: 0 }).errors);
  assert.ok(validateSettingsInput({ recordingRetentionDays: 4000 }).errors);
  assert.equal(validateSettingsInput({ recordingRetentionDays: 120 }).settings.recordingRetentionDays, 120);
});

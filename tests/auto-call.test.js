const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createCallCenterService } = require("../app/modules/callCenter/callCenter.service");
const { normalizeSettings, validateSettingsInput } = require("../app/modules/callCenter/callCenter.settings");
const rules = require("../app/modules/callCenter/autoCall.rules");
const audio = require("../app/modules/callCenter/autoCall.audio");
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
const AUTO = { enabled: true, statuses: ["pending"], source: "Website", delayMinutes: 0, maxAttempts: 2, retryGapMinutes: 30, windowStart: "09:00", windowEnd: "21:00", maxConcurrent: 2 };
const baseOrder = { orderId: "1205", customerName: "Rahim", customerPhone: "01711111111", status: "pending", orderSource: "Website", totalBill: 1250, assignedEmployeeId: 8 };
const ORDERS = [
  { ...baseOrder, Id: 42 },
  { ...baseOrder, Id: 1, status: "pre_order" },
  { ...baseOrder, Id: 2, status: "delivered" },
  { ...baseOrder, Id: 3, status: "cancelled" },
  { ...baseOrder, Id: 4, status: "returned" },
  { ...baseOrder, Id: 5, orderSource: "Facebook" },
];

// Local clock: 10:00Z is 16:00 in Dhaka (inside the window). 15:30Z is 21:30 (outside).
const setupAuto = ({ clockIso = "2026-12-23T10:00:00.000Z", autoOverrides = {}, repoOverrides = {}, presenceOnline = true } = {}) => {
  const ari = createFakeAri();
  const emitter = createFakeEmitter();
  const orderStatus = createFakeOrderStatus();
  const repo = createFakeRepo({
    settings: { ...DEFAULT_TEST_SETTINGS, autoCall: { ...AUTO, ...autoOverrides } },
    agents: [{ user_id: 7, extension: "1001", enabled: true }, { user_id: 8, extension: "1002", enabled: true }],
    users: [{ Id: 7, name: "Agent One" }, { Id: 8, name: "Agent Two" }],
    orders: ORDERS.map((o) => ({ ...o })),
    statusKeys: ["confirmed", "cancelled", "call_receive_kore_nah", "on_hold"],
    ...repoOverrides,
  });
  const service = createCallCenterService({
    repo, ari, emit: emitter.emit, orderStatus, logger: SILENT, now: createClock(clockIso),
    presence: { isOnline: () => presenceOnline }, agentTimeoutMs: 60000,
    agentDialTemplate: "PJSIP/{extension}", customerDialTemplate: "PJSIP/trunk/{phone}",
    audioDir: "/srv/audio", keyWaitMs: 1,
  });
  return { ari, emitter, orderStatus, repo, service };
};

// Starts one attempt: the dialer places the call, then the customer picks up (the StasisStart event).
const dialAndAnswer = async ({ ari, service, repo }) => {
  const started = await service.autoCallTick();
  const originate = [...ari.ops].reverse().find((op) => op.type === "originate");
  const job = repo.state.autoJobs[0];
  const callId = repo.state.calls[repo.state.calls.length - 1].Id;
  const channel = { id: originate?.id };
  const pending = service.handleStasisStart({ args: ["autocall", String(callId), String(job.Id)] }, channel);
  return { started, pending, channel, callId, job };
};

test("settings: Auto Call is off by default, and bad values are refused", () => {
  const normalized = normalizeSettings({});
  assert.deepEqual(normalized.autoCall, {
    enabled: false, statuses: ["pending"], source: "Website", delayMinutes: 5, maxAttempts: 3,
    retryGapMinutes: 30, windowStart: "09:00", windowEnd: "21:00", maxConcurrent: 2,
  });
  assert.ok(validateSettingsInput({ autoCall: { maxAttempts: 0 } }).errors.length);
  assert.ok(validateSettingsInput({ autoCall: { windowStart: "21:00", windowEnd: "09:00" } }).errors.length);
  assert.ok(validateSettingsInput({ autoCall: { enabled: true, statuses: [] } }).errors.length);
  assert.ok(validateSettingsInput({ autoCall: { maxConcurrent: 0 } }).errors.length);
  assert.ok(validateSettingsInput({ autoCall: { enabled: true, statuses: ["pending"], maxAttempts: 3 } }).settings);
});

test("rules: blocked statuses, source, phone and the agent-call check", () => {
  const settings = { autoCall: { ...AUTO, statuses: ["pending", "confirmed"] } };
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder, status: "pre_order" }, settings }) !== null, true);
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder, status: "delivered" }, settings }) !== null, true);
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder, status: "returned" }, settings }) !== null, true);
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder, status: "on_hold" }, settings }) !== null, true);
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder, orderSource: "Facebook" }, settings }) !== null, true);
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder, customerPhone: "123" }, settings }), "ফোন নম্বর সঠিক মোবাইল নম্বর নয়");
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder }, settings, agentCallSince: true }) !== null, true);
  assert.equal(rules.eligibilityProblem({ order: { ...baseOrder }, settings }), null);
});

test("rules: the call window is Dhaka time, and key presses map to actions", () => {
  const settings = { autoCall: AUTO };
  assert.equal(rules.inCallWindow(new Date("2026-12-23T03:00:00Z"), settings.autoCall), true); // 09:00 Dhaka
  assert.equal(rules.inCallWindow(new Date("2026-12-23T15:00:00Z"), settings.autoCall), false); // 21:00 Dhaka
  assert.equal(rules.digitAction("1"), "confirm");
  assert.equal(rules.digitAction("2"), "cancel");
  assert.equal(rules.digitAction("3"), "agent");
  assert.equal(rules.digitAction("9"), null);
});

test("prompt: the order number is read digit by digit and the amount is spoken in clips", () => {
  assert.deepEqual(audio.buildPromptKeys({ invoiceId: "1205", total: 1250 }), [
    "intro", "n-1", "n-2", "n-0", "n-5", "total", "n-1", "thousand", "n-2", "hundred", "n-50", "outro",
  ]);
  assert.deepEqual(audio.numberClips(0), ["n-0"]);
  assert.deepEqual(audio.numberClips(100000), ["n-1", "lakh"]);
  assert.deepEqual(audio.numberClips(12500000), ["n-1", "crore", "n-25", "lakh"]);
  assert.equal(audio.soundUri("n-1", "/srv/audio"), "sound:/srv/audio/autocall/n-1");
});

test("queue: blocked orders are skipped with a reason and the rest are queued", async () => {
  const { service, repo } = setupAuto();
  const result = await service.queueAutoCall({ orderIds: [42, 1, 2, 3, 4, 5] });
  assert.equal(result.queued, 1);
  assert.equal(result.skipped.length, 5);
  assert.match(result.skipped.find((s) => s.orderId === 1).reason, /Pre Order/);
  assert.match(result.skipped.find((s) => s.orderId === 5).reason, /Source/);
  assert.equal(repo.state.autoJobs.length, 1);
  assert.equal(repo.state.autoJobs[0].state, "pending");
  assert.ok(repo.state.autoJobs[0].queued_at);
});

test("queue: refused while Auto Call is off, and an order is not queued twice", async () => {
  const off = setupAuto({ autoOverrides: { enabled: false } });
  await assert.rejects(off.service.queueAutoCall({ orderIds: [42] }), /Auto Call এখনও চালু নেই/);

  const { service } = setupAuto();
  await service.queueAutoCall({ orderIds: [42] });
  const again = await service.queueAutoCall({ orderIds: [42] });
  assert.equal(again.queued, 0);
  assert.match(again.skipped[0].reason, /আগে থেকেই/);
});

test("dialer: nothing is dialled outside the call window", async () => {
  const { service, repo, ari } = setupAuto({ clockIso: "2026-12-23T15:30:00.000Z" });
  await service.queueAutoCall({ orderIds: [42] });
  assert.equal(await service.autoCallTick(), 0);
  assert.equal(ari.ops.filter((op) => op.type === "originate").length, 0);
  assert.equal(repo.state.autoJobs[0].state, "pending");
});

test("dialer: a due job is dialled once with the autocall app arguments", async () => {
  const ctx = setupAuto();
  await ctx.service.queueAutoCall({ orderIds: [42] });
  const { started, job, callId } = await dialAndAnswer(ctx);
  assert.equal(started, 1);
  const originate = ctx.ari.ops.find((op) => op.type === "originate");
  assert.deepEqual(originate.appArgs, ["autocall", String(callId), String(job.Id)]);
  assert.equal(originate.endpoint, "PJSIP/trunk/8801711111111"); // numbers are dialled as 8801XXXXXXXXX
  assert.equal(ctx.repo.state.autoJobs[0].state, "calling");
  assert.equal(ctx.repo.state.autoJobs[0].attempts, 1);
  // Nothing else is dialled while the call is running.
  assert.equal(await ctx.service.autoCallTick(), 0);
  // The customer never answers: the leg goes away and the attempt is counted as failed.
  await ctx.service.handleChannelGone({ id: originate.id });
  assert.equal(ctx.repo.state.autoJobs[0].state, "pending");
});

test("key 1 confirms the order through the Change Status code and writes the note", async () => {
  const ctx = setupAuto();
  await ctx.service.queueAutoCall({ orderIds: [42] });
  const { pending, channel } = await dialAndAnswer(ctx);
  await ctx.service.handleDtmf({ digit: "1" }, channel);
  await pending;
  assert.deepEqual(ctx.orderStatus.updates, [{ orderId: 42, status: "confirmed", actorUserId: null }]);
  assert.equal(ctx.repo.state.autoJobs[0].state, "done");
  assert.equal(ctx.repo.state.autoJobs[0].last_result, "customer_confirmed");
  assert.equal(ctx.repo.state.calls[0].result, "customer_confirmed");
  assert.equal(ctx.repo.state.orders[0].adminNotes[0].text, "Auto Call-এ কনফার্ম");
});

test("key 2 cancels the order and the note says Auto Call-এ বাতিল", async () => {
  const ctx = setupAuto();
  await ctx.service.queueAutoCall({ orderIds: [42] });
  const { pending, channel } = await dialAndAnswer(ctx);
  await ctx.service.handleDtmf({ digit: "2" }, channel);
  await pending;
  assert.deepEqual(ctx.orderStatus.updates, [{ orderId: 42, status: "cancelled", actorUserId: null }]);
  assert.equal(ctx.repo.state.orders[0].adminNotes[0].text, "Auto Call-এ বাতিল");
  assert.equal(ctx.repo.state.autoJobs[0].last_result, "customer_cancelled");
});

test("no key: the prompt is played twice, then the next attempt is scheduled; after the last attempt the order gets the no-answer status and a callback", async () => {
  const ctx = setupAuto({ autoOverrides: { maxAttempts: 2 } });
  await ctx.service.queueAutoCall({ orderIds: [42] });

  const first = await dialAndAnswer(ctx);
  await first.pending;
  const plays = ctx.ari.ops.filter((op) => op.type === "play");
  // Two rounds of the full prompt (intro, 4 digits, total, 4 amount clips, outro = 12 clips).
  assert.equal(plays.length, 24);
  assert.equal(plays[0].media, "sound:/srv/audio/autocall/intro");
  assert.equal(ctx.repo.state.autoJobs[0].state, "pending");
  assert.ok(ctx.repo.state.autoJobs[0].next_attempt_at);
  assert.equal(ctx.orderStatus.updates.length, 0);

  // Second attempt is due now (the retry gap is in the past for this test).
  ctx.repo.state.autoJobs[0].next_attempt_at = new Date(0);
  const second = await dialAndAnswer(ctx);
  await second.pending;
  assert.equal(ctx.repo.state.autoJobs[0].state, "no_answer");
  assert.equal(ctx.repo.state.autoJobs[0].attempts, 2);
  assert.deepEqual(ctx.orderStatus.updates, [{ orderId: 42, status: "call_receive_kore_nah", actorUserId: null }]);
  assert.equal(ctx.repo.state.callbacks.length, 1);
  assert.equal(ctx.repo.state.callbacks[0].reason, "missed");
  assert.equal(ctx.repo.state.callbacks[0].status, "open");
  assert.match(ctx.repo.state.orders[0].adminNotes.at(-1).text, /2 বার চেষ্টা করেও ধরেননি/);
});

test("key 3 rings the free agents with the popup marked as an Auto Call; with nobody free the order goes to callbacks", async () => {
  const ctx = setupAuto();
  await ctx.service.queueAutoCall({ orderIds: [42] });
  const { pending, channel, callId } = await dialAndAnswer(ctx);
  await ctx.service.handleDtmf({ digit: "3" }, channel);
  const ringing = ctx.ari.ops.filter((op) => op.type === "originate" && op.appArgs[0] === "inbound-agent");
  assert.deepEqual(ringing.map((op) => op.endpoint).sort(), ["PJSIP/1001", "PJSIP/1002"]);
  const popup = ctx.emitter.events.find((e) => e.eventName === "incoming_call");
  assert.equal(popup.payload.callId, callId);
  assert.equal(popup.payload.autoCall, true);
  assert.equal(ctx.repo.state.autoJobs[0].state, "handed_to_agent");
  // Let the transfer finish (nobody answers in this test; the phone timeout is not run).
  await service_end(ctx, channel);
  await pending;

  const none = setupAuto({ presenceOnline: false });
  await none.service.queueAutoCall({ orderIds: [42] });
  const second = await dialAndAnswer(none);
  await none.service.handleDtmf({ digit: "3" }, second.channel);
  await second.pending;
  assert.equal(none.repo.state.autoJobs[0].state, "no_agent");
  assert.equal(none.repo.state.callbacks.length, 1);
});

// Ends the transferred call the way a hang-up would, so the test does not leave timers behind.
const service_end = async (ctx, channel) => {
  await ctx.service.handleChannelGone({ id: channel.id });
};

test("a call from an agent since the order was queued cancels the auto call", async () => {
  const ctx = setupAuto();
  await ctx.service.queueAutoCall({ orderIds: [42] });
  await ctx.repo.createCall({
    direction: "outbound", status: "completed", order_id: 42, agent_user_id: 7,
    customer_phone: "01711111111", started_at: new Date("2026-12-23T10:30:00Z"),
  });
  assert.equal(await ctx.service.autoCallTick(), 0);
  assert.equal(ctx.ari.ops.filter((op) => op.type === "originate").length, 0);
  assert.equal(ctx.repo.state.autoJobs[0].state, "skipped");
  assert.equal(ctx.repo.state.autoJobs[0].last_result, "agent_called");
});

test("report: cards count the queue, and retry puts the no-answer orders back", async () => {
  const ctx = setupAuto();
  ctx.repo.state.autoJobs.push(
    { Id: 1, order_id: 42, state: "done", last_result: "customer_confirmed", attempts: 1 },
    { Id: 2, order_id: 42, state: "done", last_result: "customer_cancelled", attempts: 1 },
    { Id: 3, order_id: 42, state: "handed_to_agent", last_result: "agent", attempts: 1 },
    { Id: 4, order_id: 42, state: "no_answer", last_result: "no_answer", attempts: 3 },
    { Id: 5, order_id: 42, state: "pending", attempts: 0 },
  );
  const report = await ctx.service.autoCallReport({});
  assert.deepEqual(report.summary, { total: 5, confirmed: 1, cancelled: 1, handedToAgent: 1, noAnswer: 1, running: 1 });
  assert.equal(report.rows.length, 5);
  assert.equal(report.rows[0].invoiceId, "1205");

  const retry = await ctx.service.retryAutoNoAnswer();
  assert.equal(retry.requeued, 1);
  assert.equal(ctx.repo.state.autoJobs[3].state, "pending");
});

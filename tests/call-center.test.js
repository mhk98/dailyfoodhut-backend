const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeBdPhone, toE164 } = require("../app/modules/callCenter/phone");
const { validateSettingsInput, normalizeSettings, DEFAULT_RESULT_STATUS_MAP } = require("../app/modules/callCenter/callCenter.settings");
const { createCallCenterService } = require("../app/modules/callCenter/callCenter.service");
const {
  createFakeAri,
  createFakeRepo,
  createFakeOrderStatus,
  createFakeEmitter,
  createClock,
  DEFAULT_TEST_SETTINGS,
} = require("./helpers/callCenterFakes");

const AGENTS = [
  { user_id: 7, extension: "1001", enabled: true },
  { user_id: 8, extension: "1002", enabled: true },
];
const USERS = [
  { Id: 7, name: "Agent One" },
  { Id: 8, name: "Agent Two" },
];
const ORDER = { Id: 42, orderId: "DFH-000042", customerName: "Rahim", customerPhone: "01711111111", status: "pending" };
const STATUS_KEYS = ["confirmed", "cancelled", "on_hold", "call_receive_kore_nah", "pending"];
const SILENT = { log() {}, warn() {}, error() {} };

// Builds a service wired to fakes. Each test gets its own fakes.
const setup = (overrides = {}) => {
  const ari = createFakeAri();
  const emitter = createFakeEmitter();
  const orderStatus = createFakeOrderStatus();
  const repo = createFakeRepo({
    settings: DEFAULT_TEST_SETTINGS,
    agents: AGENTS,
    users: USERS,
    orders: [{ ...ORDER }],
    customers: [{ Id: 5, phone: "01711111111", name: "Rahim Customer" }],
    statusKeys: STATUS_KEYS,
    ...overrides.repo,
  });
  const service = createCallCenterService({
    repo,
    ari,
    emit: emitter.emit,
    orderStatus,
    logger: SILENT,
    presence: overrides.presence,
    now: createClock(),
    agentTimeoutMs: overrides.agentTimeoutMs ?? 60000,
    agentDialTemplate: "PJSIP/{extension}",
    customerDialTemplate: "PJSIP/trunk/{phone}",
  });
  return { ari, emitter, orderStatus, repo, service };
};

// Channel ids the service asked ARI to originate, in order. Ids come from the fake, not guessed.
const legIds = (ari) => ari.ops.filter((op) => op.type === "originate").map((op) => op.id);
const originateOps = (ari) => ari.ops.filter((op) => op.type === "originate");

const inboundChannel = { id: "cust-1", caller: { number: "+8801711111111" } };

// ---------- phone ----------

test("phone: every common form normalizes to 8801XXXXXXXXX", () => {
  for (const input of ["01711111111", "+8801711111111", "8801711111111", "008801711111111", "1711111111", " 017-1111-1111 "]) {
    assert.equal(normalizeBdPhone(input), "8801711111111", input);
  }
  assert.equal(toE164("8801711111111"), "+8801711111111");
});

test("phone: non-mobile values are rejected", () => {
  for (const input of ["", "0171111", "02123456789", "abc", "01211111111", null]) {
    assert.equal(normalizeBdPhone(input), null, String(input));
  }
});

// ---------- settings ----------

test("settings: defaults fill every result code; the stored map wins where set", () => {
  const s = normalizeSettings({ resultStatusMap: { busy: "packaging" } });
  assert.equal(s.resultStatusMap.busy, "packaging");
  assert.equal(s.resultStatusMap.customer_confirmed, DEFAULT_RESULT_STATUS_MAP.customer_confirmed);
  assert.equal(s.officeHours.start, "10:00");
});

test("settings: bad business number and bad time are reported", () => {
  const bad = validateSettingsInput({ businessNumber: "09x", officeHours: { start: "25:00", end: "22:00" } });
  assert.ok(bad.errors.length >= 2);
  const good = validateSettingsInput({ businessNumber: "096 1234 5678", officeHours: { start: "09:30", end: "21:00" } });
  assert.equal(good.settings.businessNumber, "09612345678");
});

// ---------- inbound ----------

test("inbound: caller is parked in a bridge and every enabled agent is rung and notified", async () => {
  const { ari, emitter, service, repo } = setup();
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);

  const [call] = repo.state.calls;
  assert.equal(call.direction, "inbound");
  assert.equal(call.status, "ringing");
  assert.equal(call.order_id, 42, "matched the caller's latest order");
  assert.equal(call.customer_id, 5, "matched the caller's customer");
  assert.ok(ari.ops.some((op) => op.type === "answer" && op.channelId === "cust-1"));
  assert.equal(originateOps(ari).length, 2, "one leg per enabled agent");
  assert.deepEqual(
    emitter.events.filter((e) => e.eventName === "incoming_call").map((e) => e.userId).sort(),
    [7, 8],
  );
  const payload = emitter.events.find((e) => e.eventName === "incoming_call").payload;
  assert.equal(payload.invoiceId, "DFH-000042");
  assert.equal(payload.customerName, "Rahim Customer");
  // The caller hangs up, so the call ends and its timeout timer is cleared.
  await service.handleChannelGone({ id: "cust-1" });
});

test("inbound: first agent to answer joins the caller, the other phone stops, call_answered goes to that agent", async () => {
  const { ari, emitter, service, repo } = setup();
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  const [legA, legB] = legIds(ari);
  const callId = repo.state.calls[0].Id;

  await service.handleStasisStart({ args: ["inbound-agent", String(callId), "7"] }, { id: legA });

  const row = repo.state.calls[0];
  assert.equal(row.status, "answered");
  assert.equal(row.agent_user_id, 7);
  assert.ok(ari.hangups.includes(legB), "the second agent phone was stopped");
  assert.ok(ari.ops.some((op) => op.type === "addToBridge" && op.channelId === legA));
  assert.deepEqual(emitter.events.filter((e) => e.eventName === "call_answered").map((e) => e.userId), [7]);

  // A second agent answering late is turned away, not bridged.
  await service.handleStasisStart({ args: ["inbound-agent", String(callId), "8"] }, { id: legB });
  assert.ok(ari.hangups.filter((id) => id === legB).length >= 1);
  assert.ok(!ari.ops.some((op) => op.type === "addToBridge" && op.channelId === legB));
});

test("inbound: caller hangs up after talking -> completed with duration and call_ended to the agent", async () => {
  const { ari, emitter, service, repo } = setup();
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  const callId = repo.state.calls[0].Id;
  const legA = legIds(ari)[0];
  await service.handleStasisStart({ args: ["inbound-agent", String(callId), "7"] }, { id: legA });

  await service.handleChannelGone({ id: "cust-1" });

  const row = repo.state.calls[0];
  assert.equal(row.status, "completed");
  assert.ok(row.duration_sec >= 1);
  assert.ok(row.ended_at);
  const ended = emitter.events.filter((e) => e.eventName === "call_ended");
  assert.equal(ended.length, 1);
  assert.equal(ended[0].userId, 7);
  assert.equal(ended[0].payload.status, "completed");
});

test("inbound: nobody answers -> missed, an open callback is created, and the caller is released", async () => {
  const { ari, service, repo } = setup();
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  const [legA, legB] = legIds(ari);

  await service.handleChannelGone({ id: legA });
  assert.equal(repo.state.calls[0].status, "ringing", "one agent still ringing");
  await service.handleChannelGone({ id: legB });

  assert.equal(repo.state.calls[0].status, "missed");
  assert.equal(repo.state.callbacks.length, 1);
  assert.equal(repo.state.callbacks[0].reason, "missed");
  assert.equal(repo.state.callbacks[0].status, "open");
  assert.ok(ari.hangups.includes("cust-1"), "the caller is hung up");
});

test("inbound: no answer before the timeout -> missed", async () => {
  const { service, repo } = setup({ agentTimeoutMs: 20 });
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(repo.state.calls[0].status, "missed");
  assert.equal(repo.state.callbacks.length, 1);
});

test("inbound: no enabled agent -> missed straight away", async () => {
  const { service, repo } = setup({ repo: { agents: [] } });
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  assert.equal(repo.state.calls[0].status, "missed");
});

test("legs for a call we no longer track are hung up", async () => {
  const { ari, service } = setup();
  await service.handleStasisStart({ args: ["inbound-agent", "999", "7"] }, { id: "ghost" });
  assert.deepEqual(ari.hangups, ["ghost"]);
});

// ---------- outbound (click-to-call) ----------

test("outbound: agent is rung first, then the customer is dialled with the business number", async () => {
  const { ari, service, repo } = setup();
  const result = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  assert.equal(result.status, "ringing");
  const [agentLeg] = originateOps(ari);
  assert.equal(agentLeg.endpoint, "PJSIP/1001");
  assert.equal(agentLeg.callerId, "09612345678");
  assert.equal(repo.state.calls[0].direction, "outbound");
  assert.equal(repo.state.calls[0].agent_user_id, 7);

  await service.handleStasisStart({ args: ["outbound-agent", String(result.callId), "7"] }, { id: agentLeg.id });

  const customerLeg = originateOps(ari)[1];
  assert.equal(customerLeg.endpoint, "PJSIP/trunk/8801711111111");
  assert.equal(customerLeg.callerId, "09612345678");
  assert.deepEqual(customerLeg.appArgs, ["outbound-customer", String(result.callId)]);
});

test("outbound: customer answers -> call answered; ends as completed when the customer hangs up", async () => {
  const { ari, emitter, service, repo } = setup();
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  const agentLeg = legIds(ari)[0];
  await service.handleStasisStart({ args: ["outbound-agent", String(callId), "7"] }, { id: agentLeg });
  const customerLeg = legIds(ari)[1];
  await service.handleStasisStart({ args: ["outbound-customer", String(callId)] }, { id: customerLeg });

  assert.equal(repo.state.calls[0].status, "answered");
  assert.ok(emitter.events.some((e) => e.eventName === "call_answered" && e.userId === 7));

  await service.handleChannelGone({ id: customerLeg });
  assert.equal(repo.state.calls[0].status, "completed");
  assert.ok(emitter.events.some((e) => e.eventName === "call_ended" && e.userId === 7));
});

test("outbound: customer never answers -> no_answer", async () => {
  const { ari, service, repo } = setup();
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  await service.handleStasisStart({ args: ["outbound-agent", String(callId), "7"] }, { id: legIds(ari)[0] });
  // The customer leg is dialled, rings, and goes away without being answered.
  await service.handleChannelGone({ id: legIds(ari)[1] });
  assert.equal(repo.state.calls[0].status, "no_answer");
});

test("outbound: agent never answers -> no_answer, and no customer is dialled", async () => {
  const { ari, service, repo } = setup();
  await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  await service.handleChannelGone({ id: legIds(ari)[0] });
  assert.equal(repo.state.calls[0].status, "no_answer");
  assert.equal(originateOps(ari).length, 1);
});

test("outbound: refused when the agent is not enabled, no business number, the phone is invalid, or the order is missing", async () => {
  const disabled = setup({ repo: { agents: [{ user_id: 7, extension: "1001", enabled: false }] } });
  await assert.rejects(disabled.service.originateForOrder({ orderId: 42, agentUserId: 7 }), (e) => e.statusCode === 403);

  const noNumber = setup({ repo: { settings: { businessNumber: "" } } });
  await assert.rejects(noNumber.service.originateForOrder({ orderId: 42, agentUserId: 7 }), (e) => e.statusCode === 400);

  const badPhone = setup({ repo: { orders: [{ ...ORDER, customerPhone: "0211" }] } });
  await assert.rejects(badPhone.service.originateForOrder({ orderId: 42, agentUserId: 7 }), (e) => e.statusCode === 400);

  const missing = setup();
  await assert.rejects(missing.service.originateForOrder({ orderId: 999, agentUserId: 7 }), (e) => e.statusCode === 404);
});

// ---------- outcome -> order status ----------

test("outcome: customer_confirmed moves the order to Confirmed and records the last result", async () => {
  const { orderStatus, service, repo } = setup();
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  const out = await service.recordOutcome({ callId, result: "customer_confirmed", note: "  ok  ", actorUserId: 7 });
  assert.equal(out.statusChanged, true);
  assert.deepEqual(orderStatus.updates, [{ orderId: 42, status: "confirmed", actorUserId: 7 }]);
  assert.equal(repo.state.orders[0].last_call_result, "customer_confirmed");
  assert.equal(repo.state.notes[0].note, "ok", "note is trimmed");
});

test("outcome: no answer / busy / switched off -> Call Receive kore Nah; callback_later -> On Hold + callback", async () => {
  const { orderStatus, service, repo } = setup();
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  await service.recordOutcome({ callId, result: "busy", actorUserId: 7 });
  await service.recordOutcome({ callId, result: "switched_off", actorUserId: 7 });
  await service.recordOutcome({ callId, result: "callback_later", dueAt: "2026-12-24T12:00:00+06:00", actorUserId: 7 });
  assert.deepEqual(orderStatus.updates.map((u) => u.status), ["call_receive_kore_nah", "call_receive_kore_nah", "on_hold"]);
  assert.equal(repo.state.callbacks.length, 1);
  assert.equal(repo.state.callbacks[0].reason, "later");
});

test("outcome: a mapped status that does not exist is not applied, with a warning", async () => {
  const { orderStatus, service } = setup({ repo: { statusKeys: ["pending"] } });
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  const out = await service.recordOutcome({ callId, result: "no_answer", actorUserId: 7 });
  assert.equal(out.statusChanged, false);
  assert.match(out.warning, /call_receive_kore_nah/);
  assert.equal(orderStatus.updates.length, 0);
});

test("outcome: unknown result code is rejected; unknown call is 404", async () => {
  const { service } = setup();
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  await assert.rejects(service.recordOutcome({ callId, result: "maybe", actorUserId: 7 }), (e) => e.statusCode === 400);
  await assert.rejects(service.recordOutcome({ callId: 9999, result: "busy", actorUserId: 7 }), (e) => e.statusCode === 404);
});

// ---------- agents ----------

test("agents: enabling needs an extension of 3-6 digits; a duplicate extension is 409", async () => {
  const { service } = setup();
  await assert.rejects(service.saveAgent({ userId: 7, extension: "", enabled: true }), (e) => e.statusCode === 400);
  await assert.rejects(service.saveAgent({ userId: 7, extension: "ab", enabled: false }), (e) => e.statusCode === 400);
  await assert.rejects(service.saveAgent({ userId: 8, extension: "1001", enabled: true }), (e) => e.statusCode === 409);
  const saved = await service.saveAgent({ userId: 9, extension: "1003", enabled: true });
  assert.equal(saved.extension, "1003");
});

// ---------- presence, assignment, caller popup, notes ----------

const onlyOnline = (...ids) => ({ isOnline: (id) => ids.includes(id) });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("inbound: the agent on the order rings first; the others ring only after the timeout", async () => {
  const { ari, service } = setup({
    agentTimeoutMs: 40,
    presence: onlyOnline(7, 8),
    repo: { orders: [{ ...ORDER, assignedEmployeeId: 8 }] },
  });
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  assert.deepEqual(originateOps(ari).map((op) => op.appArgs[2]), ["8"]);
  await wait(60);
  assert.deepEqual(originateOps(ari).map((op) => op.appArgs[2]), ["8", "7"]);
  await service.handleChannelGone({ id: "cust-1" });
});

test("inbound: only online agents ring; with nobody online the call is missed and a callback is opened", async () => {
  const { ari, service, repo } = setup({ presence: onlyOnline(8) });
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  assert.deepEqual(originateOps(ari).map((op) => op.appArgs[2]), ["8"], "agent 7 is enabled but offline");

  const offline = setup({ presence: onlyOnline() });
  await offline.service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  assert.equal(originateOps(offline.ari).length, 0);
  assert.equal(offline.repo.state.calls[0].status, "missed");
  assert.equal(offline.repo.state.callbacks.length, 1);
  await service.handleChannelGone({ id: "cust-1" });
});

test("inbound: payload carries the caller history for the popup, and marks a new number", async () => {
  const orders = [
    { ...ORDER, Id: 42, status: "pending", totalBill: 700 },
    { ...ORDER, Id: 40, status: "delivered", totalBill: 500 },
    { ...ORDER, Id: 39, status: "cancelled", totalBill: 300 },
  ];
  const { emitter, service } = setup({ presence: onlyOnline(7, 8), repo: { orders } });
  await service.handleStasisStart({ args: ["inbound-customer"] }, inboundChannel);
  const payload = emitter.events.find((e) => e.eventName === "incoming_call").payload;
  assert.equal(payload.isNewCustomer, false);
  assert.equal(payload.profile.totalOrders, 3);
  assert.equal(payload.profile.delivered, 1);
  assert.equal(payload.profile.cancelled, 1);
  assert.equal(payload.profile.totalAmount, 1500);
  assert.deepEqual(payload.profile.activeOrders.map((o) => o.id), [42]);
  assert.equal(payload.order.id, 42);
  await service.handleChannelGone({ id: "cust-1" });

  const fresh = setup({ presence: onlyOnline(7, 8), repo: { orders: [] } });
  await fresh.service.handleStasisStart({ args: ["inbound-customer"] }, { id: "cust-2", caller: { number: "+8801999999999" } });
  const freshPayload = fresh.emitter.events.find((e) => e.eventName === "incoming_call").payload;
  assert.equal(freshPayload.isNewCustomer, true);
  assert.equal(freshPayload.order, null);
  await fresh.service.handleChannelGone({ id: "cust-2" });
});

test("outbound: an offline agent is refused with 403 (the page then falls back to tel:)", async () => {
  const { service, ari } = setup({ presence: onlyOnline() });
  await assert.rejects(service.originateForOrder({ orderId: 42, agentUserId: 7 }), (e) => e.statusCode === 403);
  assert.equal(originateOps(ari).length, 0);
});

test("outcome: other changes no order status but the note is added to the order NOTES", async () => {
  const { service, orderStatus, repo } = setup({ presence: onlyOnline(7, 8) });
  const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
  await service.recordOutcome({ callId, result: "other", note: "কাস্টমার বাইরে আছেন", actorUserId: 7 });
  assert.equal(orderStatus.updates.length, 0);
  assert.equal(repo.state.orders[0].adminNotes.length, 1);
  assert.match(repo.state.orders[0].adminNotes[0].text, /কাস্টমার বাইরে আছেন/);
});

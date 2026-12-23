// Runs a call scenario locally with fake ARI events. No Asterisk, no database, no network.
//
//   node tools/callcenter-fake-events.js inbound     caller rings, agent 1001 answers, caller hangs up
//   node tools/callcenter-fake-events.js missed      caller rings, nobody answers
//   node tools/callcenter-fake-events.js outbound    agent clicks call, agent answers, customer answers
//
// It prints every ARI operation the service asks for and every socket event it would send.
const { createCallCenterService } = require("../app/modules/callCenter/callCenter.service");
const {
  createFakeAri,
  createFakeRepo,
  createFakeOrderStatus,
  createFakeEmitter,
  createClock,
  DEFAULT_TEST_SETTINGS,
} = require("../tests/helpers/callCenterFakes");

const scenario = process.argv[2] || "inbound";
const SCENARIOS = ["inbound", "missed", "outbound"];
if (!SCENARIOS.includes(scenario)) {
  console.error(`Unknown scenario "${scenario}". Use one of: ${SCENARIOS.join(", ")}`);
  process.exit(1);
}

const ari = createFakeAri();
const emitter = createFakeEmitter();
const repo = createFakeRepo({
  settings: DEFAULT_TEST_SETTINGS,
  agents: [
    { user_id: 7, extension: "1001", enabled: true },
    { user_id: 8, extension: "1002", enabled: true },
  ],
  users: [
    { Id: 7, name: "Agent One" },
    { Id: 8, name: "Agent Two" },
  ],
  orders: [{ Id: 42, orderId: "DFH-000042", customerName: "Rahim", customerPhone: "01711111111", status: "pending" }],
  customers: [{ Id: 5, phone: "01711111111", name: "Rahim Customer" }],
  statusKeys: ["confirmed", "cancelled", "on_hold", "call_receive_kore_nah", "pending"],
});
const orderStatus = createFakeOrderStatus();
const service = createCallCenterService({
  repo,
  ari,
  emit: emitter.emit,
  orderStatus,
  logger: console,
  now: createClock(),
  agentTimeoutMs: 1000,
});

const step = (title) => console.log(`\n── ${title}`);
const show = (label, value) => console.log(`   ${label}: ${JSON.stringify(value)}`);

const printOps = (from) => {
  ari.ops.slice(from).forEach((op) => console.log(`   ARI ${op.type}`, JSON.stringify(op)));
};
const printEvents = (from) => {
  emitter.events.slice(from).forEach((e) => console.log(`   SOCKET user ${e.userId} ${e.eventName}`, JSON.stringify(e.payload)));
};

const run = async () => {
  if (scenario === "inbound" || scenario === "missed") {
    step("Caller 01711111111 dials the business number");
    let mark = ari.ops.length;
    const eventMark = emitter.events.length;
    await service.handleStasisStart({ args: ["inbound-customer"] }, { id: "cust-1", caller: { number: "+8801711111111" } });
    printOps(mark);
    printEvents(eventMark);

    const legs = ari.ops.filter((op) => op.type === "originate").map((op) => op.id);
    const callId = repo.state.calls[0].Id;

    if (scenario === "inbound") {
      step("Agent 1001 answers");
      mark = ari.ops.length;
      const eventMark2 = emitter.events.length;
      await service.handleStasisStart({ args: ["inbound-agent", String(callId), "7"] }, { id: legs[0] });
      printOps(mark);
      printEvents(eventMark2);

      step("Caller hangs up");
      const eventMark3 = emitter.events.length;
      await service.handleChannelGone({ id: "cust-1" });
      printEvents(eventMark3);
    } else {
      step("Nobody answers; both agent phones go to voicemail/timeout");
      const eventMark2 = emitter.events.length;
      await service.handleChannelGone({ id: legs[0] });
      await service.handleChannelGone({ id: legs[1] });
      printEvents(eventMark2);
    }
  } else {
    step("Agent 1001 clicks call on order DFH-000042");
    let mark = ari.ops.length;
    const { callId } = await service.originateForOrder({ orderId: 42, agentUserId: 7 });
    printOps(mark);
    const agentLeg = ari.ops.find((op) => op.type === "originate").id;

    step("Agent answers their phone");
    mark = ari.ops.length;
    await service.handleStasisStart({ args: ["outbound-agent", String(callId), "7"] }, { id: agentLeg });
    printOps(mark);
    const customerLeg = ari.ops.filter((op) => op.type === "originate")[1].id;

    step("Customer answers");
    const eventMark = emitter.events.length;
    await service.handleStasisStart({ args: ["outbound-customer", String(callId)] }, { id: customerLeg });
    printEvents(eventMark);

    step("Agent records outcome: customer confirmed");
    const out = await service.recordOutcome({ callId, result: "customer_confirmed", note: "Morning delivery", actorUserId: 7 });
    show("result", out);
    show("order status updates", orderStatus.updates);

    step("Customer hangs up");
    const eventMark2 = emitter.events.length;
    await service.handleChannelGone({ id: customerLeg });
    printEvents(eventMark2);
  }

  step("Call records");
  repo.state.calls.forEach((c) =>
    show(`call ${c.Id}`, { direction: c.direction, status: c.status, duration_sec: c.duration_sec, result: c.result ?? null }),
  );
  if (repo.state.callbacks.length) show("callbacks", repo.state.callbacks.map((c) => ({ reason: c.reason, status: c.status })));
};

run().catch((error) => {
  console.error("Scenario failed:", error);
  process.exit(1);
});

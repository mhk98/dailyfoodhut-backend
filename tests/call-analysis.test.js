const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_SCORING_RULES, validateScoringRules, computeScore } = require("../app/modules/callCenter/analysis/scoring");
const { createClaudeAnalyzer } = require("../app/modules/callCenter/analysis/claude");
const { createTranscriber } = require("../app/modules/callCenter/analysis/transcribe");
const { createAnalysisPipeline } = require("../app/modules/callCenter/callCenter.analysis");
const { createCallCenterService } = require("../app/modules/callCenter/callCenter.service");
const { createFakeAri, createFakeRepo, createFakeOrderStatus, createFakeEmitter, createClock, DEFAULT_TEST_SETTINGS } = require("./helpers/callCenterFakes");

const SILENT = { log() {}, warn() {}, error() {} };
const RULES = DEFAULT_SCORING_RULES.map((r) => ({ ...r, active: true }));

test("scoring: the default rules add up to 100 and bad lists are refused", () => {
  assert.equal(DEFAULT_SCORING_RULES.reduce((sum, r) => sum + r.points, 0), 100);
  assert.deepEqual(validateScoringRules(DEFAULT_SCORING_RULES).rules.length, 6);
  assert.match(validateScoringRules([{ code: "a_b", label: "x", points: 90 }]).errors[0], /১০০/);
  assert.match(validateScoringRules([{ code: "Bad Code", label: "x", points: 100 }]).errors[0], /কোড/);
  const dup = validateScoringRules([{ code: "a_b", label: "x", points: 50 }, { code: "a_b", label: "y", points: 50 }]);
  assert.ok(dup.errors.some((e) => /একাধিকবার/.test(e)));
});

test("scoring: points per rule are clamped and the score is out of 100", () => {
  const result = computeScore(RULES, [
    { code: "greeting_intro", awarded: 50 }, // clamped to 10
    { code: "product_weight", awarded: 20 },
    { code: "address_phone", awarded: 0 },
  ], { blame: "agent" });
  assert.equal(result.detail.find((d) => d.code === "greeting_intro").awarded, 10);
  assert.equal(result.score, Math.round(((10 + 20) / 100) * 100));
});

test("scoring: an angry customer about the courier or the product does not cut the agent's score", () => {
  const ai = [{ code: "polite", awarded: 0, external: true, reason: "কুরিয়ার দেরিতে" }];
  const courier = computeScore(RULES, ai, { blame: "courier" });
  assert.equal(courier.detail.find((d) => d.code === "polite").awarded, 20);
  const product = computeScore(RULES, ai, { blame: "product" });
  assert.equal(product.detail.find((d) => d.code === "polite").awarded, 20);
  // When the agent is the cause, the AI's "external" flag is not trusted.
  const agent = computeScore(RULES, ai, { blame: "agent" });
  assert.equal(agent.detail.find((d) => d.code === "polite").awarded, 0);
});

test("transcription: the provider is chosen by name and keys come from the environment", async () => {
  assert.throws(() => createTranscriber({ provider: "openai", env: {} }), /OPENAI_API_KEY/);
  assert.throws(() => createTranscriber({ provider: "google", env: {} }), /GOOGLE_SPEECH_API_KEY/);
  assert.equal(createTranscriber({ provider: "google", env: { GOOGLE_SPEECH_API_KEY: "k" } }).name, "google");
  assert.equal(createTranscriber({ provider: "openai", env: { OPENAI_API_KEY: "k" } }).name, "openai");
  assert.throws(() => createTranscriber({ provider: "other", env: {} }), /অজানা/);
});

test("claude: the model comes from ANTHROPIC_MODEL and the JSON answer is read", async () => {
  let sent = null;
  const fetchImpl = async (url, opts) => {
    sent = { url, opts, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ content: [{ type: "text", text: 'জবাব: {"summary":"ঠিক আছে","blame":"none","rules":[]}' }] }) };
  };
  const analyzer = createClaudeAnalyzer({ apiKey: "key", model: "test-model", fetchImpl });
  const out = await analyzer.analyze({ transcript: "হ্যালো" });
  assert.equal(sent.body.model, "test-model");
  assert.equal(sent.opts.headers["x-api-key"], "key");
  assert.equal(out.summary, "ঠিক আছে");
  await assert.rejects(createClaudeAnalyzer({ apiKey: "", model: "m" }).analyze({}), /ANTHROPIC_API_KEY/);
});

const pipelineSetup = ({ duration = 120, transcript = "হ্যালো, অর্ডারটি কনফার্ম।", analyzeResult, recording = "callcenter-1.wav" } = {}) => {
  const repo = createFakeRepo({ settings: { ...DEFAULT_TEST_SETTINGS, analysis: { enabled: true, dailyLimit: 300, notice: true } }, orders: [{ Id: 42, orderId: "1205", customerPhone: "01711111111", status: "pending", totalBill: 900, customerArea: "Dhanmondi", note: JSON.stringify({ __frontendOrder: true, customerAddress: "House 5, Road 7" }) }] });
  repo.state.calls.push({ Id: 1, direction: "outbound", agent_user_id: 7, order_id: 42, customer_phone: "01711111111", duration_sec: duration, recording_url: recording, status: "completed", started_at: new Date() });
  const seen = { transcribed: 0, analyzed: [] };
  const pipeline = createAnalysisPipeline({
    repo,
    transcriber: { name: "fake", transcribe: async () => { seen.transcribed += 1; return transcript; } },
    analyzer: {
      model: "m",
      analyze: async (input) => { seen.analyzed.push(input); return analyzeResult || { summary: "কনফার্ম হয়েছে", sentiment: "positive", blame: "none", rules: RULES.map((r) => ({ code: r.code, awarded: r.points })), missed_opportunity: "পরের অর্ডারের কথা বলা হয়নি" }; },
    },
    recordingPath: (name) => (name ? `/rec/${name}` : null),
    fileExists: () => true,
    logger: SILENT,
    retryWaitsMs: [],
  });
  return { repo, pipeline, seen };
};

test("pipeline: calls under 10 seconds are skipped and never sent anywhere", async () => {
  const { pipeline, seen, repo } = pipelineSetup({ duration: 9 });
  assert.deepEqual(await pipeline.run(1), { status: "skipped:short" });
  assert.equal(seen.transcribed, 0);
  assert.equal(repo.state.analyses, undefined);
});

test("pipeline: a call with no recording file is skipped", async () => {
  const { repo, seen } = pipelineSetup();
  const pipeline = createAnalysisPipeline({
    repo,
    transcriber: { name: "fake", transcribe: async () => { seen.transcribed += 1; return "x"; } },
    analyzer: { analyze: async () => ({}) },
    recordingPath: () => "/rec/missing.wav",
    fileExists: () => false,
    logger: SILENT,
    retryWaitsMs: [],
  });
  assert.deepEqual(await pipeline.run(1), { status: "skipped:no_recording" });
  assert.equal(seen.transcribed, 0);
});

test("pipeline: transcript, score and missed opportunity are saved; a manager's score survives a new analysis", async () => {
  const { pipeline, repo, seen } = pipelineSetup();
  const result = await pipeline.run(1);
  assert.equal(result.status, "done");
  assert.equal(result.score, 100);
  const saved = repo.state.analyses[0];
  assert.equal(saved.transcript, "হ্যালো, অর্ডারটি কনফার্ম।");
  assert.equal(saved.raw.missed_opportunity, "পরের অর্ডারের কথা বলা হয়নি");
  assert.equal(saved.raw.provider, "fake");
  assert.equal(seen.analyzed[0].order.invoiceId, "1205");
  assert.equal(seen.analyzed[0].rules.length, 6);

  saved.raw.manager = { score: 40, comment: "ভালো নয়", by: 1, at: "x" };
  saved.score = 40;
  await pipeline.run(1);
  assert.equal(repo.state.analyses[0].score, 40);
  assert.equal(repo.state.analyses[0].raw.manager.comment, "ভালো নয়");
});

test("pipeline: an unknown blame or sentiment is stored as none / null", async () => {
  const { pipeline, repo } = pipelineSetup({ analyzeResult: { blame: "robot", sentiment: "angry", rules: [] } });
  await pipeline.run(1);
  assert.equal(repo.state.analyses[0].raw.blame, "none");
  assert.equal(repo.state.analyses[0].sentiment, null);
});

const serviceSetup = () => {
  const repo = createFakeRepo({
    settings: DEFAULT_TEST_SETTINGS,
    agents: [{ user_id: 7, extension: "1001", enabled: true }, { user_id: 8, extension: "1002", enabled: true }],
    users: [{ Id: 7, name: "Agent One" }, { Id: 8, name: "Agent Two" }],
  });
  const add = (id, agent, status, score, extra = {}) => {
    repo.state.calls.push({ Id: id, direction: "outbound", agent_user_id: agent, customer_phone: "01711111111", status, started_at: new Date("2026-12-23T05:00:00Z"), answered_at: status === "completed" ? new Date() : null, duration_sec: status === "completed" ? 60 : 0, result: extra.result || null });
    if (score !== null) repo.state.analyses = [...(repo.state.analyses || []), { call_id: id, score, summary: "সারাংশ", transcript: "t", raw: { aiScore: score, blame: "agent", missed_opportunity: extra.missed || "" } }];
  };
  add(1, 7, "completed", 80, { result: "customer_confirmed" });
  add(2, 7, "completed", 45);
  add(3, 8, "missed", null);
  add(4, 8, "completed", 90, { missed: "আপসেল করা হয়নি" });
  const service = createCallCenterService({ repo, ari: createFakeAri(), emit: createFakeEmitter().emit, orderStatus: createFakeOrderStatus(), logger: SILENT, now: createClock() });
  return { repo, service };
};

test("report: totals, picked-up rate, average score, the agent table and the lists to look at", async () => {
  const { service } = serviceSetup();
  const report = await service.report({});
  assert.equal(report.total, 4);
  assert.equal(report.pickedPct, 75);
  assert.equal(report.missed, 1);
  assert.equal(report.confirmed, 1);
  assert.equal(report.avgScore, Math.round((80 + 45 + 90) / 3));
  const agentOne = report.agents.find((a) => a.userId === 7);
  assert.equal(agentOne.name, "Agent One");
  assert.equal(agentOne.confirmed, 1);
  assert.equal(agentOne.avgScore, Math.round((80 + 45) / 2));
  assert.deepEqual(report.attention.map((c) => c.callId), [2]);
  assert.equal(report.missedOpportunities.length, 1);
  assert.equal(report.missedOpportunities[0].opportunity, "আপসেল করা হয়নি");
});

test("report: an agent's own report only counts that agent's calls", async () => {
  const { service } = serviceSetup();
  const mine = await service.report({ agentUserId: 8 });
  assert.equal(mine.total, 2);
  assert.equal(mine.agents.length, 1);
  assert.equal(mine.agents[0].userId, 8);
});

test("manager score: must be a whole number 0–100, and it changes the shown score", async () => {
  const { service, repo } = serviceSetup();
  await assert.rejects(service.setManagerAnalysis({ callId: 1, score: 101, comment: "", actorUserId: 1 }), /০–১০০/);
  const row = await service.setManagerAnalysis({ callId: 1, score: 55, comment: "  নতুন মন্তব্য ", actorUserId: 1 });
  assert.equal(row.score, 55);
  assert.equal(row.aiScore, 80);
  assert.equal(row.manager.comment, "নতুন মন্তব্য");
  const list = await service.listCalls({});
  assert.equal(list.rows.find((r) => r.Id === 1).analysis.score, 55);
  await assert.rejects(service.setManagerAnalysis({ callId: 99, score: 50, comment: "", actorUserId: 1 }), /পাওয়া যায়নি/);
});

test("scoring rules: saving a list that does not add to 100 is refused", async () => {
  const { service } = serviceSetup();
  assert.equal((await service.getScoringRules()).length, 6);
  await assert.rejects(service.saveScoringRules([{ code: "one_rule", label: "এক", points: 50, active: true }]), /১০০/);
  const saved = await service.saveScoringRules([{ code: "one_rule", label: "এক", points: 100, active: true }]);
  assert.equal(saved.length, 1);
});

test("dashboard: an agent sees only their own calls; the Auto Call number is for managers", async () => {
  const { service } = serviceSetup();
  const today = "2026-12-23";
  const all = await service.todaySummary({ today });
  assert.equal(all.calls, 4);
  assert.equal(all.missed, 1);
  const mine = await service.todaySummary({ agentUserId: 8, today });
  assert.equal(mine.calls, 2);
  assert.equal(mine.autoConfirmed, null);
});

test("privacy: the address never goes to the AI", async () => {
  const { pipeline, seen } = pipelineSetup();
  await pipeline.run(1);
  const sent = JSON.stringify(seen.analyzed[0]);
  assert.equal(sent.includes("House 5"), false);
  assert.equal(sent.includes("Dhanmondi"), false);
  assert.equal(seen.analyzed[0].order.invoiceId, "1205");
});

test("switch: with analysis off, a scheduled run does nothing, but a manual run still works", async () => {
  const off = pipelineSetup();
  off.repo.state.settings.analysis = { enabled: false, dailyLimit: 300, notice: true };
  assert.deepEqual(await off.pipeline.run(1), { status: "skipped:disabled" });
  assert.equal(off.seen.transcribed, 0);
  assert.equal((await off.pipeline.run(1, { manual: true })).status, "done");
});

test("daily limit: once the day's analyses reach the limit, no more are sent", async () => {
  const { pipeline, repo, seen } = pipelineSetup();
  repo.state.settings.analysis = { enabled: true, dailyLimit: 0, notice: true };
  assert.deepEqual(await pipeline.run(1), { status: "skipped:daily_limit" });
  assert.equal(seen.transcribed, 0);
});

test("a broken AI answer is kept for a look, with no score", async () => {
  const { repo, seen } = pipelineSetup();
  const pipeline = createAnalysisPipeline({
    repo,
    transcriber: { name: "fake", transcribe: async () => { seen.transcribed += 1; return "কথা"; } },
    analyzer: { model: "m", analyze: async () => { const e = new Error("AI উত্তর JSON হিসেবে পড়া যায়নি"); e.rawText = "দুঃখিত, বুঝতে পারিনি"; throw e; } },
    recordingPath: () => "/rec/x.wav",
    fileExists: () => true,
    logger: SILENT,
    retryWaitsMs: [],
  });
  assert.equal((await pipeline.run(1)).status, "failed:parse");
  assert.equal(repo.state.analyses[0].score, null);
  assert.equal(repo.state.analyses[0].raw.rawText, "দুঃখিত, বুঝতে পারিনি");
});

test("speaker labels: diarized words become 'স্পিকার N:' lines", () => {
  const { formatTranscript } = require("../app/modules/callCenter/analysis/transcribe");
  const text = formatTranscript([{ alternatives: [{ transcript: "x", words: [{ word: "হ্যালো", speakerTag: 1 }, { word: "জি", speakerTag: 2 }, { word: "বলুন", speakerTag: 2 }] }] }]);
  assert.equal(text, "স্পিকার 1: হ্যালো\nস্পিকার 2: জি বলুন");
});

test("callbacks: an agent sees own and unassigned ones; a manager sees all; another agent's cannot be called", async () => {
  const { createFakeAri: ariF, createFakeRepo: repoF, createFakeOrderStatus: osF, createFakeEmitter: emF } = require("./helpers/callCenterFakes");
  const repo = repoF({ settings: DEFAULT_TEST_SETTINGS, agents: [{ user_id: 7, extension: "1001", enabled: true }, { user_id: 8, extension: "1002", enabled: true }], users: [{ Id: 7, name: "A" }, { Id: 8, name: "B" }] });
  repo.state.callbacks.push(
    { Id: 1, customer_phone: "01711111111", reason: "missed", status: "open", assigned_agent_user_id: 7 },
    { Id: 2, customer_phone: "01722222222", reason: "missed", status: "open", assigned_agent_user_id: 8 },
    { Id: 3, customer_phone: "01733333333", reason: "missed", status: "open", assigned_agent_user_id: null },
  );
  const service = createCallCenterService({ repo, ari: ariF(), emit: emF().emit, orderStatus: osF(), logger: SILENT, now: createClock(), presence: { isOnline: () => true } });
  const mine = await service.listCallbacks({ tab: "pending", agentUserId: 7 });
  assert.deepEqual(mine.map((r) => r.id).sort(), [1, 3]);
  assert.equal((await service.listCallbacks({ tab: "pending" })).length, 3);
  assert.equal((await service.callbackSummary({ agentUserId: 7 })).pending, 2);
  await assert.rejects(service.originateCallback({ callbackId: 2, agentUserId: 7 }), /অন্য এজেন্টের/);
});

test("report: counts the scores that were not marked down for courier or product", async () => {
  const repo = createFakeRepo({ settings: DEFAULT_TEST_SETTINGS });
  repo.state.calls.push({ Id: 1, direction: "outbound", agent_user_id: 7, customer_phone: "01711111111", status: "completed", started_at: new Date("2026-12-23T05:00:00Z"), answered_at: new Date(), duration_sec: 60 });
  repo.state.analyses = [{ call_id: 1, score: 90, raw: { aiScore: 90, blame: "courier", ruleScores: [{ code: "polite", awarded: 20, max: 20, external: true }, { code: "next_step", awarded: 15, max: 15, external: false }] } }];
  const service = createCallCenterService({ repo, ari: createFakeAri(), emit: createFakeEmitter().emit, orderStatus: createFakeOrderStatus(), logger: SILENT, now: createClock() });
  assert.equal((await service.report({})).externalWaivers, 1);
});

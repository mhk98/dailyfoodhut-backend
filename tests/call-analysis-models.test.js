const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TRANSCRIBE_MODELS, ANALYSIS_MODELS, transcribeModelIds, analysisModelIds } = require("../app/modules/callCenter/analysis/models");
const { normalizeSettings, validateSettingsInput } = require("../app/modules/callCenter/callCenter.settings");
const { createClaudeAnalyzer } = require("../app/modules/callCenter/analysis/claude");
const { createTranscriber } = require("../app/modules/callCenter/analysis/transcribe");
const { createAnalysisPipeline } = require("../app/modules/callCenter/callCenter.analysis");
const { DEFAULT_SCORING_RULES } = require("../app/modules/callCenter/analysis/scoring");
const { createFakeRepo, DEFAULT_TEST_SETTINGS } = require("./helpers/callCenterFakes");

const SILENT = { log() {}, warn() {}, error() {} };

test("model catalog: Google, OpenAI and all Claude models are offered", () => {
  assert.deepEqual(transcribeModelIds("google"), ["default", "latest_long", "latest_short", "phone_call"]);
  assert.deepEqual(transcribeModelIds("openai"), ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"]);
  assert.deepEqual(analysisModelIds(), ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  assert.ok(Object.keys(TRANSCRIBE_MODELS).length === 2 && ANALYSIS_MODELS.length === 4);
});

test("settings: unknown provider or model falls back to a valid choice", () => {
  const a = normalizeSettings({ analysis: { transcribeProvider: "azure", model: "gpt-9" } }).analysis;
  assert.ok(["google", "openai"].includes(a.transcribeProvider));
  assert.ok(transcribeModelIds(a.transcribeProvider).includes(a.transcribeModel));
  assert.ok(analysisModelIds().includes(a.model));
  const b = normalizeSettings({ analysis: { transcribeProvider: "openai", transcribeModel: "gpt-4o-transcribe", model: "claude-opus-5-5" } }).analysis;
  assert.deepEqual([b.transcribeProvider, b.transcribeModel, b.model], ["openai", "gpt-4o-transcribe", "claude-opus-5-5"]);
});

test("settings validation: rejects a model that the provider does not have", () => {
  assert.match(validateSettingsInput({ analysis: { transcribeProvider: "openai", transcribeModel: "default" } }).errors.join(), /transcription model/);
  assert.match(validateSettingsInput({ analysis: { model: "claude-x" } }).errors.join(), /Claude model/);
  assert.equal(validateSettingsInput({ analysis: { transcribeProvider: "google", transcribeModel: "phone_call", model: "claude-haiku-5-5" } }).errors, undefined);
});

test("settings defaults come from .env when nothing is saved", () => {
  const saved = { CALL_TRANSCRIBE_PROVIDER: process.env.CALL_TRANSCRIBE_PROVIDER, ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL };
  process.env.CALL_TRANSCRIBE_PROVIDER = "openai";
  process.env.ANTHROPIC_MODEL = "claude-opus-5-5";
  try {
    const a = normalizeSettings({}).analysis;
    assert.deepEqual([a.transcribeProvider, a.transcribeModel, a.model], ["openai", "whisper-1", "claude-opus-5-5"]);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("providers expose the model they use; the model reaches the Google request and the Claude request", async () => {
  const fs = require("fs");
  const path = require("path");
  const os = require("os");
  const wav = path.join(os.tmpdir(), `cc-model-${Date.now()}.wav`);
  fs.writeFileSync(wav, Buffer.alloc(100));
  try {
    const sent = [];
    const fetchImpl = async (url, opts) => {
      sent.push({ url, body: opts.body });
      return { ok: true, json: async () => ({ results: [] }), text: async () => "x" };
    };
    const t = createTranscriber({ provider: "google", model: "phone_call", env: { GOOGLE_SPEECH_API_KEY: "k" }, fetchImpl });
    assert.equal(t.model, "phone_call");
    await t.transcribe(wav);
    assert.equal(JSON.parse(sent[0].body).config.model, "phone_call");

    const claudeSent = [];
    const claude = createClaudeAnalyzer({ apiKey: "k", model: "claude-fable-5-2", fetchImpl: async (url, opts) => {
      claudeSent.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ content: [{ type: "text", text: "{\"summary\":\"ok\"}" }] }) };
    } });
    assert.equal(claude.model, "claude-fable-5-2");
    await claude.analyze({});
    assert.equal(claudeSent[0].model, "claude-fable-5-2");
  } finally {
    fs.unlinkSync(wav);
  }
});

test("pipeline: each run uses the models saved in settings and records them", async () => {
  const repo = createFakeRepo({ settings: { ...DEFAULT_TEST_SETTINGS, analysis: { enabled: true, dailyLimit: 300, notice: true, transcribeProvider: "openai", transcribeModel: "gpt-4o-transcribe", model: "claude-opus-5-5" } } });
  repo.state.calls.push({ Id: 1, direction: "outbound", agent_user_id: 7, order_id: null, customer_phone: "01711111111", duration_sec: 60, recording_url: "r.wav", status: "completed", started_at: new Date() });
  const made = [];
  const pipeline = createAnalysisPipeline({
    repo,
    transcriberFor: (s) => { made.push(["t", s.analysis.transcribeProvider, s.analysis.transcribeModel]); return { name: "openai", model: s.analysis.transcribeModel, transcribe: async () => "হ্যালো" }; },
    analyzerFor: (s) => { made.push(["a", s.analysis.model]); return { model: s.analysis.model, analyze: async () => ({ summary: "ok", rules: DEFAULT_SCORING_RULES.map((r) => ({ code: r.code, awarded: r.points })) }) }; },
    recordingPath: (name) => `/rec/${name}`,
    fileExists: () => true,
    logger: SILENT,
    retryWaitsMs: [],
  });
  assert.equal((await pipeline.run(1)).status, "done");
  assert.deepEqual(made, [["t", "openai", "gpt-4o-transcribe"], ["a", "claude-opus-5-5"]]);
  const saved = repo.state.analyses[0].raw;
  assert.equal(saved.provider, "openai");
  assert.equal(saved.transcribeModel, "gpt-4o-transcribe");
  assert.equal(saved.model, "claude-opus-5-5");
});

test("provider status: reports only whether each key is set, never its value", () => {
  const { providerKeyStatus } = require("../app/modules/callCenter/analysis/models");
  const status = providerKeyStatus({ GOOGLE_TTS_API_KEY: "secret-g", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "secret-a" });
  assert.equal(status.google.configured, true);
  assert.equal(status.openai.configured, false);
  assert.equal(status.anthropic.configured, true);
  assert.ok(!JSON.stringify(status).includes("secret-"));
});

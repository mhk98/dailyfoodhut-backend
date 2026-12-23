const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const ApiError = require("../../../error/ApiError");
const { getRuntime } = require("./callCenter.runtime");
const { validateSettingsInput, RESULT_CODES } = require("./callCenter.settings");
const { TRANSCRIBE_MODELS, ANALYSIS_MODELS } = require("./analysis/models");
const { aiKeys } = require("./analysis/aiKeysRuntime");
const { isProvider } = require("./analysis/aiKeys");
const { EXTENSION_PATTERN } = require("./callCenter.service");
const { softphoneConfig } = require("./softphone");
const fs = require("fs");
const { recordingPath } = require("./recordings");
const ARI_NOT_CONNECTED = "কল সেন্টার (Asterisk) এখন সংযুক্ত নেই";
const { STATES: PRESENCE_STATES } = require("./presence");
const { ENUM_USER_ROLE } = require("../../enums/user");

const service = () => getRuntime().service;
const actorOf = (req) => Number(req.user?.Id || req.user?.id) || null;
// Super admins and admins are the managers; agents (cs) see only their own calls and reports.
const isManager = (req) => [ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN].includes(req.user?.role);
const scopeAgent = (req, requested) => (req.user?.role === ENUM_USER_ROLE.CS ? actorOf(req) : requested || null);
const idParam = (value, name) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, `${name} সঠিক নয়`);
  return id;
};
const ok = (res, message, data) => sendResponse(res, { statusCode: 200, success: true, message, data });

// POST /calls/originate  { order_id }  — click-to-call from the order list.
const originate = catchAsync(async (req, res) => {
  const runtime = getRuntime();
  if (!runtime.ari.isConnected()) {
    throw new ApiError(503, "কল সেন্টার (Asterisk) এখন সংযুক্ত নেই");
  }
  const orderId = idParam(req.body?.order_id ?? req.body?.orderId, "order_id");
  const data = await runtime.service.originateForOrder({ orderId, agentUserId: actorOf(req) });
  ok(res, "কল শুরু হয়েছে", data);
});

// POST /calls/:id/outcome  { result, note?, dueAt? }
const outcome = catchAsync(async (req, res) => {
  const data = await service().recordOutcome({
    callId: idParam(req.params.id, "call id"),
    result: req.body?.result,
    note: req.body?.note,
    dueAt: req.body?.dueAt,
    actorUserId: actorOf(req),
  });
  ok(res, "কলের ফলাফল সংরক্ষণ হয়েছে", data);
});

// POST /calls/:id/notes  { note }
const addNote = catchAsync(async (req, res) => {
  const note = String(req.body?.note || "").trim();
  if (!note) throw new ApiError(400, "নোট লিখুন");
  const data = await service().addNote({
    callId: idParam(req.params.id, "call id"),
    userId: actorOf(req),
    note: note.slice(0, 2000),
  });
  ok(res, "নোট যোগ হয়েছে", data);
});

// GET /calls?orderId=
const listCalls = catchAsync(async (req, res) => {
  const q = req.query;
  const data = await service().listCalls({
    orderId: q.orderId ? idParam(q.orderId, "orderId") : undefined,
    direction: ["inbound", "outbound"].includes(q.direction) ? q.direction : undefined,
    result: q.result ? String(q.result) : undefined,
    agentUserId: scopeAgent(req, q.agentUserId ? idParam(q.agentUserId, "agentUserId") : undefined) || undefined,
    from: /^\d{4}-\d{2}-\d{2}$/.test(String(q.from || "")) ? q.from : undefined,
    to: /^\d{4}-\d{2}-\d{2}$/.test(String(q.to || "")) ? q.to : undefined,
    limit: Math.min(Number(q.limit) || 100, 500),
    offset: Math.max(Number(q.offset) || 0, 0),
  });
  ok(res, "Calls fetched!", { ...data, canManage: isManager(req) });
});

// GET /calls/:id/recording — the file is streamed to logged-in staff only (route guard); Range works for seeking.
const recording = catchAsync(async (req, res) => {
  const call = await service().getCall(idParam(req.params.id, "call id"));
  if (req.user?.role === ENUM_USER_ROLE.CS && Number(call?.agent_user_id) !== actorOf(req)) {
    throw new ApiError(404, "রেকর্ডিং পাওয়া যায়নি");
  }
  const file = call ? recordingPath(call.recording_url) : null;
  if (!file || !fs.existsSync(file)) throw new ApiError(404, "রেকর্ডিং পাওয়া যায়নি");
  res.setHeader("Cache-Control", "private, no-store");
  res.sendFile(file);
});

// GET /calls/callbacks?tab=pending|later|done&from=&to=
const callbacks = catchAsync(async (req, res) => {
  const tab = ["pending", "later", "done"].includes(req.query.tab) ? req.query.tab : "pending";
  const data = await service().listCallbacks({ tab, from: req.query.from, to: req.query.to, agentUserId: scopeAgent(req) });
  ok(res, "Callbacks fetched!", data);
});

// GET /calls/callbacks/summary — the pending count for the badge.
const callbackSummary = catchAsync(async (req, res) => {
  ok(res, "Callback summary", await service().callbackSummary({ agentUserId: scopeAgent(req) }));
});

// POST /calls/callbacks/:id/call — one click: the agent's phone rings, the customer is dialled after the agent answers.
const callbackCall = catchAsync(async (req, res) => {
  const runtime = getRuntime();
  if (!runtime.ari.isConnected()) throw new ApiError(503, ARI_NOT_CONNECTED);
  const data = await runtime.service.originateCallback({
    callbackId: idParam(req.params.id, "callback id"),
    agentUserId: actorOf(req),
    manager: isManager(req),
  });
  ok(res, "কল শুরু হয়েছে", data);
});

// GET /calls/report?from=&to=
const report = catchAsync(async (req, res) => {
  const range = { from: req.query.from, to: req.query.to, agentUserId: scopeAgent(req) };
  ok(res, "Call report", { ...(await service().report(range)), canManage: isManager(req) });
});

// GET /calls/auto-jobs?state=&from=&to=  — the Auto Call queue with the card totals.
const autoJobs = catchAsync(async (req, res) => {
  const state = String(req.query.state || "").trim() || undefined;
  ok(res, "Auto call jobs", await service().autoCallReport({ state, from: req.query.from, to: req.query.to }));
});

// POST /calls/auto/queue  { orderIds: [] }  — Auto Call Selected on the order list.
const queueAuto = catchAsync(async (req, res) => {
  const orderIds = Array.isArray(req.body?.orderIds) ? req.body.orderIds : [];
  if (!orderIds.length) throw new ApiError(400, "আগে অর্ডার select করুন");
  ok(res, "Auto Call সারিতে যোগ হয়েছে", await service().queueAutoCall({ orderIds }));
});

// POST /calls/auto/retry-no-answer  — the orders nobody picked up go back into the queue.
const retryAutoNoAnswer = catchAsync(async (req, res) => {
  ok(res, "ধরেনি অর্ডার আবার সারিতে দেওয়া হয়েছে", await service().retryAutoNoAnswer());
});



// GET /calls/status
const status = catchAsync(async (req, res) => {
  ok(res, "Call center status", { enabled: require("./callCenter.runtime").isEnabled(), ...service().status() });
});

// GET /calls/result-codes
const resultCodes = catchAsync(async (req, res) => {
  ok(res, "Result codes", RESULT_CODES);
});

// GET /calls/settings
const getSettings = catchAsync(async (req, res) => {
  ok(res, "Call center settings", await service().getSettings());
});

// GET /calls/ai-models — the models the admin can pick for transcription and analysis.
const getAiModels = catchAsync(async (req, res) => {
  const keys = await aiKeys.status();
  ok(res, "AI models", { transcribe: TRANSCRIBE_MODELS, analysis: ANALYSIS_MODELS, providers: keys.providers, keysSaveable: keys.saveable });
});

// PUT /calls/ai-keys/:provider — the key is stored encrypted; the response never contains it.
const saveAiKey = catchAsync(async (req, res) => {
  const provider = String(req.params.provider || "");
  if (!isProvider(provider)) throw new ApiError(400, "অজানা provider");
  try {
    await aiKeys.save(provider, req.body?.apiKey, actorOf(req));
  } catch (error) {
    throw new ApiError(400, error.message);
  }
  const keys = await aiKeys.status();
  ok(res, "API key সংরক্ষণ হয়েছে", { providers: keys.providers, keysSaveable: keys.saveable });
});

// DELETE /calls/ai-keys/:provider — removes the key stored on the page; .env is used again.
const deleteAiKey = catchAsync(async (req, res) => {
  const provider = String(req.params.provider || "");
  if (!isProvider(provider)) throw new ApiError(400, "অজানা provider");
  await aiKeys.remove(provider);
  const keys = await aiKeys.status();
  ok(res, "API key মুছে ফেলা হয়েছে", { providers: keys.providers, keysSaveable: keys.saveable });
});

// PUT /calls/settings
const saveSettings = catchAsync(async (req, res) => {
  const { settings, errors } = validateSettingsInput(req.body || {});
  if (errors) throw new ApiError(400, errors.join("; "));
  // Saving the retention page alone must not switch Auto Call off: keep its current values.
  if (req.body?.autoCall === undefined || req.body?.analysis === undefined) {
    const current = await service().getSettings();
    if (req.body?.autoCall === undefined) settings.autoCall = current.autoCall;
    if (req.body?.analysis === undefined) settings.analysis = current.analysis;
  }
  const data = await service().saveSettings(settings);
  ok(res, "কল সেন্টার সেটিংস সংরক্ষণ হয়েছে", data);
});

// GET /calls/agents
const listAgents = catchAsync(async (req, res) => {
  ok(res, "Agents fetched!", await service().listAgents());
});

// PUT /calls/agents/:userId  { enabled, extension }
const saveAgent = catchAsync(async (req, res) => {
  const userId = idParam(req.params.userId, "userId");
  const extension = req.body?.extension ?? "";
  if (extension && !EXTENSION_PATTERN.test(String(extension).trim())) {
    throw new ApiError(400, "Extension শুধু ৩–৬ সংখ্যা হতে হবে");
  }
  const data = await service().saveAgent({
    userId,
    extension,
    enabled: req.body?.enabled === true || req.body?.enabled === "true",
  });
  ok(res, "কল এজেন্ট সংরক্ষণ হয়েছে", data);
});

// GET /calls/softphone — SIP settings for this agent's browser phone (see softphone.js).
const softphone = catchAsync(async (req, res) => {
  const agent = await service().getAgent(actorOf(req));
  if (!agent || !agent.enabled || !agent.extension) {
    throw new ApiError(403, "আপনি কল এজেন্ট হিসেবে চালু নেই।");
  }
  const config = softphoneConfig({ extension: agent.extension });
  if (!config) throw new ApiError(503, "Softphone সেটআপ হয়নি (CALL_SIP_SECRET, CALL_SIP_WSS_URL, CALL_SIP_DOMAIN)");
  ok(res, "Softphone config", config);
});

// PUT /calls/presence  { state: online | break | offline } — also the heartbeat while the phone is registered.
const setPresence = catchAsync(async (req, res) => {
  const state = String(req.body?.state || "");
  if (!PRESENCE_STATES.includes(state)) throw new ApiError(400, "state হবে online, break বা offline");
  const userId = actorOf(req);
  const agent = await service().getAgent(userId);
  if (state !== "offline" && (!agent || !agent.enabled)) {
    throw new ApiError(403, "আপনি কল এজেন্ট হিসেবে চালু নেই।");
  }
  const runtime = getRuntime();
  ok(res, "Presence updated", { state: runtime.presence.set(userId, state) });
});

// Dashboard cards and the role flag the screens use. Dhaka date for "today".
const todayDhaka = () => new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);

// GET /calls/today
const todayCards = catchAsync(async (req, res) => {
  const data = await service().todaySummary({ agentUserId: scopeAgent(req), today: todayDhaka() });
  ok(res, "Today", { ...data, canManage: isManager(req) });
});

// PUT /calls/:id/analysis  { score, comment } — a manager's score and comment for one call
const setAnalysis = catchAsync(async (req, res) => {
  const data = await service().setManagerAnalysis({
    callId: idParam(req.params.id, "call id"),
    score: req.body?.score,
    comment: req.body?.comment,
    actorUserId: actorOf(req),
  });
  ok(res, "বিশ্লেষণ সংরক্ষণ হয়েছে", data);
});

// POST /calls/:id/analysis/run — analyse the call again (recording, transcript, Claude)
const runCallAnalysis = catchAsync(async (req, res) => {
  ok(res, "বিশ্লেষণ শেষ হয়েছে", await service().runAnalysis(idParam(req.params.id, "call id")));
});

// GET /calls/scoring-rules
const scoringRules = catchAsync(async (req, res) => {
  ok(res, "Scoring rules", await service().getScoringRules());
});

// PUT /calls/scoring-rules  { rules: [{ code, label, points, active }] }
const saveScoringRules = catchAsync(async (req, res) => {
  ok(res, "স্কোরিং নিয়ম সংরক্ষণ হয়েছে", await service().saveScoringRules(req.body?.rules));
});

module.exports = {
  todayCards,
  setAnalysis,
  runCallAnalysis,
  scoringRules,
  saveScoringRules,
  queueAuto,
  retryAutoNoAnswer,
  recording,
  callbacks,
  callbackSummary,
  callbackCall,
  report,
  autoJobs,
  softphone,
  setPresence,
  originate,
  outcome,
  addNote,
  listCalls,
  status,
  resultCodes,
  getSettings,
  getAiModels,
  saveAiKey,
  deleteAiKey,
  saveSettings,
  listAgents,
  saveAgent,
};

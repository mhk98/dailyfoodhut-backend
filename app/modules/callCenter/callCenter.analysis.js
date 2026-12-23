// Call analysis pipeline: recording -> Bangla transcript -> Claude analysis -> score -> call_analysis row.
// Runs in the background after an answered call with an agent. Calls shorter than 10 seconds are skipped.
const { computeScore } = require("./analysis/scoring");
const { callerStats, orderSummary } = require("./summary");

// Midnight in Asia/Dhaka for the given instant.
const dhakaMidnight = (date) => new Date(`${new Date(date.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10)}T00:00:00+06:00`);

// What the AI may see of the order: no address and no phone number.
const analysisOrder = (row) => {
  const s = orderSummary(row);
  if (!s) return null;
  return { invoiceId: s.invoiceId, status: s.status, total: s.total, items: s.items, paymentStatus: s.paymentStatus, createdAt: s.createdAt };
};
const { normalizeBdPhone } = require("./phone");

const MIN_SECONDS = 10;

const createAnalysisPipeline = ({
  repo,
  transcriber, // { name, model, transcribe(wavPath) -> text } (used when transcriberFor is not given)
  analyzer, // { model, analyze(input) -> object } (used when analyzerFor is not given)
  transcriberFor, // (settings) -> transcriber, so the admin's provider and model choice applies to each run
  analyzerFor, // (settings) -> analyzer, so the admin's Claude model applies to each run
  recordingPath, // recording name -> absolute path or null
  fileExists = require("fs").existsSync,
  logger = console,
  now = () => new Date(),
  retryWaitsMs = [15000, 30000, 60000], // the recording file can appear a little after the call ends
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) => {
  // Returns { status, score? }. status: done | skipped:<reason>.
  const fixedTranscriber = transcriber;
  const fixedAnalyzer = analyzer;
  const run = async (callId, { manual = false } = {}) => {
    const settings = await repo.getSettings();
    if (!manual && !settings.analysis.enabled) return { status: "skipped:disabled" };
    if ((await repo.countAnalysesSince(dhakaMidnight(now()))) >= settings.analysis.dailyLimit) {
      return { status: "skipped:daily_limit" };
    }
    const call = await repo.getCall(callId);
    if (!call || !call.agent_user_id) return { status: "skipped:no_agent" };
    if (Number(call.duration_sec || 0) < MIN_SECONDS) return { status: "skipped:short" };

    const file = call.recording_url ? recordingPath(call.recording_url) : null;
    let found = Boolean(file && fileExists(file));
    for (const ms of retryWaitsMs) {
      if (found) break;
      await wait(ms);
      found = Boolean(file && fileExists(file));
    }
    if (!found) return { status: "skipped:no_recording" };

    const transcriber = transcriberFor ? await transcriberFor(settings) : fixedTranscriber;
    const analyzer = analyzerFor ? await analyzerFor(settings) : fixedAnalyzer;
    const transcript = String(await transcriber.transcribe(file) || "").trim();
    if (!transcript) return { status: "skipped:empty_transcript" };

    const order = call.order_id ? await repo.findOrder(call.order_id) : null;
    const phone = normalizeBdPhone(call.customer_phone) || call.customer_phone;
    const orders = phone ? await repo.findOrdersByPhone(phone) : [];
    const rules = (await repo.listScoringRules()).filter((rule) => rule.active);

    const existing = await repo.getAnalysis(callId);
    const manager = existing?.raw?.manager || null; // a manager's score and comment stay when the call is analysed again
    let result;
    try {
      result = await analyzer.analyze({
      transcript,
      durationSec: call.duration_sec,
      order: analysisOrder(order),
      customerHistory: {
        ...callerStats(orders),
        orders: orders.slice(0, 10).map((row) => ({ invoiceId: row.orderId, status: row.status, total: Number(row.totalBill || 0), createdAt: row.createdAt })),
      },
      rules: rules.map(({ code, label, points }) => ({ code, label, points })),
      });
    } catch (error) {
      if (error.rawText === undefined) throw error;
      // The AI answer could not be read: keep it for a look, with no score.
      await repo.saveAnalysis(callId, {
        transcript,
        summary: "",
        sentiment: null,
        score: null,
        raw: { parseError: error.message, rawText: String(error.rawText).slice(0, 8000), manager, provider: transcriber.name, model: analyzer.model || null },
      });
      return { status: "failed:parse" };
    }

    const blame = ["agent", "courier", "product", "customer", "none"].includes(result.blame) ? result.blame : "none";
    const { score, detail } = computeScore(rules, result.rules, { blame });
    const effective = manager ? manager.score : score;

    await repo.saveAnalysis(callId, {
      transcript,
      summary: String(result.summary || "").slice(0, 2000),
      sentiment: ["positive", "neutral", "negative"].includes(result.sentiment) ? result.sentiment : null,
      score: effective,
      raw: {
        aiScore: score,
        ruleScores: detail,
        blame,
        customer_intent: result.customer_intent || null,
        problem: result.problem || "",
        suggestions: Array.isArray(result.suggestions) ? result.suggestions.slice(0, 10) : [],
        missed_opportunity: result.missed_opportunity || "",
        provider: transcriber.name,
        transcribeModel: transcriber.model || null,
        model: analyzer.model || null,
        manager,
      },
    });
    return { status: "done", score: effective };
  };

  // Starts the analysis in the background; failures are logged and never reach the call.
  const schedule = (callId, delayMs = 15000) => {
    const timer = setTimeout(() => {
      run(callId).catch((error) => logger.error(`[callcenter] analysis of call ${callId} failed:`, error.message));
    }, delayMs);
    if (timer.unref) timer.unref();
  };

  return { run, schedule };
};

module.exports = { createAnalysisPipeline, MIN_SECONDS };

// Production wiring for the call center: one ARI connection and one service per backend process.
// Started from server.js after the HTTP server is listening. Disabled unless CALL_CENTER_ENABLED=true.
const { createAriConnection } = require("./ari.client");
const { createCallCenterService } = require("./callCenter.service");
const { repo } = require("./callCenter.repo");
const { emitToUser } = require("../../realtime/socket");
const OrderService = require("../order/order.service");
const { createPresence } = require("./presence");
const notification = require("../notification/notification.service");
const { createMaintenance } = require("./maintenance");
const { removeRecordingFile, recordingPath } = require("./recordings");
const { createAnalysisPipeline } = require("./callCenter.analysis");
const { createTranscriber } = require("./analysis/transcribe");
const { createClaudeAnalyzer } = require("./analysis/claude");
const { aiKeys } = require("./analysis/aiKeysRuntime");

let runtime = null;

const isEnabled = () => String(process.env.CALL_CENTER_ENABLED || "").toLowerCase() === "true";

const getRuntime = () => {
  if (runtime) return runtime;
  const ari = createAriConnection({
    url: process.env.ARI_URL,
    username: process.env.ARI_USERNAME,
    password: process.env.ARI_PASSWORD,
    appName: process.env.ARI_APP_NAME || "callcenter",
  });
  const presence = createPresence();
  const service = createCallCenterService({
    repo,
    ari,
    presence,
    emit: (userId, eventName, payload) => emitToUser(userId, eventName, payload),
    orderStatus: OrderService,
    // Transcriber and analyzer are built for each analysis from the saved settings (provider and models),
    // so a missing key only fails that analysis.
    analysis: createAnalysisPipeline({
      repo,
      // Keys: the one entered on the admin page, else .env (see analysis/aiKeys.js).
      transcriberFor: async (settings) => createTranscriber({ provider: settings.analysis.transcribeProvider, model: settings.analysis.transcribeModel, env: await aiKeys.envWithKeys() }),
      analyzerFor: async (settings) => createClaudeAnalyzer({ model: settings.analysis.model, apiKey: (await aiKeys.keyFor("anthropic")).value }),
      recordingPath,
      logger: console,
    }),
  });
  service.attach();
  runtime = { ari, service, presence };
  return runtime;
};

// Auto Call dialer: looks at the queue every 10 seconds; does nothing while Auto Call is off or outside the call window.
let dialerTimer = null;
const startAutoDialer = (service) => {
  if (dialerTimer) return;
  dialerTimer = setInterval(() => {
    service.autoCallTick().catch((error) => console.error("[callcenter] auto dialer:", error.message));
  }, 10000);
  if (dialerTimer.unref) dialerTimer.unref();
};

// Called once from server.js. Never throws: a missing or unreachable Asterisk must not stop the API.
const startCallCenter = () => {
  if (!isEnabled()) {
    console.log("[callcenter] disabled (CALL_CENTER_ENABLED is not true)");
    return null;
  }
  if (!process.env.ARI_URL) {
    console.warn("[callcenter] ARI_URL is not set; call center not started");
    return null;
  }
  const current = getRuntime();
  current.ari.start();
  startAutoDialer(current.service);
  return current;
};

const stopCallCenter = () => {
  if (dialerTimer) clearInterval(dialerTimer);
  dialerTimer = null;
  if (runtime) runtime.ari.stop();
};

// Callback reminders and recording retention. Started even when Asterisk is off.
let maintenance = null;
const startCallMaintenance = () => {
  if (maintenance) return maintenance;
  const jobs = createMaintenance({
    repo,
    notify: (userIds, payload) => notification.createForUsers(userIds, payload),
    removeFile: removeRecordingFile,
    getRetentionDays: async () => (await repo.getSettings()).recordingRetentionDays,
    logger: console,
  });
  const timer = setInterval(() => jobs.tick(), 10 * 60 * 1000);
  if (timer.unref) timer.unref();
  jobs.tick();
  maintenance = { jobs, timer };
  return maintenance;
};
const stopCallMaintenance = () => {
  if (maintenance) clearInterval(maintenance.timer);
  maintenance = null;
};

module.exports = {
  startCallMaintenance,
  stopCallMaintenance,
  isEnabled,
  getRuntime,
  startCallCenter,
  stopCallCenter,
};

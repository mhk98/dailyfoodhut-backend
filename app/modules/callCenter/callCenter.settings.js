// Call center settings (SiteSetting, settingType "call_center") and the call result codes.

// Outcome codes an agent can pick after a call. Labels are shown in the panel.
const RESULT_CODES = [
  { code: "customer_confirmed", label: "কাস্টমার কনফার্ম করেছেন" },
  { code: "customer_cancelled", label: "বাতিল করেছেন" },
  { code: "no_answer", label: "ধরেননি" },
  { code: "busy", label: "ব্যস্ত" },
  { code: "switched_off", label: "বন্ধ" },
  { code: "callback_later", label: "পরে কল করতে বলেছেন" },
  // No order status change; only the note and the call record.
  { code: "other", label: "অন্যান্য" },
];
const RESULT_CODE_VALUES = RESULT_CODES.map((item) => item.code);

// Default mapping: result code -> order status key (the slug of the status name).
// "call_receive_kore_nah" is the slug of "Call Receive kore Nah"; it must exist in the order status list.
const DEFAULT_RESULT_STATUS_MAP = {
  customer_confirmed: "confirmed",
  customer_cancelled: "cancelled",
  no_answer: "call_receive_kore_nah",
  busy: "call_receive_kore_nah",
  switched_off: "call_receive_kore_nah",
  callback_later: "on_hold",
};

// Call analysis: off until a pilot has been checked. dailyLimit caps the Claude calls per day.
// notice: the customer hears a short "this call may be recorded" line before the call goes on.
const { TRANSCRIBE_PROVIDERS, transcribeModelIds, analysisModelIds } = require("./analysis/models");

const envTranscribeProvider = () => (TRANSCRIBE_PROVIDERS.includes(process.env.CALL_TRANSCRIBE_PROVIDER) ? process.env.CALL_TRANSCRIBE_PROVIDER : "google");
const envTranscribeModel = (provider) => (provider === "openai" ? process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1" : "default");
const envAnalysisModel = () => (analysisModelIds().includes(process.env.ANTHROPIC_MODEL) ? process.env.ANTHROPIC_MODEL : "claude-sonnet-5-5");

// Defaults come from .env until the admin saves a choice.
const defaultAnalysis = () => {
  const provider = envTranscribeProvider();
  return {
    enabled: false,
    dailyLimit: 300,
    notice: true,
    transcribeProvider: provider,
    transcribeModel: envTranscribeModel(provider),
    model: envAnalysisModel(),
  };
};

// Auto Call: the robot calls orders in these statuses and reads the order total (Bangla voice).
const DEFAULT_AUTO_CALL = {
  enabled: false,
  statuses: ['pending'],
  source: 'Website',
  delayMinutes: 5,
  maxAttempts: 3,
  retryGapMinutes: 30,
  windowStart: '09:00',
  windowEnd: '21:00',
  maxConcurrent: 2,
};
// Never called by Auto Call, whatever the settings say.
const AUTO_CALL_BLOCKED_STATUSES = ['pre_order', 'delivered', 'cancelled', 'returned'];

const DEFAULT_SETTINGS = {
  businessNumber: "",
  officeHours: { start: "10:00", end: "22:00", timezone: "Asia/Dhaka" },
  resultStatusMap: { ...DEFAULT_RESULT_STATUS_MAP },
  recordingRetentionDays: 90,
  autoCall: { ...DEFAULT_AUTO_CALL },
  analysis: defaultAnalysis(),
};

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// Merges saved data over the defaults, so a new result code always has a mapping.
const normalizeSettings = (data = {}) => {
  const source = data && typeof data === "object" ? data : {};
  const map = { ...DEFAULT_RESULT_STATUS_MAP };
  if (source.resultStatusMap && typeof source.resultStatusMap === "object") {
    for (const code of RESULT_CODE_VALUES) {
      if (typeof source.resultStatusMap[code] === "string") map[code] = source.resultStatusMap[code];
    }
  }
  return {
    businessNumber: String(source.businessNumber || DEFAULT_SETTINGS.businessNumber).replace(/\s+/g, ""),
    officeHours: {
      start: TIME_PATTERN.test(source.officeHours?.start) ? source.officeHours.start : DEFAULT_SETTINGS.officeHours.start,
      end: TIME_PATTERN.test(source.officeHours?.end) ? source.officeHours.end : DEFAULT_SETTINGS.officeHours.end,
      timezone: "Asia/Dhaka",
    },
    resultStatusMap: map,
    recordingRetentionDays: retentionOf(source.recordingRetentionDays),
    autoCall: normalizeAutoCall(source.autoCall),
    analysis: normalizeAnalysis(source.analysis),
  };
};

const normalizeAnalysis = (data) => {
  const source = data && typeof data === "object" ? data : {};
  const defaults = defaultAnalysis();
  const provider = TRANSCRIBE_PROVIDERS.includes(source.transcribeProvider) ? source.transcribeProvider : defaults.transcribeProvider;
  const models = transcribeModelIds(provider);
  const fallbackModel = provider === defaults.transcribeProvider ? defaults.transcribeModel : models[0];
  return {
    enabled: source.enabled === true,
    dailyLimit: clampInt(source.dailyLimit, 0, 100000, defaults.dailyLimit),
    notice: source.notice !== false,
    transcribeProvider: provider,
    transcribeModel: models.includes(source.transcribeModel) ? source.transcribeModel : fallbackModel,
    model: analysisModelIds().includes(source.model) ? source.model : defaults.model,
  };
};

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

const normalizeAutoCall = (data) => {
  const source = data && typeof data === 'object' ? data : {};
  const statuses = Array.isArray(source.statuses)
    ? [...new Set(source.statuses.map((s) => String(s || '').trim()).filter(Boolean))]
    : DEFAULT_AUTO_CALL.statuses;
  return {
    enabled: source.enabled === true,
    statuses: statuses.length ? statuses : [...DEFAULT_AUTO_CALL.statuses],
    source: String(source.source || DEFAULT_AUTO_CALL.source).trim() || DEFAULT_AUTO_CALL.source,
    delayMinutes: clampInt(source.delayMinutes, 0, 1440, DEFAULT_AUTO_CALL.delayMinutes),
    maxAttempts: clampInt(source.maxAttempts, 1, 10, DEFAULT_AUTO_CALL.maxAttempts),
    retryGapMinutes: clampInt(source.retryGapMinutes, 5, 1440, DEFAULT_AUTO_CALL.retryGapMinutes),
    windowStart: TIME_PATTERN.test(source.windowStart) ? source.windowStart : DEFAULT_AUTO_CALL.windowStart,
    windowEnd: TIME_PATTERN.test(source.windowEnd) ? source.windowEnd : DEFAULT_AUTO_CALL.windowEnd,
    maxConcurrent: clampInt(source.maxConcurrent, 1, 50, DEFAULT_AUTO_CALL.maxConcurrent),
  };
};

const retentionOf = (value) => {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : DEFAULT_SETTINGS.recordingRetentionDays;
};

// Throws a message (string) when the payload is not usable; returns the cleaned settings otherwise.
const validateSettingsInput = (input = {}) => {
  const errors = [];
  const businessNumber = String(input.businessNumber || "").replace(/\s+/g, "");
  if (businessNumber && !/^\d{8,15}$/.test(businessNumber)) {
    errors.push("ব্যবসায়িক নম্বর শুধু সংখ্যা হতে হবে (৮–১৫ সংখ্যা)");
  }
  if (input.officeHours) {
    if (!TIME_PATTERN.test(input.officeHours.start) || !TIME_PATTERN.test(input.officeHours.end)) {
      errors.push("অফিস সময় HH:MM ফরম্যাটে দিন");
    }
  }
  const map = input.resultStatusMap || {};
  for (const code of RESULT_CODE_VALUES) {
    if (map[code] !== undefined && typeof map[code] !== "string") errors.push(`${code}-এর স্ট্যাটাস সঠিক নয়`);
  }
  if (input.recordingRetentionDays !== undefined) {
    const days = Number(input.recordingRetentionDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) errors.push("রেকর্ডিং কতদিন রাখা হবে: ১–৩৬৫০ দিন");
  }
  if (input.analysis !== undefined) {
    const a = input.analysis || {};
    if (a.dailyLimit !== undefined && clampInt(a.dailyLimit, 0, 100000, null) === null) errors.push("বিশ্লেষণ: দিনে সর্বোচ্চ সংখ্যা ০–১ লাখ হতে হবে");
    if (a.transcribeProvider !== undefined && !TRANSCRIBE_PROVIDERS.includes(a.transcribeProvider)) errors.push("বিশ্লেষণ: transcription provider google বা openai হতে হবে");
    if (a.transcribeProvider && a.transcribeModel !== undefined && !transcribeModelIds(a.transcribeProvider).includes(a.transcribeModel)) {
      errors.push("বিশ্লেষণ: এই provider-এর জন্য transcription model সঠিক নয়");
    }
    if (a.model !== undefined && !analysisModelIds().includes(a.model)) errors.push("বিশ্লেষণ: Claude model তালিকা থেকে বেছে নিন");
  }
  if (input.autoCall !== undefined) {
    const a = input.autoCall || {};
    if (a.delayMinutes !== undefined && clampInt(a.delayMinutes, 0, 1440, null) === null) errors.push('Auto Call: প্রথম কল কত মিনিট পর, ০–১৪৪০ দিন');
    if (a.maxAttempts !== undefined && clampInt(a.maxAttempts, 1, 10, null) === null) errors.push('Auto Call: সর্বোচ্চ চেষ্টা ১–১০ বার হতে হবে');
    if (a.retryGapMinutes !== undefined && clampInt(a.retryGapMinutes, 5, 1440, null) === null) errors.push('Auto Call: চেষ্টার মাঝের সময় ৫–১৪৪০ মিনিট');
    if (a.maxConcurrent !== undefined && clampInt(a.maxConcurrent, 1, 50, null) === null) errors.push('Auto Call: একসঙ্গে সর্বোচ্চ কল ১–৫০ হতে হবে');
    if (a.windowStart !== undefined && !TIME_PATTERN.test(a.windowStart)) errors.push('Auto Call: শুরুর সময় HH:MM ফরম্যাটে দিন');
    if (a.windowEnd !== undefined && !TIME_PATTERN.test(a.windowEnd)) errors.push('Auto Call: শেষের সময় HH:MM ফরম্যাটে দিন');
    const normalized = normalizeAutoCall(a);
    if (normalized.windowStart >= normalized.windowEnd) errors.push('Auto Call: শেষের সময় শুরুর সময়ের পরে হতে হবে');
    if (a.enabled && !(Array.isArray(a.statuses) && a.statuses.length)) errors.push('Auto Call চালু করতে অন্তত একটি স্ট্যাটাস বেছে নিন');
  }
  if (errors.length) return { errors };
  return { settings: normalizeSettings(input) };
};

module.exports = {
  RESULT_CODES,
  RESULT_CODE_VALUES,
  DEFAULT_RESULT_STATUS_MAP,
  DEFAULT_SETTINGS,
  DEFAULT_AUTO_CALL,
  AUTO_CALL_BLOCKED_STATUSES,
  normalizeSettings,
  validateSettingsInput,
};

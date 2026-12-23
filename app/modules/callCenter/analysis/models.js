// Every model the call analysis can use. The admin picks one in Settings > কল সেন্টার; the first
// default comes from .env (ANTHROPIC_MODEL, OPENAI_TRANSCRIBE_MODEL, CALL_TRANSCRIBE_PROVIDER).
// Check that a model is available for your account before choosing it: the provider's list changes.
const TRANSCRIBE_MODELS = {
  google: [
    { id: "default", label: "Google — default" },
    { id: "latest_long", label: "Google — latest_long (লম্বা কথা)" },
    { id: "latest_short", label: "Google — latest_short (ছোট কথা)" },
    { id: "phone_call", label: "Google — phone_call (ফোন লাইন)" },
  ],
  openai: [
    { id: "whisper-1", label: "OpenAI — whisper-1" },
    { id: "gpt-4o-transcribe", label: "OpenAI — gpt-4o-transcribe" },
    { id: "gpt-4o-mini-transcribe", label: "OpenAI — gpt-4o-mini-transcribe" },
  ],
};

const ANALYSIS_MODELS = [
  { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
];

const TRANSCRIBE_PROVIDERS = Object.keys(TRANSCRIBE_MODELS);
const transcribeModelIds = (provider) => (TRANSCRIBE_MODELS[provider] || []).map((item) => item.id);
const analysisModelIds = () => ANALYSIS_MODELS.map((item) => item.id);

// Whether each provider's key is set in .env. Only true/false is returned; the key itself never leaves the server.
const providerKeyStatus = (env = process.env) => ({
  google: {
    configured: Boolean(env.GOOGLE_SPEECH_API_KEY || env.GOOGLE_TTS_API_KEY),
    envNames: ["GOOGLE_SPEECH_API_KEY", "GOOGLE_TTS_API_KEY"],
    uses: ["কথা থেকে লেখা (Speech-to-Text)", "Auto Call-এর voice clip (Text-to-Speech)"],
  },
  openai: {
    configured: Boolean(env.OPENAI_API_KEY),
    envNames: ["OPENAI_API_KEY"],
    uses: ["কথা থেকে লেখা (transcription)"],
  },
  anthropic: {
    configured: Boolean(env.ANTHROPIC_API_KEY),
    envNames: ["ANTHROPIC_API_KEY"],
    uses: ["কল বিশ্লেষণ ও স্কোর"],
  },
});

module.exports = {
  TRANSCRIBE_MODELS,
  ANALYSIS_MODELS,
  TRANSCRIBE_PROVIDERS,
  transcribeModelIds,
  analysisModelIds,
  providerKeyStatus,
};

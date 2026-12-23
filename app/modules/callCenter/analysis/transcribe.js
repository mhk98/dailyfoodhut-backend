// Speech-to-text behind one interface: transcriber.transcribe(wavPath) -> Bangla text.
// Providers: "google" (Speech-to-Text, bn-BD) and "openai" (transcription). Choose with CALL_TRANSCRIBE_PROVIDER.
const fs = require("fs");

const BYTES_PER_SECOND = 16000; // 8 kHz, 16-bit, mono (the recording format)
const SYNC_MAX_BYTES = 50 * BYTES_PER_SECOND; // the synchronous API takes about a minute

// Text of the recognised speech. With speaker labels (diarization) the lines read "স্পিকার ১: ...".
const formatTranscript = (results = []) => {
  const last = results[results.length - 1];
  const words = last?.alternatives?.[0]?.words;
  if (Array.isArray(words) && words.some((word) => word.speakerTag)) {
    const lines = [];
    let tag = null;
    let buffer = [];
    for (const word of words) {
      const current = word.speakerTag || 0;
      if (current !== tag) {
        if (buffer.length) lines.push(`স্পিকার ${tag}: ${buffer.join(" ")}`);
        buffer = [];
        tag = current;
      }
      buffer.push(word.word);
    }
    if (buffer.length) lines.push(`স্পিকার ${tag}: ${buffer.join(" ")}`);
    return lines.join("\n");
  }
  return results.map((r) => r.alternatives?.[0]?.transcript || "").join(" ").trim();
};

const googleProvider = ({ apiKey, model = "default", fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) => ({
  name: "google",
  model,
  async transcribe(file) {
    const content = fs.readFileSync(file).toString("base64");
    // Two speakers (agent and customer) on one mixed recording; the labels are guesses, the AI reads the roles.
    const config = {
      encoding: "LINEAR16",
      sampleRateHertz: 8000,
      languageCode: "bn-BD",
      enableAutomaticPunctuation: true,
      model,
      diarizationConfig: { enableSpeakerDiarization: true, minSpeakerCount: 2, maxSpeakerCount: 2 },
    };
    const headers = { "content-type": "application/json", "x-goog-api-key": apiKey };
    const base = "https://speech.googleapis.com/v1";
    if (fs.statSync(file).size <= SYNC_MAX_BYTES) {
      const res = await fetchImpl(`${base}/speech:recognize`, { method: "POST", headers, body: JSON.stringify({ config, audio: { content } }) });
      if (!res.ok) throw new Error(`Google Speech ${res.status}`);
      const body = await res.json();
      return formatTranscript(body.results || []);
    }
    // Longer calls: long-running recognition, polled until done (about 2 minutes at most).
    const started = await fetchImpl(`${base}/speech:longrunningrecognize`, { method: "POST", headers, body: JSON.stringify({ config, audio: { content } }) });
    if (!started.ok) throw new Error(`Google Speech ${started.status}`);
    const { name } = await started.json();
    for (let i = 0; i < 40; i += 1) {
      await sleep(3000);
      const poll = await fetchImpl(`${base}/operations/${name}`, { headers: { "x-goog-api-key": apiKey } });
      const op = await poll.json();
      if (op.error) throw new Error(`Google Speech: ${op.error.message || "error"}`);
      if (op.done) {
        return formatTranscript(op.response?.results || []);
      }
    }
    throw new Error("Google Speech: সময় শেষ");
  },
});

const openaiProvider = ({ apiKey, model = process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1", fetchImpl = fetch }) => ({
  name: "openai",
  model,
  async transcribe(file) {
    const form = new FormData();
    form.append("file", new Blob([fs.readFileSync(file)], { type: "audio/wav" }), "call.wav");
    form.append("model", model);
    form.append("language", "bn");
    form.append("response_format", "text");
    const res = await fetchImpl("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!res.ok) throw new Error(`OpenAI transcription ${res.status}`);
    return (await res.text()).trim();
  },
});

// Returns a transcriber for the chosen provider. Keys come from .env only.
const createTranscriber = ({ provider = process.env.CALL_TRANSCRIBE_PROVIDER || "google", model, env = process.env, fetchImpl } = {}) => {
  if (provider === "google") {
    const apiKey = env.GOOGLE_SPEECH_API_KEY || env.GOOGLE_TTS_API_KEY;
    if (!apiKey) throw new Error("GOOGLE_SPEECH_API_KEY .env-এ সেট করা নেই");
    return googleProvider({ apiKey, model: model || "default", fetchImpl });
  }
  if (provider === "openai") {
    if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY .env-এ সেট করা নেই");
    return openaiProvider({ apiKey: env.OPENAI_API_KEY, model: model || env.OPENAI_TRANSCRIBE_MODEL || "whisper-1", fetchImpl });
  }
  throw new Error(`অজানা transcription provider: ${provider}`);
};

module.exports = { createTranscriber, googleProvider, openaiProvider, formatTranscript, SYNC_MAX_BYTES };

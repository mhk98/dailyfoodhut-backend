// Pilot helper: transcribes one recording with each provider, so the text can be checked by hand.
//
// Usage:  node tools/compare-transcribers.js <path-to-wav> [google] [openai]
// Keys are read from .env (GOOGLE_SPEECH_API_KEY, OPENAI_API_KEY). Nothing is saved; the output is for reading.
// Recordings contain customers' voices and numbers: keep the output private and delete it after the check.

require("dotenv").config();
const path = require("path");
const fs = require("fs");
const { createTranscriber } = require("../app/modules/callCenter/analysis/transcribe");

const [file, ...names] = process.argv.slice(2);
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node tools/compare-transcribers.js <path-to-wav> [google] [openai]");
  process.exit(1);
}
const providers = names.length ? names : ["google", "openai"];

(async () => {
  for (const provider of providers) {
    console.log(`\n===== ${provider} (${path.basename(file)}) =====`);
    try {
      const transcriber = createTranscriber({ provider });
      console.log(await transcriber.transcribe(file));
    } catch (error) {
      console.log(`ব্যর্থ: ${error.message}`);
    }
  }
})();

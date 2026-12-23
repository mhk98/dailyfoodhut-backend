// Makes the Bangla voice clips for Auto Call with Google Cloud Text-to-Speech.
//
// Usage (from the backend folder):
//   The Google key is taken from AI Integrations (the admin page) when one is saved there.
//   Otherwise GOOGLE_TTS_API_KEY from .env is used. Keys are never printed.
//   The Text-to-Speech API must be enabled for the key's Google Cloud project.
//   node tools/generate-autocall-audio.js            writes missing clips
//   node tools/generate-autocall-audio.js --force    rewrites every clip
//   node tools/generate-autocall-audio.js --voice bn-IN-Standard-B
//
// Output: <CALL_AUDIO_DIR or ./audio>/autocall/<clip>.wav, 8 kHz mono 16-bit (the phone line format).
// The clip list and texts come from app/modules/callCenter/autoCall.audio.js, so the names always match.
// Listen to a few clips before using them: Bangla voices differ, and the number clips are the ones to check.

require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { CLIP_TEXT } = require("../app/modules/callCenter/autoCall.audio");
const db = require("../models");
const { aiKeys } = require("../app/modules/callCenter/analysis/aiKeysRuntime");

const args = process.argv.slice(2);
const force = args.includes("--force");
const voiceIndex = args.indexOf("--voice");
const voiceName = voiceIndex >= 0 ? args[voiceIndex + 1] : "bn-IN-Wavenet-A";
const outDir = path.join(process.env.CALL_AUDIO_DIR || path.join(process.cwd(), "audio"), "autocall");

let apiKey = null;

const synthesize = async (text) => {
  const response = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: "bn-IN", name: voiceName },
      audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: 8000 },
    }),
  });
  if (!response.ok) {
    // The error text is safe to show: it does not contain the key.
    throw new Error(`Google TTS ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const body = await response.json();
  return Buffer.from(body.audioContent, "base64");
};

const chooseKey = async () => {
  const stored = await aiKeys.keyFor("google");
  if (stored.source === "admin") return { value: stored.value, from: "AI Integrations (admin page)" };
  if (process.env.GOOGLE_TTS_API_KEY) return { value: process.env.GOOGLE_TTS_API_KEY, from: ".env GOOGLE_TTS_API_KEY" };
  return stored.value ? { value: stored.value, from: ".env GOOGLE_SPEECH_API_KEY" } : { value: null };
};

const main = async () => {
  const chosen = await chooseKey();
  if (!chosen.value) {
    console.error("No Google key found. Save it on the AI Integrations page, or set GOOGLE_TTS_API_KEY in .env, then run again.");
    process.exit(1);
  }
  apiKey = chosen.value;
  console.log("Using Google key from: " + chosen.from);
  fs.mkdirSync(outDir, { recursive: true });
  let made = 0;
  let skipped = 0;
  for (const [key, text] of Object.entries(CLIP_TEXT)) {
    const file = path.join(outDir, `${key}.wav`);
    if (!force && fs.existsSync(file)) {
      skipped += 1;
      continue;
    }
    fs.writeFileSync(file, await synthesize(text));
    made += 1;
    console.log(`made ${key}.wav  (${text})`);
  }
  console.log(`Done: ${made} made, ${skipped} already there. Folder: ${outDir}`);
};

main()
  .then(() => db.sequelize.close())
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });

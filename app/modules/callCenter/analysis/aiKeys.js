// API keys for Google, OpenAI and Claude, entered from the admin page.
// - A key entered on the page is encrypted (AES-256-GCM) before it is stored in the ai_provider_keys table.
// - The encryption key comes from AI_KEYS_SECRET in .env. Without it, saving from the page is refused.
// - A key is never sent back to the browser: only "set or not, and where it comes from".
// - If nothing is stored on the page, the value from .env is used.
const crypto = require("crypto");

const PROVIDERS = ["google", "openai", "anthropic"];
// The env variable each provider reads when no key is stored on the page.
const ENV_NAMES = {
  google: "GOOGLE_SPEECH_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
};
const MIN_SECRET_LENGTH = 16;
const KEY_PATTERN = /^[\x21-\x7e]{16,300}$/; // one token: no spaces, no control characters

const isProvider = (provider) => PROVIDERS.includes(provider);

const cipherKey = (secret) => crypto.createHash("sha256").update(String(secret)).digest();

const encrypt = (plain, secret) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", cipherKey(secret), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
};

// Throws when the stored text was changed or the secret is different.
const decrypt = (stored, secret) => {
  const [version, iv, tag, data] = String(stored).split(":");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("সংরক্ষিত key পড়া যায়নি");
  const decipher = crypto.createDecipheriv("aes-256-gcm", cipherKey(secret), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
};

const secretReady = (env = process.env) => String(env.AI_KEYS_SECRET || "").length >= MIN_SECRET_LENGTH;

// store: { read(provider) -> encrypted text | null, write(provider, encrypted, actorId), remove(provider) }
const createAiKeys = ({ store, env = process.env }) => {
  const secret = () => env.AI_KEYS_SECRET;

  // The key to use for a provider: the one on the page, else the one in .env, else null.
  const keyFor = async (provider) => {
    if (!isProvider(provider)) throw new Error(`অজানা provider: ${provider}`);
    const stored = await store.read(provider);
    if (stored && secretReady(env)) {
      try {
        return { value: decrypt(stored, secret()), source: "admin" };
      } catch {
        // A broken stored key is ignored; the .env key is used instead.
      }
    }
    const fromEnv = env[ENV_NAMES[provider]] || (provider === "google" ? env.GOOGLE_TTS_API_KEY : "");
    return fromEnv ? { value: fromEnv, source: "env" } : { value: null, source: null };
  };

  // Env object for the transcriber/analyzer factories, with stored keys in place.
  const envWithKeys = async () => {
    const google = await keyFor("google");
    const openai = await keyFor("openai");
    return {
      ...env,
      ...(google.value ? { GOOGLE_SPEECH_API_KEY: google.value } : {}),
      ...(openai.value ? { OPENAI_API_KEY: openai.value } : {}),
    };
  };

  // Status for the admin page. Never contains a key value.
  const status = async () => {
    const out = {};
    for (const provider of PROVIDERS) {
      const { source } = await keyFor(provider);
      out[provider] = { configured: Boolean(source), source, envNames: [ENV_NAMES[provider]] };
    }
    return { saveable: secretReady(env), providers: out };
  };

  const save = async (provider, apiKey, actorId) => {
    if (!isProvider(provider)) throw new Error("অজানা provider");
    if (!secretReady(env)) throw new Error("AI_KEYS_SECRET .env-এ সেট করা নেই (কমপক্ষে ১৬ অক্ষর)। সেট করে server restart করুন।");
    const value = String(apiKey || "").trim();
    if (!KEY_PATTERN.test(value)) throw new Error("API key-এর ফরম্যাট সঠিক নয় (স্পেস ছাড়া, ১৬–৩০০ অক্ষর)");
    await store.write(provider, encrypt(value, secret()), actorId);
  };

  const remove = async (provider) => {
    if (!isProvider(provider)) throw new Error("অজানা provider");
    await store.remove(provider);
  };

  return { keyFor, envWithKeys, status, save, remove };
};

// The database-backed store. Uses the ai_provider_keys table (see the migration).
const dbStore = (sequelize) => ({
  async read(provider) {
    const [rows] = await sequelize.query("SELECT encrypted FROM ai_provider_keys WHERE provider = ? LIMIT 1", { replacements: [provider] });
    return rows[0]?.encrypted || null;
  },
  async write(provider, encrypted, actorId) {
    await sequelize.query(
      "INSERT INTO ai_provider_keys (provider, encrypted, updated_by, updated_at) VALUES (?, ?, ?, NOW()) " +
        "ON DUPLICATE KEY UPDATE encrypted = VALUES(encrypted), updated_by = VALUES(updated_by), updated_at = NOW()",
      { replacements: [provider, encrypted, actorId || null] }
    );
  },
  async remove(provider) {
    await sequelize.query("DELETE FROM ai_provider_keys WHERE provider = ?", { replacements: [provider] });
  },
});

module.exports = { PROVIDERS, ENV_NAMES, KEY_PATTERN, encrypt, decrypt, createAiKeys, dbStore, secretReady };

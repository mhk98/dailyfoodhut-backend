const { test } = require("node:test");
const assert = require("node:assert/strict");
const { encrypt, decrypt, createAiKeys } = require("../app/modules/callCenter/analysis/aiKeys");

const SECRET = "a-long-test-secret-value";
const memoryStore = () => {
  const rows = new Map();
  return {
    rows,
    read: async (p) => rows.get(p) || null,
    write: async (p, enc, actor) => rows.set(p, enc) && actor,
    remove: async (p) => rows.delete(p),
  };
};
const KEY = "sk-test-0123456789abcdef";

test("encryption: round trip works, the stored text hides the key, and tampering is detected", () => {
  const stored = encrypt(KEY, SECRET);
  assert.ok(!stored.includes(KEY));
  assert.equal(decrypt(stored, SECRET), KEY);
  assert.throws(() => decrypt(stored, "another-secret-value-here"));
  const broken = stored.slice(0, -4) + "AAAA";
  assert.throws(() => decrypt(broken, SECRET));
});

test("save: refused when AI_KEYS_SECRET is missing; works when set", async () => {
  const store = memoryStore();
  const none = createAiKeys({ store, env: {} });
  await assert.rejects(none.save("openai", KEY, 1), /AI_KEYS_SECRET/);
  assert.equal(store.rows.size, 0);

  const ready = createAiKeys({ store, env: { AI_KEYS_SECRET: SECRET } });
  await ready.save("openai", KEY, 1);
  assert.ok(store.rows.get("openai"));
  assert.equal((await ready.keyFor("openai")).value, KEY);
  assert.equal((await ready.keyFor("openai")).source, "admin");
});

test("save: rejects malformed keys and unknown providers", async () => {
  const ready = createAiKeys({ store: memoryStore(), env: { AI_KEYS_SECRET: SECRET } });
  await assert.rejects(ready.save("openai", "short", 1), /ফরম্যাট/);
  await assert.rejects(ready.save("openai", "has space in the key value", 1), /ফরম্যাট/);
  await assert.rejects(ready.save("azure", KEY, 1), /অজানা/);
});

test("status: reports set or not and the source, never the value", async () => {
  const store = memoryStore();
  const keys = createAiKeys({ store, env: { AI_KEYS_SECRET: SECRET, ANTHROPIC_API_KEY: "env-anthropic-key-value" } });
  await keys.save("google", KEY, 1);
  const status = await keys.status();
  assert.equal(status.saveable, true);
  assert.deepEqual(status.providers.google.source, "admin");
  assert.equal(status.providers.anthropic.source, "env");
  assert.equal(status.providers.openai.configured, false);
  assert.ok(!JSON.stringify(status).includes(KEY));
  assert.ok(!JSON.stringify(status).includes("env-anthropic-key-value"));
});

test("priority: a key saved on the page wins; deleting it falls back to .env", async () => {
  const store = memoryStore();
  const keys = createAiKeys({ store, env: { AI_KEYS_SECRET: SECRET, OPENAI_API_KEY: "env-openai-key-value-1" } });
  assert.equal((await keys.keyFor("openai")).source, "env");
  await keys.save("openai", KEY, 1);
  assert.equal((await keys.keyFor("openai")).value, KEY);
  await keys.remove("openai");
  assert.equal((await keys.keyFor("openai")).value, "env-openai-key-value-1");
});

test("a stored key that cannot be decrypted is ignored and .env is used", async () => {
  const store = memoryStore();
  store.rows.set("anthropic", encrypt(KEY, "some-other-secret-value"));
  const keys = createAiKeys({ store, env: { AI_KEYS_SECRET: SECRET, ANTHROPIC_API_KEY: "env-anthropic-key-value" } });
  assert.equal((await keys.keyFor("anthropic")).source, "env");
});

test("envWithKeys: the page key replaces the matching .env variable for the transcriber", async () => {
  const keys = createAiKeys({ store: memoryStore(), env: { AI_KEYS_SECRET: SECRET, GOOGLE_SPEECH_API_KEY: "env-google-key-value-1" } });
  await keys.save("google", KEY, 1);
  const env = await keys.envWithKeys();
  assert.equal(env.GOOGLE_SPEECH_API_KEY, KEY);
});

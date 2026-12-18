// Phase 3 carry-over: Web Push for the rider app. Pure functions only: no database, no network.
// The VAPID keys come from env. Without all three, push is off and nothing is sent.
const crypto = require("crypto");

const MAX_PAYLOAD_BYTES = 2000;
const fail = (statusCode, message) => ({ statusCode, message });

// VAPID needs a public key, a private key and a contact (mailto: or https:).
const isConfigured = (env = process.env) =>
  Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && /^(mailto:|https:)/.test(String(env.VAPID_SUBJECT || "")));

// A browser subscription from PushManager.subscribe().toJSON(). Only https endpoints are accepted.
const validateSubscription = (sub) => {
  if (!sub || typeof sub !== "object") return fail(400, "Subscription is required");
  const endpoint = typeof sub.endpoint === "string" ? sub.endpoint.trim() : "";
  if (!endpoint || endpoint.length > 500 || !endpoint.startsWith("https://")) {
    return fail(400, "Subscription endpoint must be an https URL of at most 500 characters");
  }
  const p256dh = sub.keys?.p256dh;
  const auth = sub.keys?.auth;
  if (typeof p256dh !== "string" || !p256dh || p256dh.length > 255) return fail(400, "Subscription key p256dh is missing");
  if (typeof auth !== "string" || !auth || auth.length > 255) return fail(400, "Subscription key auth is missing");
  return null;
};

// The endpoint is long, so the table stores a hash of it as the unique key.
const endpointHash = (endpoint) => crypto.createHash("sha256").update(String(endpoint)).digest("hex");

// The text shown by the service worker. Short on purpose: push payloads are size-limited.
const buildPayload = ({ title, body, url, tag } = {}) => {
  // Only a path on this site. "//host" is a protocol-relative URL that leaves the site, so it is refused too.
  const safeUrl = typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/";
  const payload = {
    title: String(title || "Daily Food Hut").slice(0, 80),
    body: String(body || "").slice(0, 200),
    url: safeUrl,
    tag: tag ? String(tag).slice(0, 64) : undefined,
  };
  const json = JSON.stringify(payload);
  if (Buffer.byteLength(json) > MAX_PAYLOAD_BYTES) return JSON.stringify({ title: payload.title, body: "", url: safeUrl });
  return json;
};

// A push service answers 404 or 410 when the subscription no longer exists. Those rows are deleted.
const isGone = (statusCode) => statusCode === 404 || statusCode === 410;

module.exports = {
  MAX_PAYLOAD_BYTES,
  isConfigured,
  validateSubscription,
  endpointHash,
  buildPayload,
  isGone,
};

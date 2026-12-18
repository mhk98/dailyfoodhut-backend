// Phase 3 carry-over: Web Push for the rider app. Stores browser subscriptions and sends messages.
// Rules are in pushRules.js. Nothing is sent unless VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and
// VAPID_SUBJECT are set. The sender is injectable so tests never reach a push service.
const webpush = require("web-push");
const db = require("../../../models");
const Rules = require("./pushRules");
const ApiError = require("../../../error/ApiError");

let vapidFor = null; // the env values the library was last configured with

const defaultSender = (subscription, body, env) => {
  const key = `${env.VAPID_PUBLIC_KEY}|${env.VAPID_PRIVATE_KEY}|${env.VAPID_SUBJECT}`;
  if (vapidFor !== key) {
    webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    vapidFor = key;
  }
  return webpush.sendNotification(subscription, body, { TTL: 60 * 60 });
};

// The public key the browser needs to subscribe. Null when push is not configured.
const publicKey = (env = process.env) => (Rules.isConfigured(env) ? env.VAPID_PUBLIC_KEY : null);

// One subscription per browser. If the browser was used by another login, the row moves to this one.
const saveSubscription = async (userId, subscription, userAgent = null) => {
  const rule = Rules.validateSubscription(subscription);
  if (rule) throw new ApiError(rule.statusCode, rule.message);
  const endpoint = subscription.endpoint.trim();
  await db.pushSubscription.upsert({
    endpointHash: Rules.endpointHash(endpoint),
    userId,
    endpoint,
    p256dh: subscription.keys.p256dh,
    auth: subscription.keys.auth,
    userAgent: userAgent ? String(userAgent).slice(0, 255) : null,
  });
  return { saved: true };
};

const removeSubscription = async (userId, endpoint) => {
  const count = await db.pushSubscription.destroy({
    where: { userId, endpointHash: Rules.endpointHash(String(endpoint || "")) },
  });
  return { removed: count };
};

// Sends to every browser of one login. Subscriptions the push service reports as gone are deleted.
// Other failures are counted and left in place, so a temporary error does not drop the device.
const sendToUser = async (userId, payload, { sender = defaultSender, env = process.env } = {}) => {
  if (!Rules.isConfigured(env)) return { sent: 0, gone: 0, failed: 0, skipped: "not_configured" };
  const rows = await db.pushSubscription.findAll({ where: { userId }, raw: true });
  const body = Rules.buildPayload(payload);
  const result = { sent: 0, gone: 0, failed: 0 };
  for (const row of rows) {
    try {
      await sender({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, body, env);
      result.sent += 1;
    } catch (error) {
      if (Rules.isGone(error?.statusCode)) {
        await db.pushSubscription.destroy({ where: { Id: row.Id } });
        result.gone += 1;
      } else {
        result.failed += 1;
      }
    }
  }
  return result;
};

// Fire-and-forget for the rider assignment flow: a push failure must never fail the assignment.
const notifyUser = async (userId, payload, options) => {
  if (!userId) return { sent: 0, gone: 0, failed: 0 };
  try {
    return await sendToUser(userId, payload, options);
  } catch (error) {
    console.error("Web Push send failed:", error.message);
    return { sent: 0, gone: 0, failed: 0 };
  }
};

module.exports = { publicKey, saveSubscription, removeSubscription, sendToUser, notifyUser };

// Auto Call rules that do not touch the database or Asterisk, so they can be tested alone.
const { AUTO_CALL_BLOCKED_STATUSES } = require("./callCenter.settings");
const { normalizeBdPhone } = require("./phone");

// Order status key from a stored status name ("Pre Order" -> "pre_order").
const statusKeyOf = (value) =>
  String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const DHAKA_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

// "HH:MM" in Asia/Dhaka for a given instant.
const dhakaClock = (date) => DHAKA_TIME.format(date);

// The robot only calls between windowStart (inclusive) and windowEnd (exclusive), Dhaka time.
const inCallWindow = (date, settings) => {
  const now = dhakaClock(date);
  return now >= settings.windowStart && now < settings.windowEnd;
};

// Reasons an order cannot be queued or dialled. Returns null when it can.
// order: row from the orders table; agentCallSince: true when an agent already called it since the queue time.
const eligibilityProblem = ({ order, settings, agentCallSince = false, activeCall = false }) => {
  if (!order) return "অর্ডার পাওয়া যায়নি";
  const status = statusKeyOf(order.status);
  if (AUTO_CALL_BLOCKED_STATUSES.includes(status)) {
    return "Pre Order, Delivered, Cancelled বা Returned অর্ডারে কল যায় না";
  }
  if (!settings.autoCall.statuses.map(statusKeyOf).includes(status)) {
    return "অর্ডারের স্ট্যাটাস Auto Call-এর তালিকায় নেই";
  }
  if (String(order.orderSource || "").trim().toLowerCase() !== settings.autoCall.source.trim().toLowerCase()) {
    return `অর্ডারের Source "${settings.autoCall.source}" নয়`;
  }
  if (!normalizeBdPhone(order.customerPhone)) return "ফোন নম্বর সঠিক মোবাইল নম্বর নয়";
  if (activeCall) return "এই অর্ডারে এখন কল চলছে";
  if (agentCallSince) return "এজেন্ট আগে থেকে কল করেছেন, তাই Auto Call বাদ";
  return null;
};

// What a keypress means on the auto call prompt.
const digitAction = (digit) => ({ "1": "confirm", "2": "cancel", "3": "agent" })[String(digit)] || null;

// When the next attempt is due after a failed attempt.
const nextAttemptAt = (now, settings) => new Date(now.getTime() + settings.retryGapMinutes * 60 * 1000);

// The first attempt waits delayMinutes after the order is queued.
const firstAttemptAt = (queuedAt, settings) => new Date(queuedAt.getTime() + settings.delayMinutes * 60 * 1000);

module.exports = { statusKeyOf, dhakaClock, inCallWindow, eligibilityProblem, digitAction, nextAttemptAt, firstAttemptAt };

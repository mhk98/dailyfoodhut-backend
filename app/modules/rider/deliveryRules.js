// Pure rules for Phase 2: delivery attempts, OTP proof, COD ledger, settlements and reports.
// No database access here, so each rule can be unit-tested. A failed check returns
// { statusCode, message }; a passing check returns null.

const crypto = require("crypto");

const fail = (statusCode, message) => ({ statusCode, message });

// ── Failed delivery reasons ──────────────────────────────────

const FAILED_REASONS = {
  customer_unavailable: "Customer unavailable",
  phone_unreachable: "Phone unreachable",
  refused: "Customer refused",
  wrong_address: "Wrong or incomplete address",
  customer_cancelled: "Customer cancelled on the spot",
  other: "Other (see note)",
};

const FAILED_REASON_CODES = Object.keys(FAILED_REASONS);

// After this many failed attempts the admin must decide what happens next (return or retry).
const ATTEMPTS_BEFORE_DECISION = 3;

// ── OTP proof ────────────────────────────────────────────────

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_WRONG_TRIES = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

// A random 6-digit code. The caller supplies the random source so tests can be exact.
const otpCodeFrom = (randomInt) => String(randomInt(0, 1000000)).padStart(6, "0");

// HMAC of "orderId:code" so a stored hash cannot be brute-forced without the server secret.
const hashOtp = (secret, orderId, code) =>
  crypto.createHmac("sha256", secret).update(`${orderId}:${code}`).digest("hex");

const safeEqualHex = (a, b) => {
  const left = Buffer.from(String(a), "hex");
  const right = Buffer.from(String(b), "hex");
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
};

// The newest OTP proof must still be usable: not expired, not used, not locked out.
const checkOtpUsable = ({ proof, now = Date.now() }) => {
  if (!proof) return fail(422, "No OTP was sent for this parcel. Send an OTP first");
  if (proof.verifiedAt) return fail(422, "This OTP has already been used");
  if (new Date(proof.expiresAt).getTime() <= now) return fail(422, "OTP expired. Send a new OTP");
  if ((proof.wrongTries || 0) >= OTP_MAX_WRONG_TRIES) {
    return fail(429, "Too many wrong codes. Send a new OTP");
  }
  return null;
};

// Resend throttle: one OTP per minute per parcel.
const checkOtpResend = ({ latestCreatedAt, now = Date.now() }) => {
  if (!latestCreatedAt) return null;
  if (now - new Date(latestCreatedAt).getTime() < OTP_RESEND_COOLDOWN_MS) {
    return fail(429, "Please wait a minute before sending another OTP");
  }
  return null;
};

// ── Delivery attempt ─────────────────────────────────────────

const DELIVERY_ENTRY_STATUSES = ["waiting_for_delivery", "in_transit"];

// A rider can only attempt delivery on a parcel that is with them and on the road.
const checkCanAttempt = ({ parcelStatus, riderId }) => {
  if (!riderId) return fail(409, "Assign a rider before recording a delivery attempt");
  if (!DELIVERY_ENTRY_STATUSES.includes(parcelStatus)) {
    return fail(409, `A delivery attempt needs the parcel to be in transit or waiting; it is ${parcelStatus}`);
  }
  return null;
};

// Delivered needs a verified OTP or a photo, and the cash collected must equal the COD due.
const checkDelivered = ({ hasProof, collected, codDue }) => {
  if (!hasProof) return fail(422, "Delivery needs an OTP or a delivery photo");
  const amount = Math.round(Number(collected) * 100) / 100;
  const due = Math.round(Number(codDue) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0) return fail(400, "Collected amount must be 0 or more");
  if (amount !== due) {
    return fail(422, `Collected ${amount} does not match the COD due ${due}. Partial collection is not supported yet`);
  }
  return null;
};

const checkFailedReason = (reasonCode) => {
  if (!FAILED_REASON_CODES.includes(reasonCode)) {
    return fail(400, `reasonCode must be one of: ${FAILED_REASON_CODES.join(", ")}`);
  }
  return null; // a note for "other" is checked by the service
};

// ── COD ledger ───────────────────────────────────────────────

// Ledger row types. Amounts are signed: money owed by the rider is positive.
//   collected   +  (parcel handed over at delivery)  — reversal rows are negative of the same type
//   handed_over -  (cash the rider gave back)
//   adjusted    ±  (manual correction with a reason)
const LEDGER_TYPES = ["collected", "handed_over", "adjusted"];

// Balance = sum of all rows. Positive means the rider still owes cash.
const balanceOf = (rows) => rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);

// A reversal must point at an original row that has not been reversed yet.
const checkReversible = ({ original, alreadyReversed }) => {
  if (!original) return fail(404, "Ledger entry not found");
  if (original.reversesId) return fail(409, "A reversal cannot be reversed");
  if (alreadyReversed) return fail(409, "This entry has already been reversed");
  return null;
};

// Manual adjustment: non-zero, two decimals, with a reason.
const checkAdjustment = ({ amount, reason }) => {
  if (!Number.isFinite(amount) || amount === 0) return fail(400, "Adjustment amount must not be zero");
  if (Math.abs(amount) > 200000) return fail(422, "Adjustment is too large for one entry");
  if (String(reason || "").trim().length < 3) return fail(422, "A reason of at least 3 characters is required");
  return null;
};

// ── Settlement batches ───────────────────────────────────────
// open -> verified -> closed, or open -> cancelled. A batch is verified by someone other than
// the person who opened it.

const SETTLEMENT_STATUSES = ["open", "verified", "closed", "cancelled"];

const checkSettlementVerify = ({ batch, verifierId, receivedAmount }) => {
  if (!batch) return fail(404, "Settlement not found");
  if (batch.status !== "open") return fail(409, `Only an open batch can be verified; this one is ${batch.status}`);
  if (Number(batch.createdById) === Number(verifierId)) {
    return fail(403, "The person who opened a settlement cannot verify it");
  }
  const received = Math.round(Number(receivedAmount) * 100) / 100;
  const expected = Math.round(Number(batch.expectedAmount) * 100) / 100;
  if (!Number.isFinite(received)) return fail(400, "receivedAmount is required");
  if (received !== expected) {
    return fail(422, `Received ${received} does not match the expected ${expected}`);
  }
  return null;
};

const checkSettlementClose = ({ batch }) => {
  if (!batch) return fail(404, "Settlement not found");
  if (batch.status !== "verified") return fail(409, "Only a verified batch can be closed");
  return null;
};

const checkSettlementCancel = ({ batch }) => {
  if (!batch) return fail(404, "Settlement not found");
  if (batch.status !== "open") return fail(409, "Only an open batch can be cancelled");
  return null;
};

// ── Reports ──────────────────────────────────────────────────

// Days since the entry was created, bucketed for the COD aging report.
const AGING_BUCKETS = [
  { key: "0_1", label: "0-1 days", max: 1 },
  { key: "2_3", label: "2-3 days", max: 3 },
  { key: "4_7", label: "4-7 days", max: 7 },
  { key: "8_plus", label: "8+ days", max: Infinity },
];

const agingBucketOf = (createdAt, now = Date.now()) => {
  const days = Math.floor((now - new Date(createdAt).getTime()) / (24 * 60 * 60 * 1000));
  return AGING_BUCKETS.find((bucket) => days <= bucket.max).key;
};

module.exports = {
  FAILED_REASONS,
  FAILED_REASON_CODES,
  ATTEMPTS_BEFORE_DECISION,
  OTP_TTL_MS,
  OTP_MAX_WRONG_TRIES,
  OTP_RESEND_COOLDOWN_MS,
  LEDGER_TYPES,
  SETTLEMENT_STATUSES,
  AGING_BUCKETS,
  otpCodeFrom,
  hashOtp,
  safeEqualHex,
  checkOtpUsable,
  checkOtpResend,
  checkCanAttempt,
  checkDelivered,
  checkFailedReason,
  balanceOf,
  checkReversible,
  checkAdjustment,
  checkSettlementVerify,
  checkSettlementClose,
  checkSettlementCancel,
  agingBucketOf,
};

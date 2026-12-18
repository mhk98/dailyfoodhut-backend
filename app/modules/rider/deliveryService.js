// Delivery attempts, OTP and photo proof, and the parcel timeline.
// Delivering a parcel always writes the attempt, its proof and the COD ledger row together.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Op } = require("sequelize");
const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const { UPLOAD_DIR } = require("../../../helpers/fileStorage");
const { recordRiderAudit } = require("./riderAudit");
const Rules = require("./deliveryRules");
const RiderRules = require("./riderRules");
const Ledger = require("./ledgerService");
const SmsMarketingService = require("../smsMarketing/smsMarketing.service");

// Delivery photos are kept outside the public /images folder.
const PROOF_DIR = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  process.env.PROOF_DIR || "private/proofs",
);
fs.mkdirSync(PROOF_DIR, { recursive: true });

const PHOTO_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);

const throwIfFails = (rule) => {
  if (rule) throw new ApiError(rule.statusCode, rule.message);
};

// RIDER_OTP_SECRET if set; otherwise TOKEN_SECRET, which the server already requires for login.
const otpSecret = () => {
  const secret = process.env.RIDER_OTP_SECRET || process.env.TOKEN_SECRET;
  if (!secret) throw new ApiError(500, "OTP secret is not configured on the server");
  return secret;
};

const loadOrder = async (orderId, transaction, lock = false) => {
  const order = await db.order.findByPk(orderId, {
    transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!order) throw new ApiError(404, "Order not found");
  return order;
};

const latestOtp = (orderId, transaction) =>
  db.deliveryProof.findOne({
    where: { orderId, kind: "otp" },
    order: [["Id", "DESC"]],
    transaction,
  });

// ── OTP ──────────────────────────────────────────────────────

const sendOtp = async (orderId, actor) => {
  const order = await loadOrder(orderId);
  // Same entry rule as a delivery attempt: a rider holds the parcel and it is on its way.
  throwIfFails(
    Rules.checkCanAttempt({
      parcelStatus: RiderRules.normalizeParcelStatus(order.parcelStatus),
      riderId: order.riderId,
    }),
  );
  throwIfFails(
    Rules.checkOtpResend({
      latestCreatedAt: (await latestOtp(order.Id))?.createdAt,
    }),
  );
  const phone = String(order.customerPhone || "").trim();
  if (!phone) throw new ApiError(422, "This order has no customer phone number");

  const secret = otpSecret();
  const code = Rules.otpCodeFrom((min, max) => crypto.randomInt(min, max));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + Rules.OTP_TTL_MS);

  const proof = await db.deliveryProof.create({
    orderId: order.Id,
    riderId: order.riderId,
    kind: "otp",
    otpHash: Rules.hashOtp(secret, order.Id, code),
    expiresAt,
    createdById: actor?.id ?? null,
  });
  // Older codes for this parcel stop working once a new one is sent.
  await db.deliveryProof.update(
    { expiresAt: now },
    { where: { orderId: order.Id, kind: "otp", Id: { [Op.ne]: proof.Id }, verifiedAt: null } },
  );

  const text =
    `Daily Food Hut: Order ${order.orderId} delivery OTP ${code}. ` +
    `Valid for 10 minutes. Do not share this code with anyone except the rider.`;
  const result = await SmsMarketingService.sendSmsToRecipients([{ phone }], text);
  if (!result?.sent) {
    await proof.update({ expiresAt: now });
    throw new ApiError(502, "OTP SMS could not be sent. Check the SMS gateway and try again");
  }

  await recordRiderAudit(actor, {
    entityType: "parcel",
    entityId: order.Id,
    action: "otp_sent",
    after: { proofId: proof.Id, expiresAt },
  });
  return { sent: true, expiresAt };
};

// ── Photo storage ────────────────────────────────────────────

// Moves an uploaded file from the public folder into the private proof folder.
const moveToPrivate = async (filename) => {
  const from = path.join(UPLOAD_DIR, filename);
  const to = path.join(PROOF_DIR, filename);
  try {
    await fs.promises.rename(from, to);
  } catch {
    await fs.promises.copyFile(from, to);
    await fs.promises.unlink(from);
  }
  return filename;
};

const discardUpload = async (file) => {
  if (!file?.filename) return;
  await fs.promises.unlink(path.join(UPLOAD_DIR, file.filename)).catch(() => {});
};

// Absolute path of a photo proof, after checking the row exists and is a photo.
const proofPhotoPath = async (proofId) => {
  const proof = await db.deliveryProof.findByPk(proofId);
  if (!proof || proof.kind !== "photo" || !proof.photoFile) {
    throw new ApiError(404, "Proof photo not found");
  }
  const file = path.join(PROOF_DIR, path.basename(proof.photoFile));
  if (!fs.existsSync(file)) throw new ApiError(404, "Proof photo file is missing");
  return file;
};

// ── Delivery attempts ────────────────────────────────────────

const nextAttemptNo = async (orderId, transaction) => {
  const count = await db.deliveryAttempt.count({ where: { orderId }, transaction });
  return count + 1;
};

// Shared by an attempt with a delivered outcome and by an admin override.
const completeDelivery = async ({ order, collected, proofKind, proofId, note, actor, transaction }) => {
  const attemptNo = await nextAttemptNo(order.Id, transaction);
  const attempt = await db.deliveryAttempt.create(
    {
      orderId: order.Id,
      riderId: order.riderId,
      attemptNo,
      outcome: "delivered",
      note: note || null,
      collectedAmount: Ledger.money(collected),
      proofKind,
      proofId: proofId || null,
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
    },
    { transaction },
  );
  if (proofId) {
    await db.deliveryProof.update({ attemptId: attempt.Id }, { where: { Id: proofId }, transaction });
  }
  await order.update({ parcelStatus: "delivered", parcelStatusAt: new Date() }, { transaction });
  await Ledger.postCollected({
    riderId: order.riderId,
    orderId: order.Id,
    amount: collected,
    actor,
    transaction,
  });
  return attempt;
};

const recordAttempt = async (orderId, input, actor, file) => {
  const photoName = file ? path.basename(file.filename || file.path || "") : null;
  if (photoName && !PHOTO_EXTENSIONS.has(path.extname(photoName).toLowerCase())) {
    await discardUpload(file);
    throw new ApiError(400, "Delivery photo must be jpg, png, webp or gif");
  }
  let movedPhoto = null;
  try {
    if (photoName) movedPhoto = await moveToPrivate(photoName);

    return await db.sequelize.transaction(async (transaction) => {
      const order = await loadOrder(orderId, transaction, true);
      throwIfFails(
        Rules.checkCanAttempt({
          parcelStatus: RiderRules.normalizeParcelStatus(order.parcelStatus),
          riderId: order.riderId,
        }),
      );

      if (input.outcome === "failed") {
        throwIfFails(Rules.checkFailedReason(input.reasonCode));
        if (input.reasonCode === "other" && !String(input.note || "").trim()) {
          throw new ApiError(422, "A note is required when the reason is Other");
        }
        const attemptNo = await nextAttemptNo(order.Id, transaction);
        const attempt = await db.deliveryAttempt.create(
          {
            orderId: order.Id,
            riderId: order.riderId,
            attemptNo,
            outcome: "failed",
            reasonCode: input.reasonCode,
            note: input.note || null,
            collectedAmount: 0,
            actorId: actor?.id ?? null,
            actorName: actor?.name ?? null,
          },
          { transaction },
        );
        // A failed attempt puts the parcel back to waiting; it is not on the road any more.
        if (order.parcelStatus === "in_transit") {
          await order.update({ parcelStatus: "waiting_for_delivery", parcelStatusAt: new Date() }, { transaction });
        }
        await recordRiderAudit(
          actor,
          {
            entityType: "parcel",
            entityId: order.Id,
            action: "delivery_failed",
            after: { attemptNo, reasonCode: input.reasonCode },
            note: input.note || null,
          },
          { transaction },
        );
        return {
          attempt,
          needsDecision: attemptNo >= Rules.ATTEMPTS_BEFORE_DECISION,
        };
      }

      // Delivered: check the proof first.
      let proof = null;
      if (input.otp) {
        const candidate = await latestOtp(order.Id, transaction);
        throwIfFails(Rules.checkOtpUsable({ proof: candidate }));
        const correct = Rules.safeEqualHex(
          candidate.otpHash,
          Rules.hashOtp(otpSecret(), order.Id, input.otp),
        );
        if (!correct) {
          // Count the wrong try outside this transaction so the count survives the rollback.
          await db.deliveryProof.update(
            { wrongTries: candidate.wrongTries + 1 },
            { where: { Id: candidate.Id } },
          );
          throw new ApiError(422, "Wrong OTP");
        }
        await candidate.update({ verifiedAt: new Date() }, { transaction });
        proof = candidate;
      } else if (movedPhoto) {
        proof = await db.deliveryProof.create(
          {
            orderId: order.Id,
            riderId: order.riderId,
            kind: "photo",
            photoFile: movedPhoto,
            verifiedAt: new Date(),
            createdById: actor?.id ?? null,
          },
          { transaction },
        );
      }

      const codDue = Ledger.codDueOf(order);
      throwIfFails(
        Rules.checkDelivered({
          hasProof: Boolean(proof),
          // Not sent = the rider confirms the full COD due; a different amount is rejected.
          collected: input.collectedAmount ?? codDue,
          codDue,
        }),
      );

      const attempt = await completeDelivery({
        order,
        collected: codDue,
        proofKind: proof.kind,
        proofId: proof.Id,
        note: input.note,
        actor,
        transaction,
      });
      await recordRiderAudit(
        actor,
        {
          entityType: "parcel",
          entityId: order.Id,
          action: "parcel_delivered",
          after: { attemptNo: attempt.attemptNo, collected: codDue, proofKind: proof.kind },
          note: input.note || null,
        },
        { transaction },
      );
      return { attempt, collected: codDue };
    });
  } catch (error) {
    // Nothing was saved: remove the photo we moved so it does not linger without a row.
    if (movedPhoto) {
      await fs.promises.unlink(path.join(PROOF_DIR, movedPhoto)).catch(() => {});
    }
    throw error;
  }
};

// Admin override: sets a parcel delivered without an attempt. Caller checks the permission.
const overrideDelivered = async ({ order, reason, actor, transaction }) => {
  const codDue = Ledger.codDueOf(order);
  const attempt = await completeDelivery({
    order,
    collected: codDue,
    proofKind: "override",
    proofId: null,
    note: reason,
    actor,
    transaction,
  });
  return attempt;
};

const listAttempts = async (orderId) => {
  const order = await db.order.findByPk(orderId, { attributes: ["Id"] });
  if (!order) throw new ApiError(404, "Order not found");
  return db.deliveryAttempt.findAll({
    where: { orderId: order.Id },
    order: [["attemptNo", "ASC"]],
  });
};

// ── Timeline ─────────────────────────────────────────────────

// Everything that happened to a parcel, oldest first: status changes, attempts, OTP sends
// and COD postings.
const timeline = async (orderId) => {
  const order = await db.order.findByPk(orderId, { attributes: ["Id", "orderId"] });
  if (!order) throw new ApiError(404, "Order not found");

  const [audits, attempts, ledger] = await Promise.all([
    db.riderAuditLog.findAll({ where: { entityType: "parcel", entityId: String(order.Id) }, raw: true }),
    db.deliveryAttempt.findAll({ where: { orderId: order.Id }, raw: true }),
    db.codLedger.findAll({ where: { orderId: order.Id }, raw: true }),
  ]);

  const events = [
    ...audits.map((row) => ({ at: row.createdAt, kind: "audit", action: row.action, actor: row.actorName, before: row.before, after: row.after, note: row.note })),
    ...attempts.map((row) => ({
      at: row.createdAt,
      kind: "attempt",
      action: row.outcome,
      actor: row.actorName,
      attemptNo: row.attemptNo,
      reasonCode: row.reasonCode,
      collected: row.collectedAmount,
      proofKind: row.proofKind,
      proofId: row.proofId,
      note: row.note,
    })),
    ...ledger.map((row) => ({ at: row.createdAt, kind: "cod", action: row.reversesId ? "reversal" : row.type, actor: row.actorName, amount: row.amount, note: row.reason })),
  ];
  events.sort((a, b) => new Date(a.at) - new Date(b.at));
  return events;
};

module.exports = {
  PROOF_DIR,
  sendOtp,
  recordAttempt,
  overrideDelivered,
  listAttempts,
  proofPhotoPath,
  timeline,
};

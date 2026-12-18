// Rider app: what a rider can do with their own account. Every function here starts from the
// logged-in user, finds the Riders row linked to that user, and only touches that rider's parcels.
// Admin-side rules (assign, reopen, override) stay in rider.service.js.

const db = require("../../../models");
const ApiError = require("../../../error/ApiError");
const RiderService = require("./rider.service");
const Ledger = require("./ledgerService");
const Rules = require("./riderRules");
const { recordRiderAudit } = require("./riderAudit");
const { emitToUser } = require("../../realtime/socket");
const Push = require("./push.service");
const NotificationService = require("../notification/notification.service");
const SmsMarketingService = require("../smsMarketing/smsMarketing.service");

// The active rider linked to this login. Anyone else gets 403.
const getMyRider = async (userId) => {
  const rider = await db.rider.findOne({ where: { userId, status: "active" } });
  if (!rider) throw new ApiError(403, "No active rider account is linked to this user");
  return rider;
};

const getMe = async (rider) => ({
  rider: {
    Id: rider.Id,
    name: rider.name,
    phone: rider.phone,
    area: rider.area,
    vehicleType: rider.vehicleType,
  },
  balance: await Ledger.riderBalance(rider.Id),
});

// Parcels of this rider only. The admin list is reused; the rider id is forced, not taken from the query.
// Each row also says when this rider accepted the current assignment (null = not yet).
const listMyParcels = async (rider, query = {}) => {
  const result = await RiderService.listParcels({ ...query, riderId: rider.Id });
  const ids = result.data.map((row) => row.Id);
  const open = ids.length
    ? await db.riderAssignment.findAll({
        where: { riderId: rider.Id, orderId: ids, unassignedAt: null },
        attributes: ["orderId", "acceptedAt"],
        raw: true,
      })
    : [];
  const acceptedAt = new Map(open.map((row) => [row.orderId, row.acceptedAt]));
  return {
    ...result,
    data: result.data.map((row) => ({ ...row, acceptedAt: acceptedAt.get(row.Id) || null })),
  };
};

// Throws unless the parcel is assigned to this rider. Used before any parcel action.
const assertOwnParcel = async (rider, orderId) => {
  const order = await db.order.findByPk(orderId, { attributes: ["Id", "riderId"] });
  if (!order) throw new ApiError(404, "Order not found");
  if (Number(order.riderId) !== Number(rider.Id)) {
    throw new ApiError(403, "This parcel is not assigned to you");
  }
  return order;
};

// The rider accepts the current assignment. Acceptance is recorded, not required: the admin
// can still see which parcels a rider has not yet acknowledged.
const acceptAssignment = async (rider, orderId, actor) =>
  db.sequelize.transaction(async (transaction) => {
    const order = await db.order.findByPk(orderId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!order) throw new ApiError(404, "Order not found");
    if (Number(order.riderId) !== Number(rider.Id)) {
      throw new ApiError(403, "This parcel is not assigned to you");
    }

    const current = await db.riderAssignment.findOne({
      where: { orderId: order.Id, riderId: rider.Id, unassignedAt: null },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!current) throw new ApiError(409, "No open assignment found for this parcel");
    if (current.acceptedAt) return current; // Already accepted: nothing to change.

    await current.update({ acceptedAt: new Date() }, { transaction });
    await recordRiderAudit(
      actor,
      {
        entityType: "parcel",
        entityId: order.Id,
        action: "parcel_accepted",
        after: { riderId: rider.Id },
      },
      { transaction },
    );
    return current;
  });

// The rider moves their own parcel to pickup or transit. Delivered and failed go through attempts.
const changeMyStatus = async (rider, orderId, parcelStatus, actor) => {
  const rule = Rules.checkRiderSelfStatus({ to: parcelStatus });
  if (rule) throw new ApiError(rule.statusCode, rule.message);
  await assertOwnParcel(rider, orderId);
  return RiderService.updateParcelStatus(orderId, parcelStatus, actor, {
    canReopen: false,
    canOverride: false,
  });
};

// Tell the rider's app that new parcels were assigned. Best effort: a failed push never fails the assignment.
const notifyRiderAssigned = async (riderId, orderIds) => {
  if (!riderId || !orderIds?.length) return;
  let rider;
  try {
    rider = await db.rider.findByPk(riderId, { attributes: ["Id", "name", "phone", "userId", "status"] });
  } catch (error) {
    console.error("Rider assignment lookup failed:", error.message);
    return;
  }
  if (!rider || rider.status !== "active") return;
  const count = orderIds.length;

  // Each channel has its own try: a failed in-app notification must not stop the SMS, and the reverse.
  // 1. Live event for the open rider app, and an in-app notification (kept in the notifications list).
  if (rider.userId) {
    try {
      emitToUser(rider.userId, "rider:assigned", { orderIds, count });
      await NotificationService.createForUsers([rider.userId], {
        title: "নতুন parcel",
        message: `${count} টি parcel আপনাকে দেওয়া হয়েছে`,
        type: "rider_assignment",
        priority: "high",
        data: { orderIds },
      });
    } catch (error) {
      console.error("Rider assignment in-app notification failed:", error.message);
    }
  }

  // 2. SMS to the rider's phone, one message per assignment batch. Off when the SMS gateway is off.
  if (rider.phone) {
    try {
      if (await SmsMarketingService.isSmsEventEnabled("riderAssign")) {
        await SmsMarketingService.sendSmsToRecipients(
          [{ phone: rider.phone }],
          `Daily Food Hut: ${count} new parcel(s) assigned to you. Open the rider app to see them.`,
        );
      }
    } catch (error) {
      console.error("Rider assignment SMS failed:", error.message);
    }
  }

  // 3. Web Push to the rider's browsers. Off unless VAPID is configured; never throws.
  if (rider.userId) {
    await Push.notifyUser(rider.userId, {
      title: "নতুন parcel",
      body: `${count} টি parcel আপনাকে দেওয়া হয়েছে`,
      url: "/",
      tag: "rider-assignment",
    });
  }
};

// A delivery photo belongs to a parcel; the rider may see it only for their own parcel.
const assertOwnProof = async (rider, proofId) => {
  const proof = await db.deliveryProof.findByPk(proofId, { attributes: ["Id", "orderId"] });
  if (!proof) throw new ApiError(404, "Proof not found");
  await assertOwnParcel(rider, proof.orderId);
  return proof;
};

module.exports = {
  assertOwnProof,
  getMyRider,
  getMe,
  listMyParcels,
  assertOwnParcel,
  acceptAssignment,
  changeMyStatus,
  notifyRiderAssigned,
};

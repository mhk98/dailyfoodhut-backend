// Rider app routes (/riders/me/...). The rider is always the one linked to the logged-in user.
const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Self = require("./riderSelf.service");
const Push = require("./push.service");
const V = require("./riderValidation");
const { actorOf } = require("./riderAudit");
const { notifyParcelsChanged } = require("./riderRealtime");

const ok = (message, data, meta) => (res) =>
  sendResponse(res, { statusCode: 200, success: true, message, data, ...(meta ? { meta } : {}) });

// Step 1 for every /me route: find the rider linked to this login.
const requireMyRider = async (req, res, next) => {
  try {
    req.myRider = await Self.getMyRider(req.user.Id);
    next();
  } catch (error) {
    next(error);
  }
};

// Step 2 for parcel routes: the parcel in the URL must be assigned to this rider.
const requireOwnProof = async (req, res, next) => {
  try {
    await Self.assertOwnProof(req.myRider, V.idParam(req.params.proofId, "proofId"));
    next();
  } catch (error) {
    next(error);
  }
};

const requireOwnParcel = async (req, res, next) => {
  try {
    await Self.assertOwnParcel(req.myRider, V.idParam(req.params.orderId, "orderId"));
    next();
  } catch (error) {
    next(error);
  }
};

const me = catchAsync(async (req, res) => {
  ok("Rider profile fetched", await Self.getMe(req.myRider))(res);
});

const listParcels = catchAsync(async (req, res) => {
  const result = await Self.listMyParcels(req.myRider, V.parcelQuery(req.query));
  ok("Parcels fetched!", result.data, result.meta)(res);
});

const accept = catchAsync(async (req, res) => {
  const data = await Self.acceptAssignment(req.myRider, V.idParam(req.params.orderId, "orderId"), actorOf(req));
  notifyParcelsChanged([Number(req.params.orderId)], "accepted");
  ok("Assignment accepted", data)(res);
});

const changeStatus = catchAsync(async (req, res) => {
  const input = V.statusInput(req.body);
  const data = await Self.changeMyStatus(
    req.myRider,
    V.idParam(req.params.orderId, "orderId"),
    input.parcelStatus,
    actorOf(req),
  );
  notifyParcelsChanged([Number(req.params.orderId)], "status");
  ok("Parcel status updated!", data)(res);
});

// Web Push (rider app notifications). The key is null when VAPID is not configured on the server.
const pushKey = catchAsync(async (req, res) => {
  const key = Push.publicKey();
  ok("Push key fetched", { publicKey: key, enabled: Boolean(key) })(res);
});

const pushSubscribe = catchAsync(async (req, res) => {
  const data = await Push.saveSubscription(req.user.Id, req.body?.subscription ?? req.body, req.get("user-agent"));
  ok("Notifications enabled", data)(res);
});

const pushUnsubscribe = catchAsync(async (req, res) => {
  const data = await Push.removeSubscription(req.user.Id, req.body?.endpoint);
  ok("Notifications disabled", data)(res);
});

module.exports = {
  pushKey,
  pushSubscribe,
  pushUnsubscribe,
  requireMyRider,
  requireOwnParcel,
  requireOwnProof,
  me,
  listParcels,
  accept,
  changeStatus,
};

const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Service = require("./rider.service");
const RiderSelf = require("./riderSelf.service");
const { notifyParcelsChanged } = require("./riderRealtime");
const { actorOf } = require("./riderAudit");
const V = require("./riderValidation");
const { ENUM_USER_ROLE } = require("../../enums/user");
const RolePermissionService = require("../rolePermission/rolePermission.service");
const { MENU_PERMISSIONS: P } = require("../../enums/menuPermissions");

// Manual delivery override (no OTP/photo): rider managers. Legacy rider_pickup also qualifies.
const canOverrideDelivery = (req) =>
  RolePermissionService.hasMenuPermission(req.menuPermissions || [], P.RIDER_MANAGE);

const ok = (message, data, meta) => (res) =>
  sendResponse(res, { statusCode: 200, success: true, message, data, ...(meta ? { meta } : {}) });

// Only the super admin can reopen a closed (delivered/returned) parcel. A permission is not
// enough: legacy rider_pickup holders must not be able to reopen COD they already settled.
const canReopenParcels = (req) => req.user?.role === ENUM_USER_ROLE.SUPER_ADMIN;

const listRiders = catchAsync(async (req, res) => {
  const data = await Service.listRiders(V.riderQuery(req.query));
  ok("Riders fetched!", data)(res);
});

const createRider = catchAsync(async (req, res) => {
  const data = await Service.createRider(V.riderInput(req.body), actorOf(req));
  sendResponse(res, { statusCode: 201, success: true, message: "Rider created!", data });
});

const updateRider = catchAsync(async (req, res) => {
  const data = await Service.updateRider(
    V.idParam(req.params.id),
    V.riderInput(req.body, { partial: true }),
    actorOf(req),
  );
  ok("Rider updated!", data)(res);
});

const deleteRider = catchAsync(async (req, res) => {
  const data = await Service.deleteRider(V.idParam(req.params.id), actorOf(req));
  ok("Rider deleted!", data)(res);
});

const listParcels = catchAsync(async (req, res) => {
  const result = await Service.listParcels(V.parcelQuery(req.query));
  ok("Parcels fetched!", result.data, result.meta)(res);
});

const assignRider = catchAsync(async (req, res) => {
  const input = V.assignInput(req.body);
  const orderId = V.idParam(req.params.orderId, "orderId");
  const data = await Service.assignRider(orderId, input.riderId, actorOf(req), { note: input.note });
  await RiderSelf.notifyRiderAssigned(input.riderId, [orderId]);
  notifyParcelsChanged([orderId], "assigned");
  ok("Rider assigned!", data)(res);
});

// Many parcels at once. Each parcel is reported on its own; see the failed list.
const bulkAssign = catchAsync(async (req, res) => {
  const input = V.bulkAssignInput(req.body);
  const result = await Service.bulkAssign(input.orderIds, input.riderId, actorOf(req), { note: input.note });
  const failedIds = new Set(result.failed.map((row) => row.orderId));
  await RiderSelf.notifyRiderAssigned(
    input.riderId,
    input.orderIds.filter((id) => !failedIds.has(id)),
  );
  notifyParcelsChanged(input.orderIds, "bulk_assigned");
  ok("Bulk assign finished", result)(res);
});

const bulkStatus = catchAsync(async (req, res) => {
  const input = V.bulkStatusInput(req.body);
  const result = await Service.bulkStatus(input.orderIds, input.parcelStatus, actorOf(req), {
    reason: input.reason,
    canReopen: canReopenParcels(req),
    canOverride: canOverrideDelivery(req),
  });
  notifyParcelsChanged(input.orderIds, "bulk_status");
  ok("Bulk status finished", result)(res);
});

const updateParcelStatus = catchAsync(async (req, res) => {
  const input = V.statusInput(req.body);
  const data = await Service.updateParcelStatus(
    V.idParam(req.params.orderId, "orderId"),
    input.parcelStatus,
    actorOf(req),
    {
      reason: input.reason,
      canReopen: canReopenParcels(req),
      canOverride: canOverrideDelivery(req),
    },
  );
  notifyParcelsChanged([Number(req.params.orderId)], "status");
  ok("Parcel status updated!", data)(res);
});

const listAssignmentHistory = catchAsync(async (req, res) => {
  const data = await Service.listAssignmentHistory(V.idParam(req.params.orderId, "orderId"));
  ok("Assignment history fetched!", data)(res);
});

const suggestRiders = catchAsync(async (req, res) => {
  const data = await Service.suggestRiders(V.suggestQuery(req.query));
  ok("Riders suggested", data)(res);
});

const getCollections = catchAsync(async (req, res) => {
  const data = await Service.getCollections();
  ok("Collections fetched!", data)(res);
});

const addDeposit = catchAsync(async (req, res) => {
  const input = V.depositInput(req.body);
  const data = await Service.addDeposit(V.idParam(req.params.id), input, actorOf(req));
  sendResponse(res, { statusCode: 201, success: true, message: "Deposit recorded!", data });
});

module.exports = {
  listRiders,
  createRider,
  updateRider,
  deleteRider,
  listParcels,
  assignRider,
  bulkAssign,
  bulkStatus,
  updateParcelStatus,
  listAssignmentHistory,
  getCollections,
  addDeposit,
  suggestRiders,
};

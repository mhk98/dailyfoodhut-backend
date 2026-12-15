const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Service = require("./rider.service");

const ok = (message, data, meta) => (res) =>
  sendResponse(res, { statusCode: 200, success: true, message, data, ...(meta ? { meta } : {}) });

const listRiders = catchAsync(async (req, res) => {
  const data = await Service.listRiders(req.query);
  ok("Riders fetched!", data)(res);
});

const createRider = catchAsync(async (req, res) => {
  const data = await Service.createRider(req.body);
  sendResponse(res, { statusCode: 201, success: true, message: "Rider created!", data });
});

const updateRider = catchAsync(async (req, res) => {
  const data = await Service.updateRider(req.params.id, req.body);
  ok("Rider updated!", data)(res);
});

const deleteRider = catchAsync(async (req, res) => {
  const data = await Service.deleteRider(req.params.id);
  ok("Rider deleted!", data)(res);
});

const listParcels = catchAsync(async (req, res) => {
  const result = await Service.listParcels(req.query);
  ok("Parcels fetched!", result.data, result.meta)(res);
});

const assignRider = catchAsync(async (req, res) => {
  const data = await Service.assignRider(req.params.orderId, req.body.riderId);
  ok("Rider assigned!", data)(res);
});

const updateParcelStatus = catchAsync(async (req, res) => {
  const data = await Service.updateParcelStatus(req.params.orderId, req.body.parcelStatus);
  ok("Parcel status updated!", data)(res);
});

const getCollections = catchAsync(async (req, res) => {
  const data = await Service.getCollections();
  ok("Collections fetched!", data)(res);
});

const addDeposit = catchAsync(async (req, res) => {
  const data = await Service.addDeposit(req.params.id, req.body);
  sendResponse(res, { statusCode: 201, success: true, message: "Deposit recorded!", data });
});

module.exports = {
  listRiders,
  createRider,
  updateRider,
  deleteRider,
  listParcels,
  assignRider,
  updateParcelStatus,
  getCollections,
  addDeposit,
};

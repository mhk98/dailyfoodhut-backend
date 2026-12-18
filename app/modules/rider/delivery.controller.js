const path = require("path");
const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const ApiError = require("../../../error/ApiError");
const DeliveryService = require("./deliveryService");
const V = require("./deliveryValidation");
const { actorOf } = require("./riderAudit");
const { notifyParcelsChanged } = require("./riderRealtime");

const ok = (message, data) => (res) => sendResponse(res, { statusCode: 200, success: true, message, data });

const idOf = (value, field = "orderId") => {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new ApiError(400, `${field} must be a positive whole number`);
  }
  return number;
};

const sendOtp = catchAsync(async (req, res) => {
  const data = await DeliveryService.sendOtp(idOf(req.params.orderId), actorOf(req));
  ok("OTP sent to the customer", data)(res);
});

const recordAttempt = catchAsync(async (req, res) => {
  const input = V.attemptInput(req.body);
  const data = await DeliveryService.recordAttempt(
    idOf(req.params.orderId),
    input,
    actorOf(req),
    req.file,
  );
  notifyParcelsChanged([idOf(req.params.orderId)], input.outcome === "delivered" ? "delivered" : "failed_attempt");
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: input.outcome === "delivered" ? "Delivery recorded" : "Failed attempt recorded",
    data,
  });
});

const listAttempts = catchAsync(async (req, res) => {
  const data = await DeliveryService.listAttempts(idOf(req.params.orderId));
  ok("Delivery attempts fetched", data)(res);
});

const timeline = catchAsync(async (req, res) => {
  const data = await DeliveryService.timeline(idOf(req.params.orderId));
  ok("Timeline fetched", data)(res);
});

// Streams a private delivery photo. The file never sits in a public folder.
const proofPhoto = catchAsync(async (req, res) => {
  const file = await DeliveryService.proofPhotoPath(idOf(req.params.proofId, "proofId"));
  res.setHeader("Cache-Control", "private, no-store");
  res.sendFile(path.resolve(file));
});

module.exports = { sendOtp, recordAttempt, listAttempts, timeline, proofPhoto };

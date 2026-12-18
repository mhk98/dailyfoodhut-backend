// Phase 4 HTTP handlers: suspension, attendance, SLA alerts, metrics.
const catchAsync = require("../../../shared/catchAsync");
const sendResponse = require("../../../shared/sendResponse");
const Workforce = require("./workforce.service");
const V = require("./riderValidation");
const { actorOf } = require("./riderAudit");

const ok = (message, data) => (res) => sendResponse(res, { statusCode: 200, success: true, message, data });

// ── Admin ──

const suspendRider = catchAsync(async (req, res) => {
  const input = V.suspendInput(req.body);
  const data = await Workforce.suspendRider(V.idParam(req.params.id), input.reason, actorOf(req));
  ok("Rider suspended", data.toJSON())(res);
});

const reinstateRider = catchAsync(async (req, res) => {
  const data = await Workforce.reinstateRider(V.idParam(req.params.id), actorOf(req));
  ok("Rider reinstated", data.toJSON())(res);
});

const riderMetrics = catchAsync(async (req, res) => {
  const data = await Workforce.riderMetrics(V.idParam(req.params.id), V.rangeQuery(req.query));
  ok("Rider metrics fetched", data)(res);
});

const riderAttendance = catchAsync(async (req, res) => {
  const range = V.rangeQuery(req.query);
  const data = await Workforce.listShifts(V.idParam(req.params.id), range);
  ok("Attendance fetched", data)(res);
});

const lateParcels = catchAsync(async (req, res) => {
  const data = await Workforce.listLateParcels();
  ok("Late parcels fetched", data)(res);
});

// ── Rider app (req.myRider is set by riderSelf.controller.requireMyRider) ──

const myCheckIn = catchAsync(async (req, res) => {
  const data = await Workforce.checkIn(req.myRider);
  ok("Checked in", data.toJSON())(res);
});

const myCheckOut = catchAsync(async (req, res) => {
  const data = await Workforce.checkOut(req.myRider);
  ok("Checked out", data.toJSON())(res);
});

const myShift = catchAsync(async (req, res) => {
  const data = await Workforce.currentShift(req.myRider);
  ok("Shift fetched", data ? data.toJSON() : null)(res);
});

module.exports = {
  suspendRider,
  reinstateRider,
  riderMetrics,
  riderAttendance,
  lateParcels,
  myCheckIn,
  myCheckOut,
  myShift,
};

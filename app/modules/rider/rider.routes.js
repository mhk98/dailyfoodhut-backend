const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireMenuPermission } = require("../../middlewares/requireMenuPermission");
const { uploadProofPhoto } = require("../../middlewares/upload");
const C = require("./rider.controller");
const D = require("./delivery.controller");
const G = require("./cod.controller");
const S = require("./riderSelf.controller");
const W = require("./workforce.controller");
const F = require("./workforceFinance.controller");
const { MENU_PERMISSIONS: P } = require("../../enums/menuPermissions");

// Each action has its own permission. Legacy rider_pickup satisfies all of them.
const can = (permission) => [auth(), requireMenuPermission(permission)];

// Specific paths first so "parcels", "cod", "reports", "settlements" are not read as a rider id.

// Rider app (Phase 3): a rider works only on their own linked account and own parcels.
// Login is enough here; the rider link and the parcel ownership are checked in the middleware.
const mine = [auth(), S.requireMyRider];
const ownParcel = S.requireOwnParcel;
router.get("/me", ...mine, S.me);
router.get("/me/parcels", ...mine, S.listParcels);
router.post("/me/parcels/:orderId/accept", ...mine, ownParcel, S.accept);
router.patch("/me/parcels/:orderId/status", ...mine, ownParcel, S.changeStatus);
router.get("/me/parcels/:orderId/timeline", ...mine, ownParcel, D.timeline);
router.get("/me/parcels/:orderId/attempts", ...mine, ownParcel, D.listAttempts);
router.post("/me/parcels/:orderId/otp", ...mine, ownParcel, D.sendOtp);
router.post("/me/parcels/:orderId/attempts", ...mine, ownParcel, uploadProofPhoto, D.recordAttempt);
router.get("/me/proofs/:proofId/photo", ...mine, S.requireOwnProof, D.proofPhoto);
// Attendance (Phase 4): the rider's own shift
router.get("/me/shift", ...mine, W.myShift);
router.post("/me/check-in", ...mine, W.myCheckIn);
router.post("/me/check-out", ...mine, W.myCheckOut);
router.get("/me/route", ...mine, F.myRoute);
// Web Push (rider app notifications): the key the browser needs, and the browser's subscription.
router.get("/me/push/key", auth(), S.pushKey);
router.post("/me/push/subscription", ...mine, S.pushSubscribe);
router.delete("/me/push/subscription", ...mine, S.pushUnsubscribe);

// Parcels
router.get("/parcels", ...can(P.RIDER_VIEW), C.listParcels);
router.post("/parcels/bulk-assign", ...can(P.RIDER_ASSIGN), C.bulkAssign);
router.post("/parcels/bulk-status", ...can(P.RIDER_STATUS), C.bulkStatus);
router.patch("/parcels/:orderId/assign", ...can(P.RIDER_ASSIGN), C.assignRider);
router.patch("/parcels/:orderId/status", ...can(P.RIDER_STATUS), C.updateParcelStatus);
router.get("/parcels/:orderId/history", ...can(P.RIDER_VIEW), C.listAssignmentHistory);
router.get("/parcels/:orderId/timeline", ...can(P.RIDER_VIEW), D.timeline);

// Delivery: OTP, attempts (with optional photo field "image"), proof photo
router.post("/parcels/:orderId/otp", ...can(P.RIDER_STATUS), D.sendOtp);
router.get("/parcels/:orderId/attempts", ...can(P.RIDER_VIEW), D.listAttempts);
router.post("/parcels/:orderId/attempts", ...can(P.RIDER_STATUS), uploadProofPhoto, D.recordAttempt);
router.get("/proofs/:proofId/photo", ...can(P.RIDER_VIEW), D.proofPhoto);

// COD ledger
router.get("/collections", ...can(P.RIDER_COD_VIEW), C.getCollections);
router.get("/cod/ledger", ...can(P.RIDER_COD_VIEW), G.listLedger);
router.post("/:id/deposits", ...can(P.RIDER_COD_COLLECT), C.addDeposit);
router.post("/:id/adjustments", ...can(P.RIDER_MANAGE), G.createAdjustment);

// Settlements
router.get("/settlements", ...can(P.RIDER_COD_VIEW), G.listSettlements);
router.get("/settlements/:id", ...can(P.RIDER_COD_VIEW), G.getSettlement);
router.post("/settlements/:id/verify", ...can(P.RIDER_SETTLE_VERIFY), G.verifySettlement);
router.post("/settlements/:id/close", ...can(P.RIDER_SETTLE_VERIFY), G.closeSettlement);
router.post("/settlements/:id/cancel", ...can(P.RIDER_SETTLE), G.cancelSettlement);
router.post("/:id/settlements", ...can(P.RIDER_SETTLE), G.openSettlement);

// Reports
router.get("/reports/daily", ...can(P.RIDER_REPORT), G.dailyReport);
router.get("/reports/cod-aging", ...can(P.RIDER_REPORT), G.codAgingReport);
router.get("/reports/failed-reasons", ...can(P.RIDER_REPORT), G.failedReasonReport);

// Riders
router.get("/suggest", ...can(P.RIDER_VIEW), C.suggestRiders);

// Phase 4: SLA alerts, suspension, metrics, attendance
// Phase 4b: settings, payroll, claims, summary email, route
router.get("/settings", ...can(P.RIDER_MANAGE), F.getSettings);
router.put("/settings", ...can(P.RIDER_MANAGE), F.saveSettings);
router.post("/payroll/runs", ...can(P.RIDER_MANAGE), F.createPayroll);
router.get("/payroll/runs", ...can(P.RIDER_MANAGE), F.listPayroll);
router.get("/payroll/runs/:id", ...can(P.RIDER_MANAGE), F.getPayroll);
router.post("/claims", ...can(P.RIDER_MANAGE), F.createClaim);
router.get("/claims", ...can(P.RIDER_VIEW), F.listClaims);
router.post("/claims/:id/decide", ...can(P.RIDER_MANAGE), F.decideClaim);
router.post("/claims/:id/pay", ...can(P.RIDER_MANAGE), F.payClaim);
router.post("/payroll/runs/:id/approve", ...can(P.RIDER_MANAGE), F.approvePayroll);
router.get("/payroll/runs/:id/export", ...can(P.RIDER_MANAGE), F.exportPayroll);
router.post("/reports/run-due", ...can(P.RIDER_REPORT), F.runReports);
router.get("/:id/route", ...can(P.RIDER_VIEW), F.riderRoute);

router.get("/sla/late", ...can(P.RIDER_VIEW), W.lateParcels);
router.post("/:id/suspend", ...can(P.RIDER_MANAGE), W.suspendRider);
router.post("/:id/reinstate", ...can(P.RIDER_MANAGE), W.reinstateRider);
router.get("/:id/metrics", ...can(P.RIDER_VIEW), W.riderMetrics);
router.get("/:id/attendance", ...can(P.RIDER_VIEW), W.riderAttendance);

router.get("/", ...can(P.RIDER_VIEW), C.listRiders);
router.post("/", ...can(P.RIDER_MANAGE), C.createRider);
router.put("/:id", ...can(P.RIDER_MANAGE), C.updateRider);
router.delete("/:id", ...can(P.RIDER_MANAGE), C.deleteRider);

module.exports = router;

const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireMenuPermission } = require("../../middlewares/requireMenuPermission");
const C = require("./rider.controller");

const guard = [auth(), requireMenuPermission("rider_pickup")];

// Specific paths first so "parcels" / "collections" are not read as a rider id.
router.get("/parcels", ...guard, C.listParcels);
router.patch("/parcels/:orderId/assign", ...guard, C.assignRider);
router.patch("/parcels/:orderId/status", ...guard, C.updateParcelStatus);
router.get("/collections", ...guard, C.getCollections);
router.post("/:id/deposits", ...guard, C.addDeposit);

router.get("/", ...guard, C.listRiders);
router.post("/", ...guard, C.createRider);
router.put("/:id", ...guard, C.updateRider);
router.delete("/:id", ...guard, C.deleteRider);

module.exports = router;

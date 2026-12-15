const router = require("express").Router();
const auth = require("../../middlewares/auth");
const { requireMenuPermission } = require("../../middlewares/requireMenuPermission");
const C = require("./employeeActivity.controller");

router.get("/", auth(), requireMenuPermission("employee_activity"), C.getEmployeeActivity);

module.exports = router;

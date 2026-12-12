const router = require("express").Router();
const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const C = require("./smsMarketing.controller");

const staff = auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN);

router.post("/send", staff, C.sendSmsMarketing);
router.post("/single", staff, C.sendSingleSms);
router.get("/recipients", staff, C.getRecipients);
router.get("/groups", staff, C.getGroups);
router.put("/groups", staff, C.saveGroups);
router.post("/groups/send", staff, C.sendGroups);

module.exports = router;

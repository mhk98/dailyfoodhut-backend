const express = require("express");
const { ENUM_USER_ROLE } = require("../../enums/user");
const auth = require("../../middlewares/auth");
const C = require("./callCenter.controller");

const router = express.Router();

// Agents (cs) place calls and record outcomes; admins also manage settings and agents.
const agents = auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN, ENUM_USER_ROLE.CS);
const managers = auth(ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN);

router.post("/originate", agents, C.originate);
router.post("/:id/outcome", agents, C.outcome);
router.post("/:id/notes", agents, C.addNote);
router.get("/", agents, C.listCalls);
router.get("/status", agents, C.status);
router.get("/result-codes", agents, C.resultCodes);
router.get("/softphone", agents, C.softphone);
router.put("/presence", agents, C.setPresence);
router.get("/callbacks/summary", agents, C.callbackSummary);
router.get("/callbacks", agents, C.callbacks);
router.post("/callbacks/:id/call", agents, C.callbackCall);
router.get("/auto-jobs", managers, C.autoJobs);
router.get("/today", agents, C.todayCards);
router.put("/:id/analysis", managers, C.setAnalysis);
router.post("/:id/analysis/run", managers, C.runCallAnalysis);
router.get("/scoring-rules", managers, C.scoringRules);
router.put("/scoring-rules", managers, C.saveScoringRules);
router.post("/auto/queue", agents, C.queueAuto);
router.post("/auto/retry-no-answer", agents, C.retryAutoNoAnswer);
router.get("/:id/recording", agents, C.recording);
router.get("/report", agents, C.report);

router.get("/settings", managers, C.getSettings);
router.put("/settings", managers, C.saveSettings);
router.get("/ai-models", managers, C.getAiModels);
router.put("/ai-keys/:provider", managers, C.saveAiKey);
router.delete("/ai-keys/:provider", managers, C.deleteAiKey);
router.get("/agents", managers, C.listAgents);
router.put("/agents/:userId", managers, C.saveAgent);

module.exports = router;

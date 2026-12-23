// Database access for call analysis (call_analysis) and scoring rules (scoring_rules).
const { Op } = require("sequelize");
const db = require("../../../models");
const { DEFAULT_SCORING_RULES } = require("./analysis/scoring");

module.exports = {
  async getAnalysis(callId) {
    return db.CallAnalysis.findOne({ where: { call_id: callId }, raw: true });
  },
  async saveAnalysis(callId, data) {
    const [row, created] = await db.CallAnalysis.findOrCreate({ where: { call_id: callId }, defaults: { call_id: callId, ...data } });
    if (!created) await row.update(data);
  },
  // Analyses made since the given time (for the daily limit).
  // Counts rows whose analysis ran since the time (updatedAt also moves on a manager's edit; that only tightens the limit).
  async countAnalysesSince(since) {
    return db.CallAnalysis.count({ where: { updatedAt: { [Op.gte]: since } } });
  },
  // Transcript and summary are personal; they go when the recording goes. The score and rules stay.
  async clearAnalysisText(callId) {
    await db.CallAnalysis.update({ transcript: null, summary: "" }, { where: { call_id: callId } });
  },
  async analysesForCallIds(ids) {
    if (!ids.length) return [];
    return db.CallAnalysis.findAll({ where: { call_id: { [Op.in]: ids } }, raw: true });
  },
  // The rules in use; the default set is written the first time it is asked for.
  async listScoringRules() {
    let rows = await db.ScoringRule.findAll({ order: [["Id", "ASC"]], raw: true });
    if (!rows.length) {
      await db.ScoringRule.bulkCreate(DEFAULT_SCORING_RULES);
      rows = await db.ScoringRule.findAll({ order: [["Id", "ASC"]], raw: true });
    }
    return rows;
  },
  // Saves the whole list: rows not in the list are removed, the rest are updated or created.
  async replaceScoringRules(rules) {
    const codes = rules.map((rule) => rule.code);
    await db.ScoringRule.destroy({ where: { code: { [Op.notIn]: codes } } });
    for (const rule of rules) {
      const [row, created] = await db.ScoringRule.findOrCreate({ where: { code: rule.code }, defaults: rule });
      if (!created) await row.update({ label: rule.label, points: rule.points, active: rule.active });
    }
    return this.listScoringRules();
  },
};

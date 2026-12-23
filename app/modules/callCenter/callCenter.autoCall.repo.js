// Database access for Auto Call (auto_call_jobs) and the checks it needs. Mixed into callCenter.repo.
const { Op } = require("sequelize");
const db = require("../../../models");

module.exports = {
  async findAutoJobByOrder(orderId) {
    return db.AutoCallJob.findOne({ where: { order_id: orderId }, raw: true });
  },
  async getAutoJob(id) {
    return db.AutoCallJob.findByPk(id, { raw: true });
  },
  async createAutoJob(data) {
    const row = await db.AutoCallJob.create(data);
    return row.get({ plain: true });
  },
  async updateAutoJob(id, patch) {
    await db.AutoCallJob.update(patch, { where: { Id: id } });
  },
  // Jobs waiting for an attempt whose time has come (oldest first).
  async dueAutoJobs(now, limit) {
    return db.AutoCallJob.findAll({
      where: {
        state: "pending",
        [Op.or]: [{ next_attempt_at: null }, { next_attempt_at: { [Op.lte]: now } }],
      },
      order: [["next_attempt_at", "ASC"], ["Id", "ASC"]],
      limit,
      raw: true,
    });
  },
  async listAutoJobs({ state, from, to, limit = 500 } = {}) {
    const where = {};
    if (state) where.state = state;
    if (from || to) {
      where.queued_at = {};
      if (from) where.queued_at[Op.gte] = new Date(`${from}T00:00:00+06:00`);
      if (to) where.queued_at[Op.lte] = new Date(`${to}T23:59:59+06:00`);
    }
    return db.AutoCallJob.findAll({ where, order: [["Id", "DESC"]], limit, raw: true });
  },
  async ordersByIds(ids) {
    if (!ids.length) return [];
    return db.order.findAll({
      where: { Id: { [Op.in]: ids } },
      attributes: ["Id", "orderId", "status", "orderSource", "customerName", "customerPhone", "totalBill", "note"],
      raw: true,
    });
  },
  // Agent calls to this order since the given time (auto calls have no agent until they are handed over).
  async countAgentCallsSince(orderId, since) {
    return db.Call.count({
      where: { order_id: orderId, agent_user_id: { [Op.ne]: null }, started_at: { [Op.gte]: since } },
    });
  },
  // Auto Call orders confirmed (key 1) since the given time, for the dashboard card.
  async countAutoConfirmedSince(since) {
    return db.AutoCallJob.count({ where: { last_result: "customer_confirmed", updatedAt: { [Op.gte]: since } } });
  },
  async resetNoAnswerJobs(now) {
    const [count] = await db.AutoCallJob.update(
      { state: "pending", attempts: 0, next_attempt_at: now, queued_at: now, last_result: null },
      { where: { state: "no_answer" } },
    );
    return count;
  },
};

// Database reads and writes for call history, callbacks, reports and recordings.
// Merged into the main call center repo (callCenter.repo.js), so the service sees one object.
const { Op } = require("sequelize");
const db = require("../../../models");
// Same forms as callCenter.repo.js: 01…, 880…, +880…
const phoneVariants = (normalized) => [`0${normalized.slice(3)}`, normalized, `+${normalized}`];

const dayRange = (from, to) => {
  const where = {};
  if (from) where[Op.gte] = new Date(`${from}T00:00:00+06:00`);
  if (to) where[Op.lte] = new Date(`${to}T23:59:59+06:00`);
  return Object.keys(where).length ? where : null;
};

const userNames = async (ids) => {
  const unique = [...new Set(ids.map(Number).filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await db.user.findAll({
    attributes: ["Id", "FirstName", "LastName", "Email"],
    where: { Id: { [Op.in]: unique } },
    raw: true,
  });
  return new Map(users.map((u) => [u.Id, [u.FirstName, u.LastName].filter(Boolean).join(" ").trim() || u.Email || `User #${u.Id}`]));
};

const history = {
  userNames,

  // Calls, newest first, with the agent's name. Filters are optional.
  async listCallRows({ orderId, direction, result, agentUserId, from, to, limit = 100, offset = 0 } = {}) {
    const where = {};
    if (orderId) where.order_id = orderId;
    if (direction) where.direction = direction;
    if (result) where.result = result;
    if (agentUserId) where.agent_user_id = agentUserId;
    const started = dayRange(from, to);
    if (started) where.started_at = started;
    const { rows, count } = await db.Call.findAndCountAll({ where, order: [["Id", "DESC"]], limit, offset, raw: true });
    const names = await userNames(rows.map((r) => r.agent_user_id));
    return {
      total: count,
      rows: rows.map((r) => ({ ...r, agentName: names.get(Number(r.agent_user_id)) || null })),
    };
  },

  // Calls in a date range, for the report.
  async callsInRange({ from, to }) {
    const started = dayRange(from, to);
    const where = started ? { started_at: started } : {};
    return db.Call.findAll({ where, raw: true, limit: 50000 });
  },

  // Callbacks for one tab. pending = missed & open; later = call later & open; done = closed.
  async listCallbackRows({ tab = "pending", from, to, limit = 100 } = {}) {
    const where = {};
    if (tab === "done") where.status = "done";
    else {
      where.status = "open";
      where.reason = tab === "later" ? "later" : "missed";
    }
    const created = dayRange(from, to);
    if (created) where.createdAt = created;
    return db.Callback.findAll({ where, order: [["Id", "DESC"]], limit, raw: true });
  },

  async countOpenMissed() {
    return db.Callback.count({ where: { status: "open", reason: "missed" } });
  },

  async findCallback(id) {
    return db.Callback.findByPk(id, { raw: true });
  },

  async updateCallback(id, patch) {
    await db.Callback.update(patch, { where: { Id: id } });
  },

  // A new outcome for this customer closes the older open callbacks.
  async closeOpenCallbacks(normalizedPhone) {
    if (!normalizedPhone) return;
    await db.Callback.update(
      { status: "done" },
      { where: { status: "open", customer_phone: { [Op.in]: phoneVariants(normalizedPhone) } } },
    );
  },

  async countCallsForPhone(normalizedPhone) {
    if (!normalizedPhone) return 0;
    return db.Call.count({ where: { customer_phone: { [Op.in]: phoneVariants(normalizedPhone) } } });
  },

  async dueLaterCallbacks(at) {
    return db.Callback.findAll({
      where: { status: "open", reason: "later", notified_at: null, due_at: { [Op.lte]: at } },
      raw: true,
    });
  },

  async listAutoCallJobs(limit = 100) {
    return db.AutoCallJob.findAll({ order: [["Id", "DESC"]], limit, raw: true });
  },

  // Calls whose recording is older than the cut-off and still has a file name.
  async recordingsOlderThan(cutoff) {
    return db.Call.findAll({
      where: { recording_url: { [Op.ne]: null }, started_at: { [Op.lt]: cutoff } },
      attributes: ["Id", "recording_url"],
      raw: true,
    });
  },

  async clearRecording(callId) {
    await db.Call.update({ recording_url: null }, { where: { Id: callId } });
  },
};

module.exports = history;

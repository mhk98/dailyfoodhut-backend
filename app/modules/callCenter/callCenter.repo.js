// Database access for the call center. The service talks to this object only, so tests can swap it.
const { Op, literal } = require("sequelize");
const db = require("../../../models");
const { normalizeBdPhone } = require("./phone");
const { getSettingsRow, saveSettingsRow } = require("./callCenter.settingsStore");
const { parseMeta } = require("./summary");

// Last 10 digits of a stored phone, so "01XXXXXXXXX", "+8801XXXXXXXXX" and "880…" all match.
const phoneTail = (column) => `RIGHT(REGEXP_REPLACE(${column}, '[^0-9]', ''), 10)`;

// Every stored form of a normalized number: 01…, 880…, +880…
const phoneVariants = (normalized) => {
  const local = `0${normalized.slice(3)}`;
  return [local, normalized, `+${normalized}`];
};

const repo = {
  // ---- settings ----
  getSettings: () => getSettingsRow(),
  saveSettings: (settings) => saveSettingsRow(settings),

  // ---- agents ----
  async listAgents() {
    const users = await db.user.findAll({
      attributes: ["Id", "FirstName", "LastName", "Email", "role", "status"],
      order: [["Id", "ASC"]],
      raw: true,
    });
    const extensions = await db.AgentExtension.findAll({ raw: true });
    const byUser = new Map(extensions.map((row) => [row.user_id, row]));
    return users.map((user) => {
      const row = byUser.get(user.Id);
      return {
        userId: user.Id,
        name: [user.FirstName, user.LastName].filter(Boolean).join(" ").trim() || user.Email || `User #${user.Id}`,
        role: user.role,
        userStatus: user.status,
        extension: row?.extension || "",
        enabled: Boolean(row?.enabled),
      };
    });
  },
  async getAgentByUser(userId) {
    return db.AgentExtension.findOne({ where: { user_id: userId }, raw: true });
  },
  async getAgentByExtension(extension) {
    return db.AgentExtension.findOne({ where: { extension: String(extension) }, raw: true });
  },
  async findEnabledAgents() {
    return db.AgentExtension.findAll({ where: { enabled: true }, raw: true });
  },
  async upsertAgent({ userId, extension, enabled }) {
    const [row] = await db.AgentExtension.findOrCreate({
      where: { user_id: userId },
      defaults: { user_id: userId, extension: extension || "", enabled: Boolean(enabled) },
    });
    if (!row.isNewRecord) await row.update({ extension: extension || "", enabled: Boolean(enabled) });
    return row.get({ plain: true });
  },

  // ---- orders, customers ----
  async findOrder(orderId) {
    return db.order.findByPk(orderId, { raw: true });
  },
  async findLatestOrderByPhone(normalized) {
    if (!normalized) return null;
    return db.order.findOne({
      where: literal(`${phoneTail("`Order`.`customerPhone`")} = '${normalized.slice(-10)}'`),
      order: [["Id", "DESC"]],
      raw: true,
    });
  },
  async findCustomerByPhone(normalized) {
    if (!normalized) return null;
    return db.customer.findOne({ where: { phone: { [Op.in]: phoneVariants(normalized) } }, raw: true });
  },
  async bumpOrderCallSummary(orderId, at) {
    await db.order.update(
      { last_call_at: at, call_count: literal("call_count + 1") },
      { where: { Id: orderId }, silent: true },
    );
  },
  async setOrderLastResult(orderId, result, at) {
    await db.order.update({ last_call_result: result, last_call_at: at }, { where: { Id: orderId }, silent: true });
  },
  async orderStatusKeyExists(key) {
    const rows = await db.orderStatus.findAll({ attributes: ["name"], raw: true });
    return rows.some((row) => String(row.name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") === key);
  },

  // ---- calls ----
  async createCall(data) {
    const row = await db.Call.create(data);
    return row.get({ plain: true });
  },
  async updateCall(id, patch) {
    await db.Call.update(patch, { where: { Id: id } });
  },
  async getCall(id) {
    return db.Call.findByPk(id, { raw: true });
  },
  // All orders whose phone matches (newest first), for the caller popup counts and active list.
  async findOrdersByPhone(normalized, limit = 200) {
    if (!normalized) return [];
    return db.order.findAll({
      where: literal(`${phoneTail("`Order`.`customerPhone`")} = '${normalized.slice(-10)}'`),
      order: [["Id", "DESC"]],
      limit,
      raw: true,
    });
  },
  // Last few notes of the calls on these orders (newest first), for the caller popup.
  async recentCallNotes(orderIds, limit = 3) {
    if (!orderIds.length) return [];
    const calls = await db.Call.findAll({ where: { order_id: { [Op.in]: orderIds } }, attributes: ["Id"], raw: true });
    if (!calls.length) return [];
    const rows = await db.CallNote.findAll({
      where: { call_id: { [Op.in]: calls.map((c) => c.Id) } },
      order: [["Id", "DESC"]],
      limit,
      raw: true,
    });
    return rows.map((row) => ({ text: row.note, createdAt: row.createdAt }));
  },
  // Adds a line to the order's NOTES (order.note -> adminNotes), keeping the rest of the order meta.
  async appendOrderAdminNote(orderId, text, at) {
    const row = await db.order.findByPk(orderId);
    if (!row) return false;
    const meta = parseMeta(row.note);
    if (!meta.__frontendOrder) return false; // not a frontend-shaped order: do not rewrite its note
    const adminNotes = Array.isArray(meta.adminNotes) ? meta.adminNotes : [];
    adminNotes.push({ text, createdAt: at.toISOString() });
    await db.order.update({ note: JSON.stringify({ ...meta, adminNotes }) }, { where: { Id: orderId }, silent: true });
    return true;
  },
  async listCalls({ orderId, limit = 50 }) {
    const where = orderId ? { order_id: orderId } : {};
    return db.Call.findAll({ where, order: [["Id", "DESC"]], limit, raw: true });
  },
  async addNote({ callId, userId, note }) {
    const row = await db.CallNote.create({ call_id: callId, user_id: userId || null, note });
    return row.get({ plain: true });
  },
  async addCallback(data) {
    const row = await db.Callback.create(data);
    return row.get({ plain: true });
  },
};

// Call history, callbacks, reports and recordings (see callCenter.history.repo.js).
Object.assign(repo, require("./callCenter.history.repo"));
Object.assign(repo, require("./callCenter.autoCall.repo"));
Object.assign(repo, require("./callCenter.analysis.repo"));

module.exports = { repo, normalizeBdPhone, phoneVariants };

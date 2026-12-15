const { Op } = require("sequelize");
const db = require("../../../models");

const MAX_LIMIT = 200;

const toDate = (value, endOfDay = false) => {
  if (!value) return null;
  const date = new Date(`${String(value).slice(0, 10)}T${endOfDay ? "23:59:59.999" : "00:00:00"}`);
  return Number.isNaN(date.getTime()) ? null : date;
};

// Lists what employees did in the admin panel. Request bodies are left out on purpose:
// they can contain passwords and other secrets.
const getEmployeeActivity = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || 50));

  const where = {};
  if (query.userId) where.userId = Number(query.userId);
  if (query.module) where.module = String(query.module);
  if (query.action) where.action = String(query.action);

  const from = toDate(query.from);
  const to = toDate(query.to, true);
  if (from || to) {
    where.createdAt = {
      ...(from ? { [Op.gte]: from } : {}),
      ...(to ? { [Op.lte]: to } : {}),
    };
  }

  const search = String(query.search || "").trim();
  if (search) {
    const like = `%${search}%`;
    where[Op.or] = [
      { userEmail: { [Op.like]: like } },
      { route: { [Op.like]: like } },
      { ipAddress: { [Op.like]: like } },
    ];
  }

  const { count, rows } = await db.userLogHistory.findAndCountAll({
    where,
    attributes: {
      exclude: ["requestBody", "requestQuery", "requestParams", "userAgent", "metadata", "deletedAt"],
    },
    order: [["createdAt", "DESC"]],
    limit,
    offset: (page - 1) * limit,
  });

  return { data: rows, meta: { page, limit, total: count } };
};

module.exports = { getEmployeeActivity };

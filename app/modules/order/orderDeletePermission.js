const { ENUM_USER_ROLE } = require("../../enums/user");

// Per-user switches stored in user.permissionOverrides (JSON).
const ORDER_DELETE = "order_delete";
const INCOMPLETE_ORDER_DELETE = "incomplete_order_delete";
const ORDER_DELETE_KEYS = [ORDER_DELETE, INCOMPLETE_ORDER_DELETE];

// These roles can always delete orders; their switches are ignored.
const ALWAYS_DELETE_ROLES = [ENUM_USER_ROLE.SUPER_ADMIN, ENUM_USER_ROLE.ADMIN];

const readSwitch = (user, key) => {
  const value = user?.permissionOverrides?.[key];
  return typeof value === "boolean" ? value : null;
};

// Deleting any order.
const canDeleteAnyOrder = (user) => {
  if (ALWAYS_DELETE_ROLES.includes(user?.role)) return true;
  const explicit = readSwitch(user, ORDER_DELETE);
  return explicit !== null ? explicit : false;
};

// Incomplete orders have their own switch; without it they follow the general one.
const canDeleteOrder = (user, status) => {
  if (ALWAYS_DELETE_ROLES.includes(user?.role)) return true;
  if (String(status || "").toLowerCase() === "incomplete") {
    const explicit = readSwitch(user, INCOMPLETE_ORDER_DELETE);
    if (explicit !== null) return explicit;
  }
  return canDeleteAnyOrder(user);
};

// Keeps only the known switches with boolean values; anything else is dropped.
const sanitizeOrderDeleteOverrides = (value) => {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const clean = {};
  for (const key of ORDER_DELETE_KEYS) {
    if (typeof value[key] === "boolean") clean[key] = value[key];
  }
  return Object.keys(clean).length ? clean : null;
};

module.exports = {
  ALWAYS_DELETE_ROLES,
  ORDER_DELETE,
  INCOMPLETE_ORDER_DELETE,
  canDeleteAnyOrder,
  canDeleteOrder,
  sanitizeOrderDeleteOverrides,
};

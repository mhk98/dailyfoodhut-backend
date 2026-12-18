// Live updates for the admin parcel screens. Called after a parcel change has been saved.
// Best effort: a socket problem must never fail the change itself.

const { emitToRole } = require("../../realtime/socket");

// Roles whose screens show the parcel list. Other staff with rider permissions will refresh on reload.
const ADMIN_ROLES = ["superAdmin", "admin"];

const notifyParcelsChanged = (orderIds, action) => {
  const payload = {
    orderIds: [...new Set((orderIds || []).map(Number))],
    action,
    at: new Date().toISOString(),
  };
  try {
    for (const role of ADMIN_ROLES) emitToRole(role, "parcel:changed", payload);
  } catch (error) {
    console.error("Parcel live update failed:", error.message);
  }
};

module.exports = { notifyParcelsChanged };

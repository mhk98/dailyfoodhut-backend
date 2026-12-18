const db = require("../../../models");

// Who is acting, taken from the authenticated request (never from the request body).
const actorOf = (req) => {
  const user = req?.user || {};
  return {
    id: user.Id ?? null,
    name: [user.FirstName, user.LastName].filter(Boolean).join(" ") || user.Email || null,
    role: user.role ?? null,
    ip: req?.ip || null,
  };
};

// Writes one append-only audit row. Pass the transaction so the row commits or rolls
// back together with the change it describes.
const recordRiderAudit = (actor, entry, { transaction } = {}) =>
  db.riderAuditLog.create(
    {
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      actorRole: actor?.role ?? null,
      entityType: entry.entityType,
      entityId: String(entry.entityId),
      action: entry.action,
      before: entry.before ?? null,
      after: entry.after ?? null,
      note: entry.note ?? null,
      ipAddress: actor?.ip ?? null,
    },
    { transaction },
  );

module.exports = { actorOf, recordRiderAudit };

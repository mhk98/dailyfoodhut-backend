// Moves the rider columns on Orders out of models/index.js (ensureOrderRiderColumns) and adds
// the indexes the rider module filters on. Safe on databases where the columns already exist.

const INDEXES = [
  // Rider filter and per-rider COD lookups.
  { table: "order", name: "orders_rider_parcel_status", fields: ["riderId", "parcelStatus"] },
  // Status lists sorted by time.
  { table: "order", name: "orders_parcel_status_at", fields: ["parcelStatus", "parcelStatusAt"] },
  // Rider phone lookup (not unique: soft-deleted riders keep their rows).
  { table: "rider", name: "riders_phone", fields: ["phone"] },
  // Current rider of a parcel, and a rider's assignment timeline.
  { table: "assignment", name: "rider_assignments_order_current", fields: ["orderId", "unassignedAt"] },
  { table: "assignment", name: "rider_assignments_rider_time", fields: ["riderId", "assignedAt"] },
  // A rider's handover history and the duplicate-deposit check.
  { table: "deposit", name: "rider_deposits_rider_time", fields: ["riderId", "createdAt"] },
  // Audit history of one entity, and everything one user did.
  { table: "audit", name: "rider_audit_entity", fields: ["entityType", "entityId", "createdAt"] },
  { table: "audit", name: "rider_audit_actor", fields: ["actorId", "createdAt"] },
];

const COLUMNS = [
  ["riderId", (DataTypes) => ({ type: DataTypes.INTEGER(10), allowNull: true })],
  ["riderName", (DataTypes) => ({ type: DataTypes.STRING(191), allowNull: true })],
  ["riderAssignedAt", (DataTypes) => ({ type: DataTypes.DATE, allowNull: true })],
  ["parcelStatus", (DataTypes) => ({ type: DataTypes.STRING(32), allowNull: true })],
  ["parcelStatusAt", (DataTypes) => ({ type: DataTypes.DATE, allowNull: true })],
];

module.exports = {
  id: "20261218-rider-columns-and-indexes",
  up: async ({ queryInterface, DataTypes, sequelize }) => {
    const orderTable = sequelize.models.Order.getTableName();
    const tables = {
      order: orderTable,
      rider: sequelize.models.Rider.getTableName(),
      assignment: sequelize.models.RiderAssignment.getTableName(),
      deposit: sequelize.models.RiderDeposit.getTableName(),
      audit: sequelize.models.RiderAuditLog.getTableName(),
    };

    const existing = await queryInterface.describeTable(orderTable);
    const has = (name) =>
      Object.keys(existing).some((col) => col.toLowerCase() === name.toLowerCase());

    for (const [name, definition] of COLUMNS) {
      if (!has(name)) {
        await queryInterface.addColumn(orderTable, name, definition(DataTypes));
      }
    }

    for (const index of INDEXES) {
      const table = tables[index.table];
      const current = await queryInterface.showIndex(table);
      if (!current.some((existingIndex) => existingIndex.name === index.name)) {
        await queryInterface.addIndex(table, index.fields, { name: index.name });
      }
    }
  },
};

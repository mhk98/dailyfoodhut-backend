// Phase 4: rider suspension with a reason.
// - Riders.suspendedAt / suspendedReason: set while a rider is suspended (status stays "inactive").
// The attendance table (RiderAttendances) is new, so boot-time sync creates it; no migration needed.

module.exports = {
  id: "20261221-rider-suspension",
  up: async ({ sequelize, DataTypes }) => {
    const queryInterface = sequelize.getQueryInterface();
    const riderTable = sequelize.models.Rider.getTableName();

    const riderColumns = await queryInterface.describeTable(riderTable);
    if (!riderColumns.suspendedAt) {
      await queryInterface.addColumn(riderTable, "suspendedAt", {
        type: DataTypes.DATE,
        allowNull: true,
      });
    }
    if (!riderColumns.suspendedReason) {
      await queryInterface.addColumn(riderTable, "suspendedReason", {
        type: DataTypes.TEXT,
        allowNull: true,
      });
    }
  },
};

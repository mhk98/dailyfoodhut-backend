// Phase 3: rider self-service accounts.
// - Riders.userId links a rider to a login (Users table). One rider per user.
// - RiderAssignments.acceptedAt records when the rider accepted the current assignment.

const INDEXES = [
  { table: "rider", name: "riders_user_id_unique", fields: ["userId"], unique: true },
];

module.exports = {
  id: "20261220-rider-app-accounts",
  up: async ({ sequelize, DataTypes }) => {
    const queryInterface = sequelize.getQueryInterface();
    const riderTable = sequelize.models.Rider.getTableName();
    const assignmentTable = sequelize.models.RiderAssignment.getTableName();

    const riderColumns = await queryInterface.describeTable(riderTable);
    if (!riderColumns.userId) {
      await queryInterface.addColumn(riderTable, "userId", {
        type: DataTypes.INTEGER(10),
        allowNull: true,
      });
    }

    const assignmentColumns = await queryInterface.describeTable(assignmentTable);
    if (!assignmentColumns.acceptedAt) {
      await queryInterface.addColumn(assignmentTable, "acceptedAt", {
        type: DataTypes.DATE,
        allowNull: true,
      });
    }

    const tables = { rider: riderTable };
    for (const index of INDEXES) {
      const table = tables[index.table];
      const current = await queryInterface.showIndex(table);
      if (current.some((existing) => existing.name === index.name)) continue;
      await queryInterface.addIndex(table, index.fields, {
        name: index.name,
        unique: Boolean(index.unique),
      });
    }
  },
};

// Call center, step 2: call history and reminders.
// - callbacks.notified_at: when the agent was told that a "call later" is due (so it is told once).
// Additive only: the column is added when missing; no row is changed or removed.

module.exports = {
  id: "20261224-call-history",
  up: async ({ sequelize, DataTypes }) => {
    const queryInterface = sequelize.getQueryInterface();
    const table = sequelize.models.Callback.getTableName();
    const columns = await queryInterface.describeTable(table);
    if (!columns.notified_at) {
      await queryInterface.addColumn(table, "notified_at", {
        type: DataTypes.DATE,
        allowNull: true,
      });
    }
  },
};

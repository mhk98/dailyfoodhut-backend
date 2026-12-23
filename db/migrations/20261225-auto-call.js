// Call center, step 3: Auto Call bookkeeping.
// - auto_call_jobs.queued_at: when the order was queued (agent calls after this cancel the auto call).
// - auto_call_jobs.last_call_id: the calls row of the latest attempt.
// Additive only: columns are added when missing; no row is changed or removed.

module.exports = {
  id: "20261225-auto-call",
  up: async ({ sequelize, DataTypes }) => {
    const queryInterface = sequelize.getQueryInterface();
    const table = sequelize.models.AutoCallJob.getTableName();
    const columns = await queryInterface.describeTable(table);
    if (!columns.queued_at) {
      await queryInterface.addColumn(table, "queued_at", { type: DataTypes.DATE, allowNull: true });
    }
    if (!columns.last_call_id) {
      await queryInterface.addColumn(table, "last_call_id", { type: DataTypes.INTEGER(10), allowNull: true });
    }
  },
};

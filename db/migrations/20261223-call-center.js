// Call center, step 1.
// - Orders: last_call_at, call_count, last_call_result (shown on the order list).
// - New tables agent_extensions, calls, call_notes, callbacks, auto_call_jobs, call_analysis,
//   scoring_rules are created by their models (sync is idempotent: it only creates missing tables).
// Additive only: no existing column or row is changed or removed.

module.exports = {
  id: "20261223-call-center",
  up: async ({ sequelize, DataTypes }) => {
    const queryInterface = sequelize.getQueryInterface();
    const orderTable = sequelize.models.Order.getTableName();

    const orderColumns = await queryInterface.describeTable(orderTable);
    if (!orderColumns.last_call_at) {
      await queryInterface.addColumn(orderTable, "last_call_at", {
        type: DataTypes.DATE,
        allowNull: true,
      });
    }
    if (!orderColumns.call_count) {
      await queryInterface.addColumn(orderTable, "call_count", {
        type: DataTypes.INTEGER(10),
        allowNull: false,
        defaultValue: 0,
      });
    }
    if (!orderColumns.last_call_result) {
      await queryInterface.addColumn(orderTable, "last_call_result", {
        type: DataTypes.STRING(40),
        allowNull: true,
      });
    }

    // Creates only the tables that are missing; existing tables are left alone.
    for (const name of [
      "AgentExtension",
      "Call",
      "CallNote",
      "Callback",
      "AutoCallJob",
      "CallAnalysis",
      "ScoringRule",
    ]) {
      await sequelize.models[name].sync();
    }
  },
};

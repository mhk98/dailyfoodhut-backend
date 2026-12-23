// AI provider keys entered from the admin page (Google, OpenAI, Claude).
// New table only: the value is stored encrypted (see app/modules/callCenter/analysis/aiKeys.js).
// Additive and idempotent; no existing row is changed or removed.

module.exports = {
  id: "20261226-ai-provider-keys",
  up: async ({ sequelize, DataTypes }) => {
    const queryInterface = sequelize.getQueryInterface();
    const tables = await queryInterface.showAllTables();
    if (tables.includes("ai_provider_keys")) return;
    await queryInterface.createTable("ai_provider_keys", {
      provider: { type: DataTypes.STRING(32), primaryKey: true, allowNull: false },
      encrypted: { type: DataTypes.TEXT, allowNull: false },
      updated_by: { type: DataTypes.INTEGER(10), allowNull: true },
      updated_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    });
  },
};

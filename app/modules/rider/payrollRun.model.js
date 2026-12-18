// Phase 4b: one payroll run = one period, with a payslip line per rider.
// lines and totals are stored as JSON text, so the figures stay exactly as calculated.
module.exports = (sequelize, DataTypes) => {
  const PayrollRun = sequelize.define(
    "PayrollRun",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      periodFrom: { type: DataTypes.DATE, allowNull: false },
      periodTo: { type: DataTypes.DATE, allowNull: false },
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "draft" },
      lines: { type: DataTypes.TEXT("long"), allowNull: false },
      totals: { type: DataTypes.TEXT, allowNull: false },
      // The config used for this run, so later setting changes do not rewrite history.
      configSnapshot: { type: DataTypes.TEXT("long"), allowNull: true },
      createdById: { type: DataTypes.INTEGER(10), allowNull: true },
      createdByName: { type: DataTypes.STRING(191), allowNull: true },
      approvedById: { type: DataTypes.INTEGER(10), allowNull: true },
      approvedByName: { type: DataTypes.STRING(191), allowNull: true },
      approvedAt: { type: DataTypes.DATE, allowNull: true },
    },
    { tableName: "PayrollRuns", timestamps: true, updatedAt: false },
  );
  return PayrollRun;
};

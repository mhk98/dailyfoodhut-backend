module.exports = (sequelize, DataTypes) => {
  const CodLedger = sequelize.define(
    "CodLedger",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: false },
      // Set for collected rows and for reversals of them.
      orderId: { type: DataTypes.INTEGER(10), allowNull: true },
      // collected | handed_over | adjusted (a reversal keeps the type of the row it reverses)
      type: { type: DataTypes.STRING(16), allowNull: false },
      // Signed: money owed by the rider is positive. Balance = SUM(amount).
      amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      // Set on a reversal row; points at the row it cancels.
      reversesId: { type: DataTypes.INTEGER(10), allowNull: true },
      // Set on handed_over rows: the RiderDeposits row they came from.
      depositId: { type: DataTypes.INTEGER(10), allowNull: true },
      // Set when the row is included in a settlement batch. The only field that changes.
      settlementId: { type: DataTypes.INTEGER(10), allowNull: true },
      reason: { type: DataTypes.TEXT, allowNull: true },
      actorId: { type: DataTypes.INTEGER(10), allowNull: true },
      actorName: { type: DataTypes.STRING(191), allowNull: true },
    },
    {
      tableName: "CodLedger",
      timestamps: true,
      updatedAt: false,
    },
  );

  return CodLedger;
};

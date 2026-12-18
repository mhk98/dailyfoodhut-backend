module.exports = (sequelize, DataTypes) => {
  const CodSettlement = sequelize.define(
    "CodSettlement",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: false },
      // open | verified | closed | cancelled
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "open" },
      // Sum of the ledger rows in the batch, fixed when the batch is opened.
      expectedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      // Cash the accounts person counted at verification.
      receivedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
      rowCount: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      note: { type: DataTypes.TEXT, allowNull: true },
      createdById: { type: DataTypes.INTEGER(10), allowNull: true },
      createdByName: { type: DataTypes.STRING(191), allowNull: true },
      verifiedById: { type: DataTypes.INTEGER(10), allowNull: true },
      verifiedByName: { type: DataTypes.STRING(191), allowNull: true },
      verifiedAt: { type: DataTypes.DATE, allowNull: true },
      closedById: { type: DataTypes.INTEGER(10), allowNull: true },
      closedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "CodSettlements",
      timestamps: true,
    },
  );

  return CodSettlement;
};

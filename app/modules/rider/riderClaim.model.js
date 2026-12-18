// Phase 4b: a claim against a parcel (damaged, lost, COD short). Open until approved or rejected.
module.exports = (sequelize, DataTypes) => {
  const RiderClaim = sequelize.define(
    "RiderClaim",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      orderId: { type: DataTypes.INTEGER(10), allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: true },
      reasonCode: { type: DataTypes.STRING(64), allowNull: false },
      reasonLabel: { type: DataTypes.STRING(191), allowNull: true },
      amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      // open | approved | rejected | paid
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "open" },
      note: { type: DataTypes.TEXT, allowNull: true },
      createdById: { type: DataTypes.INTEGER(10), allowNull: true },
      createdByName: { type: DataTypes.STRING(191), allowNull: true },
      decidedById: { type: DataTypes.INTEGER(10), allowNull: true },
      decidedByName: { type: DataTypes.STRING(191), allowNull: true },
      decidedAt: { type: DataTypes.DATE, allowNull: true },
      paidById: { type: DataTypes.INTEGER(10), allowNull: true },
      paidByName: { type: DataTypes.STRING(191), allowNull: true },
      paidAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "RiderClaims",
      timestamps: true,
      indexes: [{ name: "rider_claims_status", fields: ["status"] }],
    },
  );
  return RiderClaim;
};

module.exports = (sequelize, DataTypes) => {
  const DeliveryAttempt = sequelize.define(
    "DeliveryAttempt",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      orderId: { type: DataTypes.INTEGER(10), allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: false },
      // 1, 2, 3 ... per parcel. Unique with orderId (see migration).
      attemptNo: { type: DataTypes.INTEGER(10), allowNull: false },
      // delivered | failed
      outcome: { type: DataTypes.STRING(16), allowNull: false },
      reasonCode: { type: DataTypes.STRING(64), allowNull: true },
      note: { type: DataTypes.TEXT, allowNull: true },
      // delivered: the cash the rider collected. failed: 0.
      collectedAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      // otp | photo | override (admin override with reason); null for failed attempts.
      proofKind: { type: DataTypes.STRING(16), allowNull: true },
      proofId: { type: DataTypes.INTEGER(10), allowNull: true },
      actorId: { type: DataTypes.INTEGER(10), allowNull: true },
      actorName: { type: DataTypes.STRING(191), allowNull: true },
    },
    {
      tableName: "DeliveryAttempts",
      timestamps: true,
      updatedAt: false,
    },
  );

  return DeliveryAttempt;
};

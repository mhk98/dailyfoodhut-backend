module.exports = (sequelize, DataTypes) => {
  const DeliveryProof = sequelize.define(
    "DeliveryProof",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      orderId: { type: DataTypes.INTEGER(10), allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: true },
      // otp | photo
      kind: { type: DataTypes.STRING(16), allowNull: false },
      // OTP: HMAC hash only, never the code itself.
      otpHash: { type: DataTypes.STRING(128), allowNull: true },
      expiresAt: { type: DataTypes.DATE, allowNull: true },
      wrongTries: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      verifiedAt: { type: DataTypes.DATE, allowNull: true },
      // Photo: file name inside PROOF_DIR (private, not served statically).
      photoFile: { type: DataTypes.STRING(191), allowNull: true },
      // Set once an attempt uses this proof.
      attemptId: { type: DataTypes.INTEGER(10), allowNull: true },
      createdById: { type: DataTypes.INTEGER(10), allowNull: true },
    },
    {
      tableName: "DeliveryProofs",
      timestamps: true,
      updatedAt: false,
    },
  );

  return DeliveryProof;
};

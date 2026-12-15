module.exports = (sequelize, DataTypes) => {
  const RiderDeposit = sequelize.define(
    "RiderDeposit",
    {
      Id: {
        type: DataTypes.INTEGER(10),
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      riderId: { type: DataTypes.INTEGER(10), allowNull: false },
      amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      note: { type: DataTypes.TEXT, allowNull: true },
    },
    {
      tableName: "RiderDeposits",
      timestamps: true,
    },
  );

  return RiderDeposit;
};

module.exports = (sequelize, DataTypes) => {
  const Rider = sequelize.define(
    "Rider",
    {
      Id: {
        type: DataTypes.INTEGER(10),
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      name: { type: DataTypes.STRING(191), allowNull: false },
      phone: { type: DataTypes.STRING(32), allowNull: false },
      area: { type: DataTypes.STRING(191), allowNull: true },
      vehicleType: { type: DataTypes.STRING(64), allowNull: true },
      status: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "active",
      },
      note: { type: DataTypes.TEXT, allowNull: true },
    },
    {
      tableName: "Riders",
      timestamps: true,
      paranoid: true,
    },
  );

  return Rider;
};

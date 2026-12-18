// Phase 5: coordinates for a customer address, looked up by the geocode worker.
// One row per order. Kept in its own table so the Orders table is not changed.
module.exports = (sequelize, DataTypes) => {
  const OrderGeocode = sequelize.define(
    "OrderGeocode",
    {
      orderId: { type: DataTypes.INTEGER(10), primaryKey: true, allowNull: false },
      // ok | not_found | error
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "error" },
      lat: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      lng: { type: DataTypes.DECIMAL(10, 7), allowNull: true },
      query: { type: DataTypes.STRING(500), allowNull: true },
      attempts: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      lastError: { type: DataTypes.STRING(255), allowNull: true },
      geocodedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "OrderGeocodes",
      timestamps: true,
    },
  );
  return OrderGeocode;
};

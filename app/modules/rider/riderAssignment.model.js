module.exports = (sequelize, DataTypes) => {
  const RiderAssignment = sequelize.define(
    "RiderAssignment",
    {
      Id: {
        type: DataTypes.INTEGER(10),
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      orderId: { type: DataTypes.INTEGER(10), allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: false },
      // Snapshot: the rider's name at the time, so history survives a rename.
      riderName: { type: DataTypes.STRING(191), allowNull: true },
      assignedById: { type: DataTypes.INTEGER(10), allowNull: true },
      assignedByName: { type: DataTypes.STRING(191), allowNull: true },
      assignedAt: { type: DataTypes.DATE, allowNull: false },
      // NULL = this is the parcel's current rider.
      unassignedAt: { type: DataTypes.DATE, allowNull: true },
      unassignedById: { type: DataTypes.INTEGER(10), allowNull: true },
      unassignedByName: { type: DataTypes.STRING(191), allowNull: true },
      note: { type: DataTypes.TEXT, allowNull: true },
      // When the rider accepted this assignment in the rider app. NULL = not yet accepted.
      acceptedAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "RiderAssignments",
      timestamps: true,
    },
  );

  return RiderAssignment;
};

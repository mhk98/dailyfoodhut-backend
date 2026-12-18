module.exports = (sequelize, DataTypes) => {
  // One row per shift. checkOutAt NULL = the rider is on shift now.
  const RiderAttendance = sequelize.define(
    "RiderAttendance",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      riderId: { type: DataTypes.INTEGER(10), allowNull: false },
      checkInAt: { type: DataTypes.DATE, allowNull: false },
      checkOutAt: { type: DataTypes.DATE, allowNull: true },
    },
    {
      tableName: "RiderAttendances",
      timestamps: true,
      indexes: [{ name: "rider_attendance_rider_time", fields: ["riderId", "checkInAt"] }],
    },
  );

  return RiderAttendance;
};

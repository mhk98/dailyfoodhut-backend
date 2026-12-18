module.exports = (sequelize, DataTypes) => {
  const RiderAuditLog = sequelize.define(
    "RiderAuditLog",
    {
      Id: {
        type: DataTypes.INTEGER(10),
        primaryKey: true,
        autoIncrement: true,
        allowNull: false,
      },
      actorId: { type: DataTypes.INTEGER(10), allowNull: true },
      actorName: { type: DataTypes.STRING(191), allowNull: true },
      actorRole: { type: DataTypes.STRING(64), allowNull: true },
      // rider | parcel | deposit
      entityType: { type: DataTypes.STRING(32), allowNull: false },
      entityId: { type: DataTypes.STRING(64), allowNull: false },
      // e.g. rider_created, parcel_assigned, parcel_status_changed, deposit_recorded
      action: { type: DataTypes.STRING(64), allowNull: false },
      before: { type: DataTypes.JSON, allowNull: true },
      after: { type: DataTypes.JSON, allowNull: true },
      note: { type: DataTypes.TEXT, allowNull: true },
      ipAddress: { type: DataTypes.STRING(128), allowNull: true },
    },
    {
      tableName: "RiderAuditLogs",
      // Append-only: rows are written once and never updated.
      timestamps: true,
      updatedAt: false,
      paranoid: false,
    },
  );

  return RiderAuditLog;
};

// Phase 3 carry-over: a browser's Web Push subscription for one login. One row per browser.
module.exports = (sequelize, DataTypes) => {
  const PushSubscription = sequelize.define(
    "PushSubscription",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: DataTypes.INTEGER(10), allowNull: false },
      endpointHash: { type: DataTypes.STRING(64), allowNull: false },
      endpoint: { type: DataTypes.STRING(500), allowNull: false },
      p256dh: { type: DataTypes.STRING(255), allowNull: false },
      auth: { type: DataTypes.STRING(255), allowNull: false },
      userAgent: { type: DataTypes.STRING(255), allowNull: true },
    },
    {
      tableName: "PushSubscriptions",
      timestamps: true,
      indexes: [
        { name: "push_subscriptions_hash_unique", unique: true, fields: ["endpointHash"] },
        { name: "push_subscriptions_user", fields: ["userId"] },
      ],
    },
  );
  return PushSubscription;
};

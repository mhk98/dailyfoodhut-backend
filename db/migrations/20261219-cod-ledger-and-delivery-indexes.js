// Indexes for Phase 2 tables. The tables themselves are created by model sync at boot.
// Adds: one attempt number per parcel (unique), and the lookups used by the ledger,
// settlement and report queries.

const INDEXES = [
  { table: "attempt", name: "delivery_attempts_order_no", fields: ["orderId", "attemptNo"], unique: true },
  { table: "attempt", name: "delivery_attempts_rider_time", fields: ["riderId", "createdAt"] },
  { table: "attempt", name: "delivery_attempts_outcome_time", fields: ["outcome", "createdAt"] },
  { table: "proof", name: "delivery_proofs_order_kind", fields: ["orderId", "kind", "createdAt"] },
  { table: "ledger", name: "cod_ledger_rider_time", fields: ["riderId", "createdAt"] },
  { table: "ledger", name: "cod_ledger_order_type", fields: ["orderId", "type"] },
  { table: "ledger", name: "cod_ledger_settlement", fields: ["settlementId"] },
  { table: "settlement", name: "cod_settlements_rider_status", fields: ["riderId", "status"] },
];

module.exports = {
  id: "20261219-cod-ledger-and-delivery-indexes",
  up: async ({ sequelize }) => {
    const queryInterface = sequelize.getQueryInterface();
    const tables = {
      attempt: sequelize.models.DeliveryAttempt.getTableName(),
      proof: sequelize.models.DeliveryProof.getTableName(),
      ledger: sequelize.models.CodLedger.getTableName(),
      settlement: sequelize.models.CodSettlement.getTableName(),
    };

    for (const index of INDEXES) {
      const table = tables[index.table];
      const current = await queryInterface.showIndex(table);
      if (current.some((existing) => existing.name === index.name)) continue;
      await queryInterface.addIndex(table, index.fields, {
        name: index.name,
        unique: Boolean(index.unique),
      });
    }
  },
};

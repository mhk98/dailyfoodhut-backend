// One-time backfill for Phase 2. Run after the server has started once (so tables and
// migrations exist). Creates, for data that predates the ledger:
//   - a legacy delivery attempt + a COD "collected" row for each delivered parcel that has none
//   - a "handed_over" row for each deposit that has none
// Re-running is safe: rows that already have a counterpart are skipped.
//
// Usage: node tools/backfillCodLedger.js            (dry run, prints counts)
//        node tools/backfillCodLedger.js --apply    (writes rows, one transaction)
require("dotenv").config();

const db = require("../models");
const Ledger = require("../app/modules/rider/ledgerService");

const main = async () => {
  const apply = process.argv.includes("--apply");

  const deliveries = await db.sequelize.query(
    `SELECT o.Id, o.riderId, o.totalBill, o.advance,
            COALESCE(o.parcelStatusAt, o.updatedAt, o.createdAt) AS deliveredAt
       FROM \`${db.order.getTableName()}\` o
      WHERE o.riderId IS NOT NULL
        AND o.parcelStatus = 'delivered'
        AND NOT EXISTS (SELECT 1 FROM \`${db.codLedger.getTableName()}\` l
                         WHERE l.orderId = o.Id AND l.type = 'collected')`,
    { type: db.sequelize.QueryTypes.SELECT },
  );

  const deposits = await db.sequelize.query(
    `SELECT d.Id, d.riderId, d.amount, d.note, d.createdAt
       FROM \`${db.riderDeposit.getTableName()}\` d
      WHERE NOT EXISTS (SELECT 1 FROM \`${db.codLedger.getTableName()}\` l
                         WHERE l.depositId = d.Id)`,
    { type: db.sequelize.QueryTypes.SELECT },
  );

  const summary = {
    deliveriesWithoutLedger: deliveries.length,
    depositsWithoutLedger: deposits.length,
    applied: false,
    deliveriesBackfilled: 0,
    depositsBackfilled: 0,
  };

  if (apply) {
    await db.sequelize.transaction(async (transaction) => {
      for (const row of deliveries) {
        const due = Ledger.codDueOf(row);
        const at = new Date(row.deliveredAt);
        const attempt = await db.deliveryAttempt.create(
          {
            orderId: row.Id,
            riderId: row.riderId,
            attemptNo: 1,
            outcome: "delivered",
            note: "legacy delivery (before the attempt log)",
            collectedAmount: due,
            proofKind: "legacy",
          },
          { transaction },
        );
        await db.deliveryAttempt.update({ createdAt: at }, { where: { Id: attempt.Id }, transaction, silent: true });
        if (due > 0) {
          const ledger = await db.codLedger.create(
            { riderId: row.riderId, orderId: row.Id, type: "collected", amount: due, reason: "legacy backfill" },
            { transaction },
          );
          await db.codLedger.update({ createdAt: at }, { where: { Id: ledger.Id }, transaction, silent: true });
        }
        summary.deliveriesBackfilled += 1;
      }

      for (const row of deposits) {
        const ledger = await db.codLedger.create(
          {
            riderId: row.riderId,
            type: "handed_over",
            amount: -Ledger.money(row.amount),
            depositId: row.Id,
            reason: row.note || "legacy backfill",
          },
          { transaction },
        );
        await db.codLedger.update({ createdAt: new Date(row.createdAt) }, { where: { Id: ledger.Id }, transaction, silent: true });
        summary.depositsBackfilled += 1;
      }
    });
    summary.applied = true;
  }

  console.log(JSON.stringify(summary, null, 2));
};

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.sequelize.close();
  });

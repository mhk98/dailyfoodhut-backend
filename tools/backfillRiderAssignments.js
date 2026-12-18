// One-time backfill: creates a RiderAssignments row for every order that already has a
// rider but no history yet. Safe to run more than once: orders that already have a row
// are skipped.
//
// Usage: node tools/backfillRiderAssignments.js            (dry run, prints counts)
//        node tools/backfillRiderAssignments.js --apply    (writes rows)
require("dotenv").config();

const db = require("../models");

const main = async () => {
  const apply = process.argv.includes("--apply");

  const ordersTable = db.order.getTableName();
  const assignmentsTable = db.riderAssignment.getTableName();
  const [orders] = await db.sequelize.query(`
    SELECT o.Id, o.riderId, o.riderName,
           COALESCE(o.riderAssignedAt, o.createdAt) AS assignedAt
    FROM \`${ordersTable}\` o
    WHERE o.riderId IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM \`${assignmentsTable}\` a WHERE a.orderId = o.Id)
  `);

  const summary = { candidates: orders.length, applied: false, inserted: 0 };

  if (apply && orders.length) {
    await db.sequelize.transaction(async (transaction) => {
      for (const order of orders) {
        await db.riderAssignment.create(
          {
            orderId: order.Id,
            riderId: order.riderId,
            riderName: order.riderName,
            assignedAt: order.assignedAt,
            note: "backfilled from Orders.riderId",
          },
          { transaction },
        );
        summary.inserted += 1;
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

// Minimal versioned migration runner. No external dependency.
//
// Each file in this folder (except runner.js) exports:
//   module.exports = { id: "YYYYMMDD-name", up: async ({ queryInterface, DataTypes }) => {} };
//
// Applied ids are recorded in the SchemaMigrations table, so each migration runs once.
// Migrations must still be idempotent (check before adding), because databases may have
// been changed by hand or by the older ensure* helpers before this runner existed.

const fs = require("fs");
const path = require("path");

const TABLE = "SchemaMigrations";

const loadMigrations = () =>
  fs
    .readdirSync(__dirname)
    .filter((file) => file.endsWith(".js") && file !== "runner.js")
    .sort()
    .map((file) => require(path.join(__dirname, file)));

const runMigrations = async ({ sequelize, DataTypes }) => {
  const queryInterface = sequelize.getQueryInterface();

  await queryInterface.createTable(TABLE, {
    id: { type: DataTypes.STRING(128), primaryKey: true, allowNull: false },
    appliedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  });

  const [rows] = await sequelize.query(`SELECT id FROM \`${TABLE}\``);
  const applied = new Set(rows.map((row) => row.id));

  const ids = new Set();
  const pending = loadMigrations().filter((migration) => {
    if (!migration.id || typeof migration.up !== "function") {
      throw new Error("Invalid migration file: every migration needs an id and up()");
    }
    if (ids.has(migration.id)) throw new Error(`Duplicate migration id: ${migration.id}`);
    ids.add(migration.id);
    return !applied.has(migration.id);
  });

  for (const migration of pending) {
    console.log(`Running migration ${migration.id}`);
    await migration.up({ queryInterface, DataTypes, sequelize });
    await sequelize.query(`INSERT INTO \`${TABLE}\` (id, appliedAt) VALUES (?, NOW())`, {
      replacements: [migration.id],
    });
  }

  return { applied: pending.map((migration) => migration.id) };
};

module.exports = { runMigrations };

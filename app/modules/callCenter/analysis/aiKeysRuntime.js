// The one key manager the server uses (database store + AI_KEYS_SECRET from .env).
const db = require("../../../../models");
const { createAiKeys, dbStore } = require("./aiKeys");

const aiKeys = createAiKeys({ store: dbStore(db.sequelize) });

module.exports = { aiKeys };

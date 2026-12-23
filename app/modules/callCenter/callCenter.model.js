// Call center tables. Names follow docs/call-center-plan.md's step-1 list (snake_case, as requested).
// Boot-time sync creates these tables; db/migrations/20261223-call-center.js adds the columns on
// the existing Orders table and is idempotent.
module.exports = (sequelize, DataTypes) => {
  // Which user is a call agent and the SIP extension their softphone registers as.
  const AgentExtension = sequelize.define(
    "AgentExtension",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      user_id: { type: DataTypes.INTEGER(10), allowNull: false, unique: "agent_extensions_user_unique" },
      extension: { type: DataTypes.STRING(20), allowNull: false, unique: "agent_extensions_extension_unique" },
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    },
    { tableName: "agent_extensions", timestamps: true }
  );

  const Call = sequelize.define(
    "Call",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      direction: { type: DataTypes.STRING(16), allowNull: false }, // inbound | outbound
      // ringing | answered | completed | missed | failed | cancelled
      status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: "ringing" },
      order_id: { type: DataTypes.INTEGER(10), allowNull: true },
      customer_id: { type: DataTypes.INTEGER(10), allowNull: true },
      agent_user_id: { type: DataTypes.INTEGER(10), allowNull: true },
      customer_phone: { type: DataTypes.STRING(20), allowNull: false },
      business_number: { type: DataTypes.STRING(20), allowNull: true },
      provider_call_id: { type: DataTypes.STRING(128), allowNull: true },
      started_at: { type: DataTypes.DATE, allowNull: true },
      answered_at: { type: DataTypes.DATE, allowNull: true },
      ended_at: { type: DataTypes.DATE, allowNull: true },
      duration_sec: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      // Outcome code picked by the agent (customer_confirmed, no_answer, ...).
      result: { type: DataTypes.STRING(40), allowNull: true },
      recording_url: { type: DataTypes.STRING(500), allowNull: true },
    },
    { tableName: "calls", timestamps: true }
  );

  const CallNote = sequelize.define(
    "CallNote",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      call_id: { type: DataTypes.INTEGER(10), allowNull: false },
      user_id: { type: DataTypes.INTEGER(10), allowNull: true },
      note: { type: DataTypes.TEXT, allowNull: false },
    },
    { tableName: "call_notes", timestamps: true }
  );

  const Callback = sequelize.define(
    "Callback",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      call_id: { type: DataTypes.INTEGER(10), allowNull: true },
      order_id: { type: DataTypes.INTEGER(10), allowNull: true },
      customer_phone: { type: DataTypes.STRING(20), allowNull: false },
      reason: { type: DataTypes.STRING(40), allowNull: false }, // missed | later
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "open" }, // open | done
      assigned_agent_user_id: { type: DataTypes.INTEGER(10), allowNull: true },
      due_at: { type: DataTypes.DATE, allowNull: true },
      notified_at: { type: DataTypes.DATE, allowNull: true },
    },
    { tableName: "callbacks", timestamps: true }
  );

  const AutoCallJob = sequelize.define(
    "AutoCallJob",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      order_id: { type: DataTypes.INTEGER(10), allowNull: false, unique: "auto_call_jobs_order_unique" },
      attempts: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      next_attempt_at: { type: DataTypes.DATE, allowNull: true },
      // pending | done | failed | handed_to_agent
      state: { type: DataTypes.STRING(24), allowNull: false, defaultValue: "pending" },
      last_result: { type: DataTypes.STRING(40), allowNull: true },
      digit: { type: DataTypes.STRING(4), allowNull: true },
      // When the order was (re)queued; agent calls after this time cancel the auto call.
      queued_at: { type: DataTypes.DATE, allowNull: true },
      last_call_id: { type: DataTypes.INTEGER(10), allowNull: true },
    },
    { tableName: "auto_call_jobs", timestamps: true }
  );

  const CallAnalysis = sequelize.define(
    "CallAnalysis",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      call_id: { type: DataTypes.INTEGER(10), allowNull: false, unique: "call_analysis_call_unique" },
      transcript: { type: DataTypes.TEXT, allowNull: true },
      summary: { type: DataTypes.TEXT, allowNull: true },
      sentiment: { type: DataTypes.STRING(16), allowNull: true },
      score: { type: DataTypes.INTEGER(10), allowNull: true },
      raw: { type: DataTypes.JSON, allowNull: true },
    },
    { tableName: "call_analysis", timestamps: true }
  );

  const ScoringRule = sequelize.define(
    "ScoringRule",
    {
      Id: { type: DataTypes.INTEGER(10), primaryKey: true, autoIncrement: true, allowNull: false },
      code: { type: DataTypes.STRING(64), allowNull: false, unique: "scoring_rules_code_unique" },
      label: { type: DataTypes.STRING(191), allowNull: false },
      points: { type: DataTypes.INTEGER(10), allowNull: false, defaultValue: 0 },
      active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    },
    { tableName: "scoring_rules", timestamps: true }
  );

  return {
    AgentExtension,
    Call,
    CallNote,
    Callback,
    AutoCallJob,
    CallAnalysis,
    ScoringRule,
  };
};

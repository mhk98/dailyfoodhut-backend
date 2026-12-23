// In-memory stand-ins for the call center's Asterisk adapter, database repo and order status update.
// Used by tests/call-center.test.js and tools/callcenter-fake-events.js. No network, no database.
const { normalizeBdPhone } = require("../../app/modules/callCenter/phone");
const { DEFAULT_SCORING_RULES } = require("../../app/modules/callCenter/analysis/scoring");
const { DEFAULT_RESULT_STATUS_MAP, normalizeSettings } = require("../../app/modules/callCenter/callCenter.settings");

// Records every ARI call; hands out predictable channel ids (leg-1, leg-2, ...).
const createFakeAri = () => {
  let counter = 0;
  const hangups = [];
  const ops = [];
  const listeners = {};
  return {
    ops,
    hangups,
    emitted: listeners,
    on(name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
    },
    // Test helper: fire an ARI event as if Asterisk sent it.
    fire(name, event, channel) {
      (listeners[name] || []).forEach((fn) => fn(event, channel));
    },
    async originate(opts) {
      counter += 1;
      const id = `leg-${counter}`;
      ops.push({ type: "originate", id, ...opts });
      return id;
    },
    async answer(channelId) {
      ops.push({ type: "answer", channelId });
    },
    async createBridge() {
      counter += 1;
      const id = `bridge-${counter}`;
      ops.push({ type: "createBridge", id });
      return id;
    },
    async addToBridge(bridgeId, channelId) {
      ops.push({ type: "addToBridge", bridgeId, channelId });
    },
    async hangup(channelId) {
      hangups.push(channelId);
      ops.push({ type: "hangup", channelId });
    },
    async destroyBridge(bridgeId) {
      ops.push({ type: "destroyBridge", bridgeId });
    },
    async recordBridge(bridgeId, name) {
      ops.push({ type: "record", bridgeId, name });
    },
    // Plays a clip; in tests it finishes at once.
    async play(channelId, media) {
      ops.push({ type: "play", channelId, media });
    },
    isConnected: () => true,
    status: () => ({ connected: true, lastError: null, appName: "callcenter" }),
  };
};

// Tables as plain arrays. Phone matching uses the same normalizer as production.
const createFakeRepo = ({ settings, agents = [], users = [], orders = [], customers = [], statusKeys = [] } = {}) => {
  const state = {
    settings: normalizeSettings(settings),
    agents: agents.map((a, i) => ({ id: i + 1, ...a })),
    users,
    orders,
    customers,
    statusKeys: new Set(statusKeys),
    calls: [],
    autoJobs: [],
    notes: [],
    callbacks: [],
    nextId: 1,
  };
  const newId = () => {
    state.nextId += 1;
    return state.nextId;
  };
  const byPhone = (rows, field, normalized) => rows.find((row) => normalizeBdPhone(row[field]) === normalized);

  const repo = {
    state,
    async getSettings() {
      return normalizeSettings(state.settings);
    },
    async saveSettings(next) {
      state.settings = normalizeSettings(next);
      return state.settings;
    },
    async listAgents() {
      return state.users.map((u) => {
        const row = state.agents.find((a) => a.user_id === u.Id);
        return { userId: u.Id, name: u.name, extension: row?.extension || "", enabled: Boolean(row?.enabled) };
      });
    },
    async getAgentByUser(userId) {
      return state.agents.find((a) => a.user_id === userId) || null;
    },
    async findEnabledAgents() {
      return state.agents.filter((a) => a.enabled);
    },
    async upsertAgent({ userId, extension, enabled }) {
      const clash = state.agents.find((a) => a.extension === extension && a.user_id !== userId && extension);
      if (clash) {
        const err = new Error("duplicate extension");
        err.name = "SequelizeUniqueConstraintError";
        throw err;
      }
      let row = state.agents.find((a) => a.user_id === userId);
      if (!row) {
        row = { id: newId(), user_id: userId, extension: "", enabled: false };
        state.agents.push(row);
      }
      row.extension = extension || "";
      row.enabled = Boolean(enabled);
      return { ...row };
    },
    async findOrder(id) {
      const row = state.orders.find((o) => o.Id === Number(id));
      return row ? { ...row } : null;
    },
    async findLatestOrderByPhone(normalized) {
      const row = byPhone(state.orders, "customerPhone", normalized);
      return row ? { ...row } : null;
    },
    async findCustomerByPhone(normalized) {
      const row = byPhone(state.customers, "phone", normalized);
      return row ? { ...row } : null;
    },
    async bumpOrderCallSummary(orderId, at) {
      const row = state.orders.find((o) => o.Id === orderId);
      if (row) {
        row.call_count = (row.call_count || 0) + 1;
        row.last_call_at = at;
      }
    },
    async setOrderLastResult(orderId, result, at) {
      const row = state.orders.find((o) => o.Id === orderId);
      if (row) {
        row.last_call_result = result;
        row.last_call_at = at;
      }
    },
    async orderStatusKeyExists(key) {
      return state.statusKeys.has(key);
    },
    async createCall(data) {
      const row = { Id: newId(), status: "ringing", duration_sec: 0, ...data };
      state.calls.push(row);
      return { ...row };
    },
    async updateCall(id, patch) {
      const row = state.calls.find((c) => c.Id === id);
      if (row) Object.assign(row, patch);
    },
    async getCall(id) {
      const row = state.calls.find((c) => c.Id === Number(id));
      return row ? { ...row } : null;
    },
    async listCalls({ orderId } = {}) {
      return state.calls.filter((c) => !orderId || c.order_id === orderId).map((c) => ({ ...c }));
    },
    async addNote({ callId, userId, note }) {
      const row = { Id: newId(), call_id: callId, user_id: userId, note };
      state.notes.push(row);
      return row;
    },
    async closeOpenCallbacks(normalized) {
      state.callbacks.forEach((c) => {
        if (c.status === "open" && normalizeBdPhone(c.customer_phone) === normalized) c.status = "done";
      });
    },
    async findCallback(id) {
      const row = state.callbacks.find((c) => c.Id === Number(id));
      return row ? { ...row } : null;
    },
    async updateCallback(id, patch) {
      const row = state.callbacks.find((c) => c.Id === Number(id));
      if (row) Object.assign(row, patch);
    },
    async countOpenMissed() {
      return state.callbacks.filter((c) => c.status === "open" && c.reason === "missed").length;
    },
    async countCallsForPhone(normalized) {
      return state.calls.filter((c) => normalizeBdPhone(c.customer_phone) === normalized).length;
    },
    async userNames(ids) {
      return new Map(state.users.filter((u) => ids.includes(u.Id)).map((u) => [u.Id, u.name]));
    },
    async callsInRange() {
      return state.calls.map((c) => ({ ...c }));
    },
    async listCallRows({ orderId } = {}) {
      const rows = state.calls.filter((c) => !orderId || c.order_id === orderId).map((c) => ({ ...c }));
      return { total: rows.length, rows };
    },
    async listCallbackRows({ tab = "pending" } = {}) {
      return state.callbacks
        .filter((c) => (tab === "done" ? c.status === "done" : c.status === "open" && c.reason === (tab === "later" ? "later" : "missed")))
        .map((c) => ({ ...c }));
    },
    async dueLaterCallbacks(at) {
      return state.callbacks.filter((c) => c.status === "open" && c.reason === "later" && !c.notified_at && c.due_at && new Date(c.due_at) <= at);
    },
    async recordingsOlderThan(cutoff) {
      return state.calls.filter((c) => c.recording_url && new Date(c.started_at) < cutoff).map((c) => ({ ...c }));
    },
    async clearRecording(id) {
      const row = state.calls.find((c) => c.Id === id);
      if (row) row.recording_url = null;
    },
    async getAnalysis(callId) {
      const row = (state.analyses || []).find((a) => a.call_id === Number(callId));
      return row ? { ...row } : null;
    },
    async saveAnalysis(callId, data) {
      state.analyses = state.analyses || [];
      const row = state.analyses.find((a) => a.call_id === Number(callId));
      if (row) Object.assign(row, data);
      else state.analyses.push({ call_id: Number(callId), ...data });
    },
    async analysesForCallIds(ids) {
      return (state.analyses || []).filter((a) => ids.includes(a.call_id)).map((a) => ({ ...a }));
    },
    async listScoringRules() {
      if (!state.rules) state.rules = DEFAULT_SCORING_RULES.map((r, i) => ({ Id: i + 1, ...r }));
      return state.rules.map((r) => ({ ...r }));
    },
    async replaceScoringRules(rules) {
      state.rules = rules.map((r, i) => ({ Id: i + 1, ...r }));
      return this.listScoringRules();
    },
    async countAnalysesSince() {
      return (state.analyses || []).length;
    },
    async clearAnalysisText(callId) {
      const row = (state.analyses || []).find((a) => a.call_id === Number(callId));
      if (row) Object.assign(row, { transcript: null, summary: "" });
    },
    async countAutoConfirmedSince() {
      return 0;
    },
    async listAutoCallJobs() {
      return state.autoJobs.map((j) => ({ ...j }));
    },
    async findAutoJobByOrder(orderId) {
      const row = state.autoJobs.find((j) => j.order_id === orderId);
      return row ? { ...row } : null;
    },
    async getAutoJob(id) {
      const row = state.autoJobs.find((j) => j.Id === Number(id));
      return row ? { ...row } : null;
    },
    async createAutoJob(data) {
      const row = { Id: newId(), attempts: 0, state: 'pending', ...data };
      state.autoJobs.push(row);
      return { ...row };
    },
    async updateAutoJob(id, patch) {
      const row = state.autoJobs.find((j) => j.Id === Number(id));
      if (row) Object.assign(row, patch);
    },
    async dueAutoJobs(now, limit) {
      return state.autoJobs
        .filter((j) => j.state === 'pending' && (!j.next_attempt_at || new Date(j.next_attempt_at) <= now))
        .slice(0, limit)
        .map((j) => ({ ...j }));
    },
    async listAutoJobs({ state: wanted } = {}) {
      return state.autoJobs.filter((j) => !wanted || j.state === wanted).map((j) => ({ ...j }));
    },
    async ordersByIds(ids) {
      return state.orders.filter((o) => ids.includes(o.Id)).map((o) => ({ ...o }));
    },
    async countAgentCallsSince(orderId, since) {
      return state.calls.filter((c) => c.order_id === orderId && c.agent_user_id && new Date(c.started_at) >= new Date(since)).length;
    },
    async resetNoAnswerJobs(now) {
      const rows = state.autoJobs.filter((j) => j.state === 'no_answer');
      rows.forEach((j) => Object.assign(j, { state: 'pending', attempts: 0, next_attempt_at: now, queued_at: now, last_result: null }));
      return rows.length;
    },
    async addCallback(data) {
      const row = { Id: newId(), ...data };
      state.callbacks.push(row);
      return row;
    },
    async findOrdersByPhone(normalized) {
      return state.orders
        .filter((o) => normalizeBdPhone(o.customerPhone) === normalized)
        .map((o) => ({ ...o }))
        .sort((a, b) => b.Id - a.Id);
    },
    async recentCallNotes(orderIds, limit = 3) {
      const callIds = state.calls.filter((c) => orderIds.includes(c.order_id)).map((c) => c.Id);
      return state.notes
        .filter((n) => callIds.includes(n.call_id))
        .slice(-limit)
        .reverse()
        .map((n) => ({ text: n.note, createdAt: null }));
    },
    async appendOrderAdminNote(orderId, text, at) {
      const row = state.orders.find((o) => o.Id === orderId);
      if (!row) return false;
      row.adminNotes = [...(row.adminNotes || []), { text, createdAt: at.toISOString() }];
      return true;
    },
  };
  return repo;
};

// Records order status updates instead of touching the real order table.
const createFakeOrderStatus = () => {
  const updates = [];
  return {
    updates,
    async updateOrderStatusInDB(orderId, status, actorUserId) {
      updates.push({ orderId, status, actorUserId });
      return { Id: orderId, status };
    },
  };
};

// Socket.IO stand-in: keeps every emitted event.
const createFakeEmitter = () => {
  const events = [];
  return {
    events,
    emit(userId, eventName, payload) {
      events.push({ userId, eventName, payload });
    },
  };
};

const DEFAULT_TEST_SETTINGS = {
  businessNumber: "09612345678",
  officeHours: { start: "10:00", end: "22:00" },
  resultStatusMap: { ...DEFAULT_RESULT_STATUS_MAP },
};

// A clock that moves forward a second per call, so durations are predictable.
const createClock = (startIso = "2026-12-23T10:00:00.000Z") => {
  let ms = Date.parse(startIso);
  return () => {
    const at = new Date(ms);
    ms += 1000;
    return at;
  };
};

module.exports = {
  createFakeAri,
  createFakeRepo,
  createFakeOrderStatus,
  createFakeEmitter,
  createClock,
  DEFAULT_TEST_SETTINGS,
};

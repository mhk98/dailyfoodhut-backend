// Agent presence: Online / Break / Offline.
// The browser softphone sends a heartbeat while it is registered. A state older than
// PRESENCE_TTL_MS counts as offline, so a closed tab stops receiving calls by itself.
// In memory only: after a restart every agent is offline until their browser reports again.

const STATES = ["online", "break", "offline"];
const PRESENCE_TTL_MS = 90 * 1000;

const createPresence = ({ now = () => Date.now(), ttlMs = PRESENCE_TTL_MS } = {}) => {
  const rows = new Map(); // userId -> { state, seenAt }

  return {
    states: STATES,
    set(userId, state) {
      if (!STATES.includes(state)) throw new Error(`invalid presence state: ${state}`);
      rows.set(Number(userId), { state, seenAt: now() });
      return this.get(userId);
    },
    get(userId) {
      const row = rows.get(Number(userId));
      if (!row || now() - row.seenAt > ttlMs) return "offline";
      return row.state;
    },
    isOnline(userId) {
      return this.get(userId) === "online";
    },
  };
};

module.exports = { createPresence, STATES, PRESENCE_TTL_MS };

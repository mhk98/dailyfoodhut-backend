// Asterisk ARI connection for the call center.
// - Connects to ARI over HTTP + WebSocket with ari-client, and runs the Stasis app (ARI_APP_NAME).
// - If the connection drops or ari-client gives up, it reconnects with exponential backoff.
// - Exposes a small adapter (originate, answer, bridges, hangup) so the call center service never
//   touches ari-client directly. Tests use a fake adapter; see tests/call-center.test.js.

const DEFAULT_RETRY_MIN_MS = 1000;
const DEFAULT_RETRY_MAX_MS = 30000;

const PLAYBACK_MAX_MS = 20000;

const createAriConnection = ({
  url,
  username,
  password,
  appName = "callcenter",
  logger = console,
  connect, // injectable for tests; defaults to ari-client's connect
  retryMinMs = DEFAULT_RETRY_MIN_MS,
  retryMaxMs = DEFAULT_RETRY_MAX_MS,
} = {}) => {
  const connectFn = connect || require("ari-client").connect;
  const listeners = {}; // Stasis event name -> handlers
  const playbackWaiters = new Map(); // playback id -> resolve, for play() below
  let client = null;
  let connected = false;
  let stopped = true;
  let retryTimer = null;
  let attempt = 0;
  let lastError = null;

  const emitListeners = (name, ...args) => {
    (listeners[name] || []).forEach((fn) => {
      try {
        fn(...args);
      } catch (error) {
        logger.error(`[callcenter] ${name} handler failed:`, error.message);
      }
    });
  };

  const scheduleRetry = () => {
    if (stopped || retryTimer) return;
    const delay = Math.min(retryMaxMs, retryMinMs * 2 ** Math.min(attempt, 10));
    attempt += 1;
    logger.warn(`[callcenter] ARI reconnect in ${delay} ms (attempt ${attempt})`);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, delay);
  };

  const dropClient = () => {
    connected = false;
    if (client) {
      try {
        client.removeAllListeners?.();
        client.stop?.();
      } catch {
        // already closed
      }
      client = null;
    }
  };

  const open = async () => {
    if (stopped) return;
    try {
      const next = await connectFn(url, username, password);
      client = next;
      // Stasis events are re-emitted to our listeners, so they survive reconnects.
      ["StasisStart", "StasisEnd", "ChannelDestroyed", "ChannelStateChange", "ChannelDtmfReceived", "PlaybackFinished"].forEach((name) => {
        next.on(name, (event, channel) => emitListeners(name, event, channel, next));
      });
      next.on("PlaybackFinished", (event) => {
        const id = event?.playback?.id;
        const done = playbackWaiters.get(id);
        if (done) {
          playbackWaiters.delete(id);
          done();
        }
      });
      next.on("WebSocketConnected", () => {
        connected = true;
        attempt = 0;
        logger.log("[callcenter] ARI connected");
      });
      // ari-client reconnects the WebSocket itself; when it gives up, start over from here.
      next.on("WebSocketMaxRetries", (err) => {
        lastError = err;
        connected = false;
        dropClient();
        scheduleRetry();
      });
      next.start(appName);
      connected = true;
      attempt = 0;
      lastError = null;
    } catch (error) {
      lastError = error;
      connected = false;
      logger.error("[callcenter] ARI connect failed:", error.message);
      dropClient();
      scheduleRetry();
    }
  };

  const requireClient = () => {
    if (!client || !connected) throw new Error("ARI is not connected");
    return client;
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      open();
    },
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      dropClient();
    },
    isConnected: () => connected,
    status: () => ({ connected, lastError: lastError ? lastError.message : null, appName }),

    // Stasis event subscriptions: on("StasisStart", (event, channel, client) => {})
    on(name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
    },

    // ---- adapter used by the call center service ----
    async originate({ endpoint, appArgs = [], callerId, timeoutSec = 30 }) {
      const ari = requireClient();
      const channel = await ari.channels.originate({
        endpoint,
        app: appName,
        appArgs: appArgs.join(","),
        callerId,
        timeout: timeoutSec,
      });
      return channel.id;
    },
    async answer(channelId) {
      const ari = requireClient();
      await ari.channels.answer({ channelId });
    },
    async createBridge() {
      const ari = requireClient();
      const bridge = await ari.bridges.create({ type: "mixing" });
      return bridge.id;
    },
    async addToBridge(bridgeId, channelId) {
      const ari = requireClient();
      await ari.bridges.addChannel({ bridgeId, channel: channelId });
    },
    // Records the whole bridge (both legs mixed) to <name>.wav in Asterisk's recording folder.
    async recordBridge(bridgeId, name) {
      const ari = requireClient();
      const bridge = ari.Bridge({ id: bridgeId });
      await bridge.record({ name, format: "wav", ifExists: "overwrite" });
    },
    // Plays one sound (e.g. "sound:/abs/path/autocall/n-1") and resolves when it has finished.
    // Resolves anyway after PLAYBACK_MAX_MS, so a stuck playback never blocks a call forever.
    async play(channelId, media) {
      const ari = requireClient();
      const playback = await ari.channels.play({ channelId, media });
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          playbackWaiters.delete(playback.id);
          resolve();
        }, PLAYBACK_MAX_MS);
        if (timer.unref) timer.unref();
        playbackWaiters.set(playback.id, () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    async hangup(channelId) {
      const ari = requireClient();
      try {
        await ari.channels.hangup({ channelId });
      } catch (error) {
        // Already gone is fine: the call is over either way.
        if (!/404|not found/i.test(error.message || "")) throw error;
      }
    },
    async destroyBridge(bridgeId) {
      const ari = requireClient();
      try {
        await ari.bridges.destroy({ bridgeId });
      } catch (error) {
        if (!/404|not found/i.test(error.message || "")) throw error;
      }
    },
  };
};

module.exports = { createAriConnection };

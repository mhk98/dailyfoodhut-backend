// Background jobs for the call center. They run even when Asterisk is down:
//  - callback reminders: a "call later" whose time has come notifies the agent once;
//  - recording retention: recordings older than the retention days are deleted (default 90).
const DEFAULT_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const createMaintenance = ({
  repo,
  notify, // async (userIds, { title, message, url, data }) => void
  removeFile, // (fileName) => boolean
  getRetentionDays = async () => DEFAULT_RETENTION_DAYS,
  now = () => new Date(),
  logger = console,
} = {}) => {
  let lastRetentionRun = 0;

  const runCallbackReminders = async () => {
    const due = await repo.dueLaterCallbacks(now());
    for (const callback of due) {
      let recipients = callback.assigned_agent_user_id ? [callback.assigned_agent_user_id] : [];
      if (!recipients.length && callback.order_id) {
        const order = await repo.findOrder(callback.order_id);
        if (order?.assignedEmployeeId) recipients = [Number(order.assignedEmployeeId)];
      }
      if (!recipients.length) {
        recipients = (await repo.findEnabledAgents()).map((agent) => agent.user_id);
      }
      await notify(recipients, {
        title: "কলব্যাকের সময় হয়েছে",
        message: `${callback.customer_phone} — পরে কল করতে বলা হয়েছিল`,
        type: "call_callback",
        url: "/calls?tab=callbacks",
        data: { callbackId: callback.Id, orderId: callback.order_id || null },
      });
      await repo.updateCallback(callback.Id, { notified_at: now() });
    }
    return due.length;
  };

  const runRetention = async () => {
    const days = Number(await getRetentionDays()) || DEFAULT_RETENTION_DAYS;
    const cutoff = new Date(now().getTime() - days * DAY_MS);
    const old = await repo.recordingsOlderThan(cutoff);
    let removed = 0;
    for (const call of old) {
      if (removeFile(call.recording_url)) {
        await repo.clearRecording(call.Id);
        if (repo.clearAnalysisText) await repo.clearAnalysisText(call.Id);
        removed += 1;
      }
    }
    return removed;
  };

  // One pass: reminders every time; retention at most once a day.
  const tick = async () => {
    try {
      await runCallbackReminders();
      if (now().getTime() - lastRetentionRun >= DAY_MS) {
        lastRetentionRun = now().getTime();
        const removed = await runRetention();
        if (removed) logger.log(`[callcenter] removed ${removed} old recording(s)`);
      }
    } catch (error) {
      logger.error("[callcenter] maintenance failed:", error.message);
    }
  };

  return { tick, runCallbackReminders, runRetention };
};

module.exports = { createMaintenance, DEFAULT_RETENTION_DAYS, DAY_MS };

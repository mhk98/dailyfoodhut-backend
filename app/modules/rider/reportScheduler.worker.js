// Phase 4b: runs the rider summary email check on a timer. Same shape as the other workers in
// server.js. It does nothing unless enabled (env RIDER_REPORT_SCHEDULER=true), and the send itself
// still needs the admin to turn reports on with recipients set (see workforceRules.isReportDue).
// Dependencies are injectable so the timer can be tested without a live DB or SMTP.
const createRiderReportWorker = ({
  ready,
  service,
  enabled = false,
  logger = console,
  intervalMs = 60 * 60 * 1000,
}) => {
  let timer;
  let active;
  let stopped = false;

  const check = async () => {
    // Wait for model sync: the settings row and the rider tables must exist first.
    await ready;
    const result = await service.runDueReports();
    if (result.sent) logger.log(`Rider summary email sent to ${result.delivered} recipient(s)`);
    else if (result.hint) logger.error(`Rider summary email: ${result.hint}`);
    return result;
  };

  const run = () => {
    if (stopped) return Promise.resolve();
    if (active) return active;
    active = check()
      .catch((error) => {
        logger.error(`Rider summary email check failed: ${error.message}`);
      })
      .finally(() => {
        active = null;
      });
    return active;
  };

  return {
    run,
    start() {
      if (!enabled) return;
      if (timer || stopped) return;
      void run();
      timer = setInterval(run, intervalMs);
      timer.unref?.();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await active;
    },
  };
};

const isEnabled = (env = process.env) => String(env.RIDER_REPORT_SCHEDULER || "").trim().toLowerCase() === "true";

module.exports = { createRiderReportWorker, isEnabled };

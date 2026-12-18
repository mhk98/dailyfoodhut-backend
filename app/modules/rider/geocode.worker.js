// Phase 5: runs the address lookup on a timer. Same shape as reportScheduler.worker.js.
// On by default; set GEOCODE_ENABLED=false to turn it off (for example while testing).
// Each run looks up a small batch, so the Nominatim rate limit is respected.
const createGeocodeWorker = ({
  ready,
  service,
  enabled = true,
  logger = console,
  intervalMs = 5 * 60 * 1000,
  batchSize = 25,
}) => {
  let timer;
  let active;
  let stopped = false;

  const check = async () => {
    // Wait for model sync: the OrderGeocodes table must exist first.
    await ready;
    const result = await service.geocodePending({ limit: batchSize });
    if (result.checked) {
      logger.log(
        `Geocode: checked ${result.checked}, found ${result.ok}, not found ${result.notFound}, failed ${result.failed}`,
      );
    }
    return result;
  };

  const run = () => {
    if (stopped) return Promise.resolve();
    if (active) return active;
    active = check()
      .catch((error) => {
        logger.error(`Geocode check failed: ${error.message}`);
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

const isEnabled = (env = process.env) => String(env.GEOCODE_ENABLED || "").trim().toLowerCase() !== "false";

module.exports = { createGeocodeWorker, isEnabled };

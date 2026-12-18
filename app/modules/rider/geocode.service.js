// Phase 5: looks up customer addresses with OpenStreetMap Nominatim and stores the coordinates.
// Only assigned, open orders are looked up (those are the ones a rider will drive to).
// Rules are in geocodeRules.js. Dependencies (fetch, sleep, models) can be injected for tests.
const { Op } = require("sequelize");
const db = require("../../../models");
const Rules = require("./geocodeRules");

const CLOSED_DB_VALUES = ["delivered", "returned", "failed"];
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One lookup. Returns { lat, lng } or null (no usable match). Throws on HTTP or network errors.
const lookupAddress = async (query, { fetchImpl = globalThis.fetch, env = process.env } = {}) => {
  const url = new URL(env.NOMINATIM_URL || Rules.DEFAULT_BASE_URL);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "bd");
  url.searchParams.set("q", query);

  const response = await fetchImpl(url, {
    headers: {
      "User-Agent": env.NOMINATIM_USER_AGENT || Rules.DEFAULT_USER_AGENT,
      "Accept-Language": "en",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Nominatim responded ${response.status}`);
  return Rules.parseNominatim(await response.json());
};

// Looks up the open, assigned orders that have no coordinates yet (or failed before, under the
// retry limit). Requests are spaced to respect the Nominatim rate limit.
const geocodePending = async ({
  limit = 25,
  fetchImpl,
  sleep = sleepMs,
  delayMs = Rules.MIN_REQUEST_GAP_MS,
  env = process.env,
  now = new Date(),
} = {}) => {
  const orders = await db.order.findAll({
    where: {
      riderId: { [Op.ne]: null },
      [Op.or]: [{ parcelStatus: null }, { parcelStatus: { [Op.notIn]: CLOSED_DB_VALUES } }],
    },
    attributes: ["Id", "note", "customerArea", "customerDistrict"],
    raw: true,
  });
  if (!orders.length) return { checked: 0, ok: 0, notFound: 0, failed: 0 };

  const existingRows = await db.orderGeocode.findAll({
    where: { orderId: orders.map((order) => order.Id) },
    raw: true,
  });
  const existing = new Map(existingRows.map((row) => [Number(row.orderId), row]));

  const todo = orders
    .filter((order) => Rules.needsGeocode(existing.get(Number(order.Id))))
    .filter((order) => Rules.buildQuery(order))
    .slice(0, limit);

  const result = { checked: 0, ok: 0, notFound: 0, failed: 0 };
  for (let index = 0; index < todo.length; index += 1) {
    const order = todo[index];
    if (index > 0) await sleep(delayMs);

    const query = Rules.buildQuery(order);
    const previous = existing.get(Number(order.Id));
    const attempts = (previous?.attempts || 0) + 1;
    result.checked += 1;

    try {
      const point = await lookupAddress(query, { fetchImpl, env });
      if (point) {
        await db.orderGeocode.upsert({
          orderId: order.Id,
          status: "ok",
          lat: point.lat,
          lng: point.lng,
          query,
          attempts,
          lastError: null,
          geocodedAt: now,
        });
        result.ok += 1;
      } else {
        await db.orderGeocode.upsert({
          orderId: order.Id,
          status: "not_found",
          lat: null,
          lng: null,
          query,
          attempts,
          lastError: null,
          geocodedAt: now,
        });
        result.notFound += 1;
      }
    } catch (error) {
      await db.orderGeocode.upsert({
        orderId: order.Id,
        status: "error",
        query,
        attempts,
        lastError: String(error.message || error).slice(0, 255),
        geocodedAt: now,
      });
      result.failed += 1;
    }
  }
  return result;
};

// Coordinates for the given order ids, as a Map of orderId -> { lat, lng }. Orders without a
// successful lookup are left out.
const coordinatesFor = async (orderIds = []) => {
  if (!orderIds.length) return new Map();
  const rows = await db.orderGeocode.findAll({
    where: { orderId: orderIds, status: "ok" },
    attributes: ["orderId", "status", "lat", "lng"],
    raw: true,
  });
  return new Map(
    rows
      .filter((row) => row.status === "ok")
      .map((row) => [Number(row.orderId), { lat: Number.parseFloat(row.lat), lng: Number.parseFloat(row.lng) }]),
  );
};

module.exports = { lookupAddress, geocodePending, coordinatesFor };

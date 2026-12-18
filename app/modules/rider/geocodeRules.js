// Phase 5: geocoding of customer addresses (OpenStreetMap Nominatim) and distance helpers for
// route ordering. Pure functions only: no database, no network. See geocode.service.js for I/O.

// Nominatim usage policy: at most 1 request per second, and an identifying User-Agent.
const MIN_REQUEST_GAP_MS = 1100;
const MAX_ATTEMPTS = 3;
const DEFAULT_BASE_URL = "https://nominatim.openstreetmap.org/search";
const DEFAULT_USER_AGENT = "DailyFoodHut-Backend/1.0 (rider route geocoding)";

// Rough bounding box of Bangladesh. A result outside it is treated as a bad match.
const BD_BOUNDS = { minLat: 20.5, maxLat: 26.7, minLng: 88.0, maxLng: 92.7 };

// The address line is stored in the order note as "Address: ...". Same rule as order.service.
const addressLineFrom = (note) => {
  const line = String(note || "")
    .split(/\r?\n/)
    .find((item) => /^address\s*:/i.test(item.trim()));
  return line ? line.replace(/^address\s*:/i, "").trim() : "";
};

// Query text: street address first, then area and district, always ending with Bangladesh.
// Duplicate parts are removed so "Dhanmondi, Dhanmondi" does not appear twice.
const buildQuery = (order = {}) => {
  const parts = [addressLineFrom(order.note), order.customerArea, order.customerDistrict, "Bangladesh"]
    .map((part) => String(part || "").trim())
    .filter(Boolean);
  const seen = new Set();
  const unique = parts.filter((part) => {
    const key = part.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.join(", ");
};

const isInBangladesh = (lat, lng) =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= BD_BOUNDS.minLat &&
  lat <= BD_BOUNDS.maxLat &&
  lng >= BD_BOUNDS.minLng &&
  lng <= BD_BOUNDS.maxLng;

// Nominatim returns strings. Returns { lat, lng } for the first usable result, otherwise null.
const parseNominatim = (results) => {
  if (!Array.isArray(results) || !results.length) return null;
  const first = results[0] || {};
  const lat = Number.parseFloat(first.lat);
  const lng = Number.parseFloat(first.lon);
  if (!isInBangladesh(lat, lng)) return null;
  return { lat, lng };
};

// Distance in km between two points (haversine). Good enough for ordering stops in a city.
const distanceKm = (a, b) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

// Greedy nearest-neighbour order. Starts from items[0]; each next item is the closest unvisited one.
// `pointOf` returns { lat, lng } for an item. Items must all have a point.
const nearestNeighbourOrder = (items, pointOf) => {
  const remaining = [...items];
  const ordered = [];
  let current = null;
  while (remaining.length) {
    let pick = 0;
    if (current) {
      let best = Infinity;
      remaining.forEach((item, index) => {
        const d = distanceKm(current, pointOf(item));
        if (d < best) {
          best = d;
          pick = index;
        }
      });
    }
    const [next] = remaining.splice(pick, 1);
    ordered.push(next);
    current = pointOf(next);
  }
  return ordered;
};

// Average position of the points that exist. Null if none of them has coordinates.
const centroidOf = (points) => {
  const valid = points.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (!valid.length) return null;
  return {
    lat: valid.reduce((sum, p) => sum + p.lat, 0) / valid.length,
    lng: valid.reduce((sum, p) => sum + p.lng, 0) / valid.length,
  };
};

// Should this order be looked up now? Skip ones already found or not found, and ones that
// failed too many times.
const needsGeocode = (existing) => {
  if (!existing) return true;
  if (existing.status === "ok" || existing.status === "not_found") return false;
  return (existing.attempts || 0) < MAX_ATTEMPTS;
};

module.exports = {
  MIN_REQUEST_GAP_MS,
  MAX_ATTEMPTS,
  DEFAULT_BASE_URL,
  DEFAULT_USER_AGENT,
  BD_BOUNDS,
  addressLineFrom,
  buildQuery,
  isInBangladesh,
  parseNominatim,
  distanceKm,
  nearestNeighbourOrder,
  centroidOf,
  needsGeocode,
};

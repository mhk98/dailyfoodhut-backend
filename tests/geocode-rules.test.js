// Phase 5 pure rules: address query, Nominatim result parsing, distance and route order.
// No database and no network here. This file must not require models.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../app/modules/rider/geocodeRules');
const W = require('../app/modules/rider/workforceRules');

test('buildQuery: address line from note, then area and district, ends with Bangladesh', () => {
  const q = G.buildQuery({ note: 'Name: x\nAddress: House 12, Road 5', customerArea: 'Dhanmondi', customerDistrict: 'Dhaka' });
  assert.equal(q, 'House 12, Road 5, Dhanmondi, Dhaka, Bangladesh');
});

test('buildQuery: duplicate parts are removed (case-insensitive)', () => {
  const q = G.buildQuery({ note: 'Address: Dhanmondi', customerArea: 'dhanmondi', customerDistrict: '' });
  assert.equal(q, 'Dhanmondi, Bangladesh');
});

test('buildQuery: empty order gives Bangladesh only; no address gives empty string', () => {
  assert.equal(G.buildQuery({}), 'Bangladesh');
  assert.equal(G.buildQuery({ note: 'no address line here' }), 'Bangladesh');
});

test('parseNominatim: first result inside Bangladesh is used; strings become numbers', () => {
  assert.deepEqual(G.parseNominatim([{ lat: '23.7461', lon: '90.3742' }]), { lat: 23.7461, lng: 90.3742 });
});

test('parseNominatim: empty result, or a point outside Bangladesh, gives null', () => {
  assert.equal(G.parseNominatim([]), null);
  assert.equal(G.parseNominatim(undefined), null);
  assert.equal(G.parseNominatim([{ lat: '51.5', lon: '-0.12' }]), null); // London
  assert.equal(G.parseNominatim([{ lat: 'abc', lon: '90' }]), null);
});

test('distanceKm: roughly right for known Dhaka points, zero for the same point', () => {
  const a = { lat: 23.7461, lng: 90.3742 }; // Farmgate
  const b = { lat: 23.7508, lng: 90.3762 }; // about 0.5 km away
  const d = G.distanceKm(a, b);
  assert.ok(d > 0.4 && d < 0.7, `got ${d}`);
  assert.equal(G.distanceKm(a, a), 0);
});

test('nearestNeighbourOrder: visits the closest next point each time', () => {
  const points = [
    { name: 'far', lat: 23.9, lng: 90.5 },
    { name: 'near', lat: 23.751, lng: 90.376 },
    { name: 'start', lat: 23.75, lng: 90.375 },
  ];
  const order = G.nearestNeighbourOrder(points, (p) => p).map((p) => p.name);
  assert.deepEqual(order, ['far', 'near', 'start']); // starts with items[0], then nearest
});

test('centroidOf: average of valid points; null when none', () => {
  assert.deepEqual(G.centroidOf([{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, null]), { lat: 2, lng: 3 });
  assert.equal(G.centroidOf([null, null]), null);
  assert.equal(G.centroidOf([]), null);
});

test('needsGeocode: new, or failed under the retry limit; not when ok or not_found', () => {
  assert.equal(G.needsGeocode(undefined), true);
  assert.equal(G.needsGeocode({ status: 'error', attempts: 1 }), true);
  assert.equal(G.needsGeocode({ status: 'error', attempts: G.MAX_ATTEMPTS }), false);
  assert.equal(G.needsGeocode({ status: 'ok', attempts: 1 }), false);
  assert.equal(G.needsGeocode({ status: 'not_found', attempts: 1 }), false);
});

// Route planning with coordinates (workforceRules.planRoute)
const parcel = (Id, area, status, lat = null, lng = null) => ({
  Id,
  orderId: `DFH-${Id}`,
  customerArea: area,
  parcelStatus: status,
  lat,
  lng,
});

test('planRoute: without coordinates the order is the same as before (area, then size)', () => {
  const route = W.planRoute([
    parcel(1, 'Gulshan', 'picked_up'),
    parcel(2, 'Dhanmondi', 'picked_up'),
    parcel(3, 'Dhanmondi', 'picked_up'),
  ]);
  assert.deepEqual(route.stops.map((s) => s.area), ['Dhanmondi', 'Gulshan']);
});

test('planRoute: delivery stops with coordinates are ordered by distance; no-coordinate stops go last', () => {
  const route = W.planRoute([
    parcel(1, 'Mirpur', 'picked_up', 23.8, 90.35), // far north-west
    parcel(2, 'Farmgate', 'picked_up', 23.751, 90.376), // central
    parcel(3, 'Unknown', 'picked_up'), // no coordinates
    parcel(4, 'Motijheel', 'picked_up', 23.733, 90.417), // central-east
  ]);
  const areas = route.stops.map((s) => s.area);
  assert.equal(areas[areas.length - 1], 'Unknown');
  // Starting stop is items[0] of the area order (all size 1, so alphabetical: Farmgate, Mirpur, Motijheel)
  assert.equal(areas[0], 'Farmgate');
  assert.equal(areas[1], 'Motijheel'); // closer to Farmgate than Mirpur is
  assert.equal(areas[2], 'Mirpur');
});

test('planRoute: pickups are not reordered by distance', () => {
  const route = W.planRoute([
    parcel(1, 'Zed', null, 23.9, 90.5),
    parcel(2, 'Alpha', null, 23.7, 90.3),
  ]);
  assert.deepEqual(route.stops.map((s) => s.area), ['Alpha', 'Zed']);
});

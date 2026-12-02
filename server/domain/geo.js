'use strict';

const EARTH_RADIUS_KM = 6371;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Nearest active store to a point, and whether the point is inside that store's radius.
// Only the nearest store serves a location: its stock decides what is shown.
function nearestStore(stores, point) {
  let best = null;
  for (const store of stores) {
    if (!store.active) continue;
    const distanceKm = haversineKm(point, store);
    if (!best || distanceKm < best.distanceKm) best = { store, distanceKm };
  }
  if (!best) return { store: null, distanceKm: null, serviceable: false };
  const serviceable = best.distanceKm <= best.store.radius_km;
  return { store: best.store, distanceKm: Math.round(best.distanceKm * 100) / 100, serviceable };
}

module.exports = { haversineKm, nearestStore };

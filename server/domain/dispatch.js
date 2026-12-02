'use strict';

const { DEFAULTS } = require('./policy');

// Rider dispatch. A packed order is offered to one free, online rider at a time. An offer
// lasts RIDER_OFFER_SEC; when it runs out the next free rider is asked. Riders already asked
// are skipped until every free rider has had a turn, then the round starts again.
// A rider on an active delivery, or already holding another offer, is not offered more.

const ACTIVE_RIDER_STATUSES = ['rider_assigned', 'picked_up', 'on_the_way'];
const DEFAULT_OFFER_MS = DEFAULTS.RIDER_OFFER_SEC * 1000;

function parseTried(text) {
  return new Set(String(text || '').split(',').filter(Boolean).map(Number));
}

function offerOpen(order, now) {
  return order.offer_rider_id !== null && order.offer_rider_id !== undefined && order.offer_expires_at > now;
}

// True when a rider must leave this order alone right now because it is offered to someone else.
function offeredToOther(order, riderId, now) {
  return offerOpen(order, now) && order.offer_rider_id !== riderId;
}

function markTried(db, orderId, riderId) {
  const row = db.prepare('SELECT offer_tried FROM orders WHERE id = ?').get(orderId);
  if (!row) return;
  const tried = parseTried(row.offer_tried);
  tried.add(riderId);
  db.prepare('UPDATE orders SET offer_tried = ? WHERE id = ?').run([...tried].join(','), orderId);
}

function clearOffer(db, orderId) {
  db.prepare('UPDATE orders SET offer_rider_id = NULL, offer_expires_at = NULL WHERE id = ?').run(orderId);
}

// Offers a packed order to the next free rider. Returns that rider's id, or null when nobody is free.
function offerNextRider(db, orderId, now = Date.now(), offerMs = DEFAULT_OFFER_MS) {
  const order = db.prepare('SELECT id, status, rider_id, offer_rider_id, offer_expires_at, offer_tried FROM orders WHERE id = ?')
    .get(orderId);
  if (!order || order.status !== 'packed' || order.rider_id) return null;
  if (offerOpen(order, now)) return order.offer_rider_id;

  const tried = parseTried(order.offer_tried);
  const placeholders = ACTIVE_RIDER_STATUSES.map(() => '?').join(',');
  const busy = new Set(db.prepare(`SELECT DISTINCT rider_id FROM orders WHERE rider_id IS NOT NULL
    AND status IN (${placeholders})`).all(...ACTIVE_RIDER_STATUSES).map((r) => r.rider_id));
  const holding = new Set(db.prepare(`SELECT offer_rider_id FROM orders WHERE status = 'packed'
    AND offer_rider_id IS NOT NULL AND offer_expires_at > ? AND id != ?`).all(now, orderId)
    .map((r) => r.offer_rider_id));
  const online = db.prepare('SELECT id FROM riders WHERE online = 1 ORDER BY id').all().map((r) => r.id);
  const free = online.filter((id) => !tried.has(id) && !busy.has(id) && !holding.has(id));

  if (free.length === 0) {
    if (tried.size > 0) db.prepare("UPDATE orders SET offer_tried = '' WHERE id = ?").run(orderId);
    clearOffer(db, orderId);
    return null;
  }
  const next = free[0];
  tried.add(next);
  db.prepare('UPDATE orders SET offer_rider_id = ?, offer_expires_at = ?, offer_tried = ? WHERE id = ?')
    .run(next, now + offerMs, [...tried].join(','), orderId);
  return next;
}

module.exports = {
  ACTIVE_RIDER_STATUSES,
  offerNextRider,
  offeredToOther,
  markTried,
  clearOffer,
};

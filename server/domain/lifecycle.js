'use strict';

const orders = require('./orders');
const dispatch = require('./dispatch');
const ledger = require('./payments/ledger');
const { policyFromEnv } = require('./policy');

// Timers for orders that stall. Run every 30 seconds by server/index.js, and directly by tests.
// Each order is handled on its own, so one failing order does not stop the rest.
// Every change goes through the same state machine as a person's action, with actor 'system'.
function sweep(db, { gateway = null, now = Date.now(), policy = policyFromEnv() } = {}) {
  const report = { cancelled: [], reassigned: [], offered: [], refundsConfirmed: 0 };
  const minutes = (m) => m * 60000;
  const cancel = (orderId, reason, note) => {
    try {
      orders.transitionOrder(db, orderId, 'cancelled', { actor: 'system', cancelReason: reason, note }, now);
      report.cancelled.push(orderId);
    } catch {
      // The order moved on while we looked: leave it.
    }
  };

  // 1. Online orders that were never paid.
  const unpaid = db.prepare(`SELECT id FROM orders WHERE status = 'placed' AND payment_method = 'online'
    AND payment_status = 'pending' AND created_at < ?`).all(now - minutes(policy.PAYMENT_TIMEOUT_MIN));
  for (const row of unpaid) cancel(row.id, 'payment_failed', 'Payment not completed in time');

  // 2. Placed orders the store never accepted.
  const unaccepted = db.prepare(`SELECT id FROM orders WHERE status = 'placed' AND payment_status != 'pending'
    AND created_at < ?`).all(now - minutes(policy.STORE_ACCEPT_MIN));
  for (const row of unaccepted) cancel(row.id, 'store_timeout', 'Store did not accept in time');

  // 3. Accepted orders the store never packed.
  const unpacked = db.prepare(`SELECT id FROM orders WHERE status = 'packing' AND updated_at < ?`)
    .all(now - minutes(policy.STORE_PACK_MIN));
  for (const row of unpacked) cancel(row.id, 'store_timeout', 'Store did not pack in time');

  // 4. A rider accepted but did not pick up: hand the order to another rider.
  const stalled = db.prepare(`SELECT id, rider_id FROM orders WHERE status = 'rider_assigned' AND updated_at < ?`)
    .all(now - minutes(policy.PICKUP_MIN));
  for (const row of stalled) {
    try {
      dispatch.markTried(db, row.id, row.rider_id);
      orders.transitionOrder(db, row.id, 'packed', {
        actor: 'system', note: 'Rider did not pick up in time. Finding another rider.',
      }, now);
      report.reassigned.push(row.id);
    } catch {
      // Moved on meanwhile.
    }
  }

  // 5. Packed orders without a rider: offer them on, or cancel once the search has gone on too long.
  const waiting = db.prepare(`SELECT id, updated_at FROM orders WHERE status = 'packed' AND rider_id IS NULL`).all();
  for (const row of waiting) {
    if (now - row.updated_at > minutes(policy.RIDER_SEARCH_MIN)) {
      cancel(row.id, 'no_rider_found', 'No rider found in time');
      continue;
    }
    const rider = dispatch.offerNextRider(db, row.id, now, policy.RIDER_OFFER_SEC * 1000);
    if (rider) report.offered.push(row.id);
  }

  // 6. Refunds still waiting for the gateway.
  if (gateway) report.refundsConfirmed = ledger.settleRefunds(db, gateway, now);
  return report;
}

module.exports = { sweep };

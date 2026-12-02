'use strict';

// Payment records and refunds.
// A refund is queued inside the same database transaction as the order change that causes it
// (so nothing is lost if the process stops), and sent to the gateway afterwards by settleRefunds.
// Each refund has a unique idempotency key, so a retry never pays the same money twice.

function createPaymentRecord(db, gateway, { orderId, amount, reference, now }) {
  const intent = gateway.createIntent({ reference, amount });
  db.prepare(`INSERT INTO payments (order_id, gateway, gateway_ref, amount, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'created', ?, ?)`).run(orderId, gateway.name, intent.gatewayRef, amount, now, now);
  db.prepare('UPDATE orders SET gateway_ref = ? WHERE id = ?').run(intent.gatewayRef, orderId);
  return intent.gatewayRef;
}

function paymentFor(db, orderId) {
  return db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(orderId) || null;
}

// Recomputes orders.refund_status from its refund rows.
function refreshRefundStatus(db, orderId) {
  const c = db.prepare(`SELECT
      COALESCE(SUM(status = 'pending'), 0) AS open_count,
      COALESCE(SUM(status = 'failed'), 0) AS failed_count,
      COALESCE(SUM(status = 'processed'), 0) AS done_count
    FROM refunds WHERE order_id = ?`).get(orderId);
  let next = null;
  if (c.open_count > 0) next = 'pending';
  else if (c.failed_count > 0) next = 'failed';
  else if (c.done_count > 0) next = 'refunded';
  if (next) db.prepare('UPDATE orders SET refund_status = ? WHERE id = ?').run(next, orderId);
  return next;
}

// Queues money to go back to the customer. Returns the refund id, or null when nothing is owed.
// The amount is capped at what was paid and not yet refunded.
function queueRefund(db, orderId, { amount, reason, now }) {
  const order = db.prepare('SELECT amount_paid, refund_amount FROM orders WHERE id = ?').get(orderId);
  const payment = db.prepare(`SELECT * FROM payments WHERE order_id = ? AND status = 'captured'
    ORDER BY id DESC LIMIT 1`).get(orderId);
  const owed = Math.min(Math.floor(amount), order.amount_paid - order.refund_amount);
  if (!payment || owed <= 0) return null;
  const seq = db.prepare('SELECT COUNT(*) AS n FROM refunds WHERE order_id = ?').get(orderId).n + 1;
  const res = db.prepare(`INSERT INTO refunds (order_id, payment_id, idempotency_key, amount, reason, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`).run(orderId, payment.id, `refund-${orderId}-${seq}`, owed, reason, now, now);
  db.prepare(`UPDATE orders SET refund_amount = refund_amount + ?, refund_status = 'pending' WHERE id = ?`)
    .run(owed, orderId);
  return Number(res.lastInsertRowid);
}

// Sends every pending refund to the gateway. A refund the gateway does not answer stays pending
// and is retried with the same key. Returns how many were confirmed in this run.
function settleRefunds(db, gateway, now = Date.now()) {
  const pending = db.prepare(`SELECT r.id, r.order_id, r.amount, r.idempotency_key, p.gateway_ref
    FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.status = 'pending' ORDER BY r.id`).all();
  let confirmed = 0;
  for (const r of pending) {
    let result;
    try {
      result = gateway.refund({ gatewayRef: r.gateway_ref, amount: r.amount, idempotencyKey: r.idempotency_key });
    } catch {
      continue;
    }
    if (result.status !== 'processed' && result.status !== 'failed') continue;
    const next = result.status === 'processed' ? 'processed' : 'failed';
    db.prepare('UPDATE refunds SET status = ?, updated_at = ? WHERE id = ?').run(next, now, r.id);
    refreshRefundStatus(db, r.order_id);
    if (next === 'processed') confirmed += 1;
  }
  return confirmed;
}

module.exports = {
  createPaymentRecord,
  paymentFor,
  queueRefund,
  settleRefunds,
  refreshRefundStatus,
};

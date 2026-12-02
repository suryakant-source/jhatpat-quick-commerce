'use strict';

const crypto = require('node:crypto');
const { tx } = require('../db');
const { badRequest, conflict, notFound } = require('./errors');
const orders = require('./orders');
const ledger = require('./payments/ledger');

// Gateway webhooks and the mock "pay now" step. Every event is stored by its id first, so a
// repeated delivery does nothing the second time.
function handleWebhook(db, gateway, rawBody, header, now = Date.now()) {
  const event = gateway.verifyWebhook(rawBody, header, now);
  if (!event || typeof event.id !== 'string' || typeof event.type !== 'string') {
    throw badRequest('bad_event', 'Webhook event is missing its id or type');
  }
  const data = event.data && typeof event.data === 'object' ? event.data : {};
  return tx(db, () => {
    if (db.prepare('SELECT 1 FROM payment_events WHERE event_id = ?').get(event.id)) {
      return { received: true, duplicate: true };
    }
    db.prepare('INSERT INTO payment_events (event_id, type, gateway_ref, received_at) VALUES (?, ?, ?, ?)')
      .run(event.id, event.type, String(data.gatewayRef || ''), now);

    if (event.type === 'refund.processed') return refundProcessed(db, data, now);

    const payment = data.gatewayRef
      ? db.prepare('SELECT * FROM payments WHERE gateway_ref = ?').get(String(data.gatewayRef))
      : null;
    if (!payment) return { received: true, duplicate: false, ignored: 'unknown_payment' };
    if (event.type === 'payment.captured') return captured(db, payment, Number(data.amount), now);
    if (event.type === 'payment.failed') return failed(db, payment, now);
    return { received: true, duplicate: false, ignored: 'unknown_type' };
  });
}

function captured(db, payment, amount, now) {
  if (payment.status === 'captured') return { received: true, duplicate: false, ignored: 'already_captured' };
  if (payment.status !== 'created') return { received: true, duplicate: false, ignored: 'payment_closed' };
  if (amount !== payment.amount) return { received: true, duplicate: false, ignored: 'amount_mismatch' };

  db.prepare(`UPDATE payments SET status = 'captured', updated_at = ? WHERE id = ?`).run(now, payment.id);
  db.prepare(`UPDATE orders SET payment_status = 'paid', amount_paid = ?, updated_at = ? WHERE id = ?`)
    .run(amount, now, payment.order_id);
  const order = orders.loadOrder(db, payment.order_id);
  // Paid after the order was already cancelled (for example, the timer ran first): give it back.
  if (order.status === 'cancelled') {
    ledger.queueRefund(db, order.id, { amount, reason: 'paid after cancellation', now });
  }
  return { received: true, duplicate: false, type: 'payment.captured', orderId: order.id };
}

function failed(db, payment, now) {
  if (payment.status === 'captured') return { received: true, duplicate: false, ignored: 'already_captured' };
  db.prepare(`UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ?`).run(now, payment.id);
  const order = orders.loadOrder(db, payment.order_id);
  if (order.payment_status !== 'pending') return { received: true, duplicate: false, ignored: 'not_pending' };
  db.prepare(`UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?`).run(now, order.id);
  if (order.status === 'placed') {
    orders.applyTransition(db, orders.loadOrder(db, order.id), 'cancelled', {
      actor: 'system', cancelReason: 'payment_failed', note: 'Payment failed, order cancelled',
    }, now);
  }
  return { received: true, duplicate: false, type: 'payment.failed', orderId: order.id };
}

function refundProcessed(db, data, now) {
  const key = String(data.idempotencyKey || '');
  const row = key ? db.prepare('SELECT order_id FROM refunds WHERE idempotency_key = ?').get(key) : null;
  if (!row) return { received: true, duplicate: false, ignored: 'unknown_refund' };
  const changed = db.prepare(`UPDATE refunds SET status = 'processed', updated_at = ?
    WHERE idempotency_key = ? AND status = 'pending'`).run(now, key).changes;
  ledger.refreshRefundStatus(db, row.order_id);
  return { received: true, duplicate: changed === 0, type: 'refund.processed' };
}

// Demo only: the customer presses "pay" in the app and the mock gateway reports the outcome
// as a real signed webhook, so the same verification and idempotency code runs.
function completeMockPayment(db, gateway, { orderId, outcome, now = Date.now() }) {
  if (gateway.name !== 'mock') throw notFound('Route');
  if (!['success', 'fail'].includes(outcome)) throw badRequest('invalid_outcome', 'Outcome must be success or fail');
  const payment = ledger.paymentFor(db, orderId);
  if (!payment) throw conflict('no_payment', 'This order has no online payment');
  if (payment.status !== 'created') throw conflict('payment_closed', 'This payment is no longer open');
  const body = JSON.stringify({
    id: `evt_${crypto.randomBytes(8).toString('hex')}`,
    type: outcome === 'success' ? 'payment.captured' : 'payment.failed',
    data: { gatewayRef: payment.gateway_ref, amount: payment.amount },
  });
  return handleWebhook(db, gateway, body, gateway.sign(body, Math.floor(now / 1000)), now);
}

module.exports = { handleWebhook, completeMockPayment };

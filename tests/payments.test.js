'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { MockGateway } = require('../server/domain/payments/mockGateway');
const { gatewayFromEnv } = require('../server/domain/payments');
const { signBody, verifyWebhook, TOLERANCE_SEC } = require('../server/domain/payments/webhook');
const paymentEvents = require('../server/domain/paymentEvents');
const ledger = require('../server/domain/payments/ledger');
const orders = require('../server/domain/orders');
const { setup, product, setStock, body, orderRow, T0 } = require('./helpers');

const SECRET = 'test-webhook-secret';
const SEC = Math.floor(T0 / 1000);
const newGateway = () => new MockGateway({ webhookSecret: SECRET });

function eventBody(type, data, id = `evt_${crypto.randomUUID()}`) {
  return JSON.stringify({ id, type, data });
}

function send(db, gateway, raw, now = T0) {
  return paymentEvents.handleWebhook(db, gateway, raw, gateway.sign(raw, Math.floor(now / 1000)), now);
}

function placeOnline(env, gateway, qty = 1) {
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  return orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty }], { paymentMethod: 'online' }), T0, { gateway });
}

function capture(db, gateway, orderId, now = T0) {
  const p = ledger.paymentFor(db, orderId);
  return send(db, gateway, eventBody('payment.captured', { gatewayRef: p.gateway_ref, amount: p.amount }), now);
}

test('the signature header carries a 10 digit timestamp and a 64 character HMAC', () => {
  assert.match(signBody(SECRET, '{"a":1}', SEC), /^t=\d{10},v1=[a-f0-9]{64}$/);
});

test('a correctly signed, fresh webhook is accepted', () => {
  const raw = '{"id":"e1","type":"x","data":{}}';
  assert.equal(verifyWebhook(SECRET, raw, signBody(SECRET, raw, SEC), T0).id, 'e1');
});

test('a changed body fails the signature check', () => {
  const header = signBody(SECRET, '{"amount":10}', SEC);
  assert.throws(() => verifyWebhook(SECRET, '{"amount":1000}', header, T0), { code: 'bad_signature', status: 401 });
});

test('a signature made with another secret is refused', () => {
  const raw = '{"id":"e2"}';
  assert.throws(() => verifyWebhook(SECRET, raw, signBody('other-secret', raw, SEC), T0), { code: 'bad_signature' });
});

test('a request older than the tolerance is refused as stale (replay protection)', () => {
  const raw = '{"id":"e3"}';
  const header = signBody(SECRET, raw, SEC);
  assert.throws(() => verifyWebhook(SECRET, raw, header, (SEC + TOLERANCE_SEC + 1) * 1000), { code: 'stale_signature' });
});

test('a request timestamped too far in the future is refused', () => {
  const raw = '{"id":"e4"}';
  const header = signBody(SECRET, raw, SEC);
  assert.throws(() => verifyWebhook(SECRET, raw, header, (SEC - TOLERANCE_SEC - 1) * 1000), { code: 'stale_signature' });
});

test('a request exactly at the tolerance edge is still accepted', () => {
  const raw = '{"id":"e5"}';
  const header = signBody(SECRET, raw, SEC);
  assert.equal(verifyWebhook(SECRET, raw, header, (SEC + TOLERANCE_SEC) * 1000).id, 'e5');
});

test('a missing or malformed signature header is refused', () => {
  for (const header of [undefined, '', 'v1=abc', `t=${SEC},v1=xyz`]) {
    assert.throws(() => verifyWebhook(SECRET, '{}', header, T0), { code: 'bad_signature' });
  }
});

test('a signed body that is not JSON is refused as a bad event', () => {
  const raw = 'not json';
  assert.throws(() => verifyWebhook(SECRET, raw, signBody(SECRET, raw, SEC), T0), { code: 'bad_event' });
});

test('the demo gateway signs with a random secret when none is given', () => {
  assert.notEqual(new MockGateway().sign('{}', SEC), new MockGateway().sign('{}', SEC));
});

test('an event delivered twice is applied once', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  const p = ledger.paymentFor(env.db, view.id);
  const raw = eventBody('payment.captured', { gatewayRef: p.gateway_ref, amount: p.amount }, 'evt_same');
  assert.equal(send(env.db, gateway, raw).duplicate, false);
  assert.equal(send(env.db, gateway, raw).duplicate, true);
  assert.equal(env.db.prepare('SELECT COUNT(*) AS n FROM payment_events').get().n, 1);
});

test('a captured payment marks the online order as paid for the full amount', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  assert.equal(capture(env.db, gateway, view.id).type, 'payment.captured');
  const row = orderRow(env.db, view.id);
  assert.equal(row.payment_status, 'paid');
  assert.equal(row.amount_paid, row.grand_total);
  assert.equal(ledger.paymentFor(env.db, view.id).status, 'captured');
});

test('a captured amount that differs from the order is ignored', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  const p = ledger.paymentFor(env.db, view.id);
  const res = send(env.db, gateway, eventBody('payment.captured', { gatewayRef: p.gateway_ref, amount: p.amount + 1 }));
  assert.equal(res.ignored, 'amount_mismatch');
  assert.equal(orderRow(env.db, view.id).payment_status, 'pending');
});

test('a failed payment cancels the placed online order as payment failed', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  const p = ledger.paymentFor(env.db, view.id);
  send(env.db, gateway, eventBody('payment.failed', { gatewayRef: p.gateway_ref, amount: p.amount }));
  const row = orderRow(env.db, view.id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cancel_reason, 'payment_failed');
  assert.equal(row.payment_status, 'failed');
});

test('an event for an unknown payment is recorded and ignored', () => {
  const env = setup();
  const res = send(env.db, newGateway(), eventBody('payment.captured', { gatewayRef: 'mock_nope', amount: 5 }));
  assert.equal(res.ignored, 'unknown_payment');
  assert.equal(env.db.prepare('SELECT COUNT(*) AS n FROM payment_events').get().n, 1);
});

test('a payment captured after the order was cancelled is refunded in full', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  orders.transitionOrder(env.db, view.id, 'cancelled', { actor: 'system', cancelReason: 'store_timeout' }, T0);
  assert.equal(capture(env.db, gateway, view.id).type, 'payment.captured');
  const row = orderRow(env.db, view.id);
  assert.equal(row.refund_status, 'pending');
  assert.equal(row.refund_amount, row.grand_total);
  assert.equal(ledger.settleRefunds(env.db, gateway, T0), 1);
  assert.equal(orderRow(env.db, view.id).refund_status, 'refunded');
});

test('a refund is idempotent: the same key always returns the same refund', () => {
  const gateway = newGateway();
  const a = gateway.refund({ gatewayRef: 'mock_x', amount: 10, idempotencyKey: 'k1' });
  const b = gateway.refund({ gatewayRef: 'mock_x', amount: 10, idempotencyKey: 'k1' });
  assert.deepEqual(a, b);
  assert.equal(gateway.refunds.size, 1);
});

test('nothing is refunded for a cash on delivery order that was never paid online', () => {
  const env = setup();
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }]), T0);
  assert.equal(ledger.queueRefund(env.db, view.id, { amount: 100, reason: 'test', now: T0 }), null);
});

test('a refund is capped at the amount paid and not refunded yet', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  capture(env.db, gateway, view.id);
  const paid = orderRow(env.db, view.id).amount_paid;
  assert.ok(ledger.queueRefund(env.db, view.id, { amount: paid + 500, reason: 'test', now: T0 }));
  assert.equal(orderRow(env.db, view.id).refund_amount, paid);
  assert.equal(ledger.queueRefund(env.db, view.id, { amount: 1, reason: 'test', now: T0 }), null);
});

test('a refund the gateway does not answer stays pending for the next run', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  capture(env.db, gateway, view.id);
  ledger.queueRefund(env.db, view.id, { amount: 100, reason: 'test', now: T0 });
  const broken = { name: 'mock', refund() { throw new Error('gateway down'); } };
  assert.equal(ledger.settleRefunds(env.db, broken, T0), 0);
  assert.equal(orderRow(env.db, view.id).refund_status, 'pending');
});

test('a refund the gateway reports as failed is marked failed for an admin', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  capture(env.db, gateway, view.id);
  ledger.queueRefund(env.db, view.id, { amount: 100, reason: 'test', now: T0 });
  const refusing = { name: 'mock', refund: () => ({ id: 'rf_x', status: 'failed' }) };
  ledger.settleRefunds(env.db, refusing, T0);
  assert.equal(orderRow(env.db, view.id).refund_status, 'failed');
});

test('a refund.processed event closes a pending refund, and a repeat changes nothing', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  capture(env.db, gateway, view.id);
  ledger.queueRefund(env.db, view.id, { amount: 100, reason: 'test', now: T0 });
  const key = env.db.prepare('SELECT idempotency_key FROM refunds WHERE order_id = ?').get(view.id).idempotency_key;
  const raw = eventBody('refund.processed', { idempotencyKey: key }, 'evt_rf1');
  assert.equal(send(env.db, gateway, raw).duplicate, false);
  assert.equal(orderRow(env.db, view.id).refund_status, 'refunded');
  assert.equal(send(env.db, gateway, raw).duplicate, true);
});

test('cash on delivery orders never create a payment record', () => {
  const env = setup();
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }]), T0);
  assert.equal(ledger.paymentFor(env.db, view.id), null);
  assert.equal(orderRow(env.db, view.id).payment_status, 'not_required');
});

test('an online order is refused when no payment gateway is set up', () => {
  const env = setup();
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  assert.throws(() => orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }], { paymentMethod: 'online' }), T0, {}),
    { code: 'online_unavailable' });
});

test('an online order records one payment for the exact grand total', () => {
  const env = setup();
  const gateway = newGateway();
  const view = placeOnline(env, gateway);
  const payment = ledger.paymentFor(env.db, view.id);
  const row = orderRow(env.db, view.id);
  assert.equal(payment.amount, row.grand_total);
  assert.equal(payment.status, 'created');
  assert.equal(row.payment_status, 'pending');
  assert.equal(row.gateway_ref, payment.gateway_ref);
});

test('a refund for an unknown payment still settles (refunds survive a restart)', () => {
  const res = newGateway().refund({ gatewayRef: 'mock_gone', amount: 5, idempotencyKey: 'k-after-restart' });
  assert.equal(res.status, 'processed');
});

test('the gateway from the environment defaults to the demo gateway outside production', () => {
  assert.equal(gatewayFromEnv({}).name, 'mock');
});

test('the demo gateway is refused in production unless it is explicitly allowed', () => {
  assert.throws(() => gatewayFromEnv({ NODE_ENV: 'production' }));
  assert.equal(gatewayFromEnv({ NODE_ENV: 'production', ALLOW_MOCK_PAYMENTS: '1' }).name, 'mock');
});

test('a real provider is refused without its keys, and without a matching adapter in this build', () => {
  assert.throws(() => gatewayFromEnv({ PAYMENT_PROVIDER: 'acme' }), /PAYMENT_KEY_ID/);
  assert.throws(() => gatewayFromEnv({
    PAYMENT_PROVIDER: 'acme', PAYMENT_KEY_ID: 'a', PAYMENT_KEY_SECRET: 'b', PAYMENT_WEBHOOK_SECRET: 'c',
  }), /adapter/);
});

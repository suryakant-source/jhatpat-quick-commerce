'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../server/domain/orders');
const { sweep } = require('../server/domain/lifecycle');
const { policyFromEnv, DEFAULTS } = require('../server/domain/policy');
const { MockGateway } = require('../server/domain/payments/mockGateway');
const ledger = require('../server/domain/payments/ledger');
const paymentEvents = require('../server/domain/paymentEvents');
const { setup, product, setStock, stockOf, body, orderRow, otherRider, T0, MIN } = require('./helpers');

function placeCod(env, now = T0) {
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 2 }]), now);
  return { id: view.id, productId: p.id };
}

test('a placed order the store never accepts is cancelled and its stock released', () => {
  const env = setup();
  const { id, productId } = placeCod(env);
  const report = sweep(env.db, { now: T0 + 11 * MIN });
  assert.deepEqual(report.cancelled, [id]);
  const row = orderRow(env.db, id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cancel_reason, 'store_timeout');
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 10, reserved: 0 });
});

test('a fresh placed order is left alone', () => {
  const env = setup();
  const { id } = placeCod(env);
  assert.deepEqual(sweep(env.db, { now: T0 + 5 * MIN }).cancelled, []);
  assert.equal(orderRow(env.db, id).status, 'placed');
});

test('an accepted order the store does not pack in time is cancelled and its stock released', () => {
  const env = setup();
  const { id, productId } = placeCod(env);
  orders.storeAccept(env.db, env.store.id, id, T0 + 1000);
  assert.deepEqual(sweep(env.db, { now: T0 + 31 * MIN }).cancelled, [id]);
  assert.equal(orderRow(env.db, id).cancel_reason, 'store_timeout');
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 10, reserved: 0 });
});

test('an online order not paid within the payment window is cancelled as payment failed', () => {
  const env = setup();
  const gateway = new MockGateway({ webhookSecret: 's' });
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }], { paymentMethod: 'online' }), T0, { gateway });
  sweep(env.db, { now: T0 + 16 * MIN, gateway });
  const row = orderRow(env.db, view.id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cancel_reason, 'payment_failed');
  assert.equal(row.payment_status, 'failed');
});

test('a rider who does not pick up in time hands the order to another free rider', () => {
  const env = setup();
  const other = otherRider(env.db, env.riderId);
  env.db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(other);
  const { id } = placeCod(env);
  orders.storeAccept(env.db, env.store.id, id, T0 + 1000);
  orders.storeMarkPacked(env.db, env.store.id, id, T0 + 2000);
  const first = orderRow(env.db, id).offer_rider_id;
  orders.riderAccept(env.db, first, id, T0 + 3000);
  const report = sweep(env.db, { now: T0 + 3000 + 16 * MIN });
  assert.deepEqual(report.reassigned, [id]);
  const row = orderRow(env.db, id);
  assert.equal(row.status, 'packed');
  assert.equal(row.rider_id, null);
  assert.equal(row.offer_rider_id, first === env.riderId ? other : env.riderId);
});

test('a packed order nobody takes for too long is cancelled as no rider found and restocked', () => {
  const env = setup();
  env.db.prepare('UPDATE riders SET online = 0 WHERE id = ?').run(env.riderId);
  const { id, productId } = placeCod(env);
  orders.storeAccept(env.db, env.store.id, id, T0 + 1000);
  orders.storeMarkPacked(env.db, env.store.id, id, T0 + 2000);
  assert.deepEqual(sweep(env.db, { now: T0 + 2000 + 21 * MIN }).cancelled, [id]);
  assert.equal(orderRow(env.db, id).cancel_reason, 'no_rider_found');
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 10, reserved: 0 });
});

test('an offer that runs out moves to the next free rider', () => {
  const env = setup();
  const other = otherRider(env.db, env.riderId);
  env.db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(other);
  const { id } = placeCod(env);
  orders.storeAccept(env.db, env.store.id, id, T0 + 1000);
  orders.storeMarkPacked(env.db, env.store.id, id, T0 + 2000);
  const first = orderRow(env.db, id).offer_rider_id;
  const report = sweep(env.db, { now: T0 + 2000 + 61000 });
  assert.deepEqual(report.offered, [id]);
  assert.equal(orderRow(env.db, id).offer_rider_id, first === env.riderId ? other : env.riderId);
});

test('the sweep settles refunds waiting for the gateway', () => {
  const env = setup();
  const gateway = new MockGateway({ webhookSecret: 's' });
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }], { paymentMethod: 'online' }), T0, { gateway });
  const pay = ledger.paymentFor(env.db, view.id);
  paymentEvents.handleWebhook(env.db, gateway, JSON.stringify({
    id: 'evt_sweep_1', type: 'payment.captured', data: { gatewayRef: pay.gateway_ref, amount: pay.amount },
  }), gateway.sign(JSON.stringify({
    id: 'evt_sweep_1', type: 'payment.captured', data: { gatewayRef: pay.gateway_ref, amount: pay.amount },
  }), Math.floor(T0 / 1000)), T0);
  orders.transitionOrder(env.db, view.id, 'cancelled', { actor: 'system', cancelReason: 'store_timeout' }, T0 + 1000);
  assert.equal(orderRow(env.db, view.id).refund_status, 'pending');
  const report = sweep(env.db, { now: T0 + 2000, gateway });
  assert.equal(report.refundsConfirmed, 1);
  assert.equal(orderRow(env.db, view.id).refund_status, 'refunded');
});

test('a quiet sweep reports nothing to do', () => {
  const env = setup();
  assert.deepEqual(sweep(env.db, { now: T0 }), { cancelled: [], reassigned: [], offered: [], refundsConfirmed: 0 });
});

test('policy values come from the environment when they are positive numbers', () => {
  const policy = policyFromEnv({ RIDER_OFFER_SEC: '90', PICKUP_MIN: '25' });
  assert.equal(policy.RIDER_OFFER_SEC, 90);
  assert.equal(policy.PICKUP_MIN, 25);
  assert.equal(policy.STORE_PACK_MIN, DEFAULTS.STORE_PACK_MIN);
});

test('policy values fall back to the defaults for zero, negative or non-numeric input', () => {
  const policy = policyFromEnv({ PAYMENT_TIMEOUT_MIN: '0', STORE_ACCEPT_MIN: '-5', STORE_PACK_MIN: 'soon' });
  assert.equal(policy.PAYMENT_TIMEOUT_MIN, DEFAULTS.PAYMENT_TIMEOUT_MIN);
  assert.equal(policy.STORE_ACCEPT_MIN, DEFAULTS.STORE_ACCEPT_MIN);
  assert.equal(policy.STORE_PACK_MIN, DEFAULTS.STORE_PACK_MIN);
  assert.ok(Object.isFrozen(policy));
});

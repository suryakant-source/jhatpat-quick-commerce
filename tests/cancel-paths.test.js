'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../server/domain/orders');
const cash = require('../server/domain/cash');
const { MockGateway } = require('../server/domain/payments/mockGateway');
const ledger = require('../server/domain/payments/ledger');
const paymentEvents = require('../server/domain/paymentEvents');
const { setup, product, setStock, stockOf, body, orderRow, addCustomer, otherStore, otherRider, T0 } = require('./helpers');

function placeCod(env, qty = 2, now = T0) {
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty }]), now);
  return { id: view.id, productId: p.id };
}

function packed(env, id, now = T0) {
  orders.storeAccept(env.db, env.store.id, id, now + 1000);
  orders.storeMarkPacked(env.db, env.store.id, id, now + 2000);
}

test('the customer can cancel a placed order and its stock is released', () => {
  const env = setup();
  const { id, productId } = placeCod(env);
  orders.customerCancel(env.db, env.customerId, id, T0 + 1000);
  const row = orderRow(env.db, id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cancel_reason, 'customer_cancelled');
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 10, reserved: 0 });
});

test('the customer cannot cancel an order once it is packed', () => {
  const env = setup();
  const { id } = placeCod(env);
  packed(env, id);
  assert.throws(() => orders.customerCancel(env.db, env.customerId, id, T0 + 3000));
  assert.equal(orderRow(env.db, id).status, 'packed');
});

test('a customer cannot cancel another customer\'s order', () => {
  const env = setup();
  const { id } = placeCod(env);
  const stranger = addCustomer(env.db, '9000000002');
  assert.throws(() => orders.customerCancel(env.db, stranger, id, T0 + 1000));
  assert.equal(orderRow(env.db, id).status, 'placed');
});

test('a store cannot accept or pack an order that belongs to another store', () => {
  const env = setup();
  const { id } = placeCod(env);
  const other = otherStore(env.db, env.store.id);
  assert.throws(() => orders.storeAccept(env.db, other.id, id, T0 + 1000));
  orders.storeAccept(env.db, env.store.id, id, T0 + 1000);
  assert.throws(() => orders.storeMarkPacked(env.db, other.id, id, T0 + 2000));
  assert.equal(orderRow(env.db, id).status, 'packing');
});

test('a store cancel releases the reserved stock with the store reason', () => {
  const env = setup();
  const { id, productId } = placeCod(env);
  orders.storeAccept(env.db, env.store.id, id, T0 + 1000);
  orders.storeCancel(env.db, env.store.id, id, T0 + 2000);
  assert.equal(orderRow(env.db, id).cancel_reason, 'store_cancelled');
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 10, reserved: 0 });
});

test('cancelling a packed order puts the picked stock back on the shelf', () => {
  const env = setup();
  const { id, productId } = placeCod(env, 2);
  packed(env, id);
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 8, reserved: 0 });
  orders.storeCancel(env.db, env.store.id, id, T0 + 3000);
  assert.deepEqual(stockOf(env.db, env.store.id, productId), { qty: 10, reserved: 0 });
});

test('a cash on delivery cancellation marks the refund as not required', () => {
  const env = setup();
  const { id } = placeCod(env);
  orders.customerCancel(env.db, env.customerId, id, T0 + 1000);
  assert.equal(orderRow(env.db, id).refund_status, 'not_required');
});

test('a paid online order cancelled by the store is refunded through the queue', () => {
  const env = setup();
  const gateway = new MockGateway({ webhookSecret: 's' });
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }], { paymentMethod: 'online' }), T0, { gateway });
  const pay = ledger.paymentFor(env.db, view.id);
  const raw = JSON.stringify({ id: 'evt_pay_1', type: 'payment.captured', data: { gatewayRef: pay.gateway_ref, amount: pay.amount } });
  paymentEvents.handleWebhook(env.db, gateway, raw, gateway.sign(raw, Math.floor(T0 / 1000)), T0);
  orders.storeAccept(env.db, env.store.id, view.id, T0 + 1000);
  orders.storeCancel(env.db, env.store.id, view.id, T0 + 2000);
  const row = orderRow(env.db, view.id);
  assert.equal(row.refund_status, 'pending');
  assert.equal(row.refund_amount, row.amount_paid);
});

test('a rider who drops an order puts it back and the next free rider is offered it', () => {
  const env = setup();
  const other = otherRider(env.db, env.riderId);
  env.db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(other);
  const { id } = placeCod(env);
  packed(env, id);
  const first = orderRow(env.db, id).offer_rider_id;
  orders.riderAccept(env.db, first, id, T0 + 3000);
  orders.riderDrop(env.db, first, id, T0 + 4000);
  const row = orderRow(env.db, id);
  assert.equal(row.status, 'packed');
  assert.equal(row.rider_id, null);
  assert.equal(row.offer_rider_id, first === env.riderId ? other : env.riderId);
});

test('a rider cannot accept while offline', () => {
  const env = setup();
  const { id } = placeCod(env);
  packed(env, id);
  orders.setRiderOnline(env.db, env.riderId, false);
  assert.throws(() => orders.riderAccept(env.db, env.riderId, id, T0 + 3000), { code: 'rider_offline' });
});

test('a pickup code that does not match is refused', () => {
  const env = setup();
  const { id } = placeCod(env);
  packed(env, id);
  orders.riderAccept(env.db, env.riderId, id, T0 + 3000);
  assert.throws(() => orders.riderPickup(env.db, env.riderId, id, '0000-no', T0 + 4000), { code: 'wrong_pickup_code' });
});

function deliveryFlow(env, id, now) {
  const row = orderRow(env.db, id);
  orders.riderAccept(env.db, env.riderId, id, now + 1000);
  orders.riderPickup(env.db, env.riderId, id, row.pickup_code, now + 2000);
  orders.riderStart(env.db, env.riderId, id, now + 3000);
  return row;
}

test('a cash on delivery drop-off needs the exact cash and the delivery code', () => {
  const env = setup();
  const { id } = placeCod(env);
  packed(env, id);
  const row = deliveryFlow(env, id, T0);
  assert.throws(() => orders.riderDeliver(env.db, env.riderId, id, { otp: row.delivery_otp, cashCollected: row.grand_total - 1 }, T0 + 4000),
    { code: 'cash_mismatch' });
  assert.throws(() => orders.riderDeliver(env.db, env.riderId, id, { otp: '0000x', cashCollected: row.grand_total }, T0 + 4000),
    { code: 'wrong_otp' });
  orders.riderDeliver(env.db, env.riderId, id, { otp: row.delivery_otp, cashCollected: row.grand_total }, T0 + 4000);
  assert.equal(orderRow(env.db, id).status, 'delivered');
  assert.equal(cash.riderBalance(env.db, env.riderId, cash.istDay(T0 + 4000)).collected, row.grand_total);
});

test('an online order delivered by a rider collects no cash', () => {
  const env = setup();
  const gateway = new MockGateway({ webhookSecret: 's' });
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }], { paymentMethod: 'online' }), T0, { gateway });
  const pay = ledger.paymentFor(env.db, view.id);
  const raw = JSON.stringify({ id: 'evt_pay_2', type: 'payment.captured', data: { gatewayRef: pay.gateway_ref, amount: pay.amount } });
  paymentEvents.handleWebhook(env.db, gateway, raw, gateway.sign(raw, Math.floor(T0 / 1000)), T0);
  packed(env, view.id);
  const row = deliveryFlow(env, view.id, T0);
  assert.throws(() => orders.riderDeliver(env.db, env.riderId, view.id, { otp: row.delivery_otp, cashCollected: row.grand_total }, T0 + 4000),
    { code: 'cash_mismatch' });
  orders.riderDeliver(env.db, env.riderId, view.id, { otp: row.delivery_otp, cashCollected: 0 }, T0 + 4000);
  assert.equal(orderRow(env.db, view.id).status, 'delivered');
  assert.equal(cash.riderBalance(env.db, env.riderId, cash.istDay(T0 + 4000)).collected, 0);
});

test('an order cannot jump straight from placed to delivered', () => {
  const env = setup();
  const { id } = placeCod(env);
  assert.throws(() => orders.transitionOrder(env.db, id, 'delivered', { actor: 'rider' }, T0 + 1000));
  assert.equal(orderRow(env.db, id).status, 'placed');
});

test('the system timer cannot move a packed order back to placed', () => {
  const env = setup();
  const { id } = placeCod(env);
  packed(env, id);
  assert.throws(() => orders.transitionOrder(env.db, id, 'placed', { actor: 'system' }, T0 + 3000));
  assert.equal(orderRow(env.db, id).status, 'packed');
});

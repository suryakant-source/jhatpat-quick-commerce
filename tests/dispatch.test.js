'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('../server/domain/orders');
const dispatch = require('../server/domain/dispatch');
const { setup, product, setStock, body, orderRow, otherRider, T0 } = require('./helpers');

// Places a COD order, has the store accept and pack it. The rider offer is made by the pack step.
function packedOrder(env, now = T0) {
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }]), now);
  orders.storeAccept(env.db, env.store.id, view.id, now + 1000);
  orders.storeMarkPacked(env.db, env.store.id, view.id, now + 2000);
  return view.id;
}

test('a packed order is offered to the lowest free online rider', () => {
  const env = setup();
  const id = packedOrder(env);
  assert.equal(orderRow(env.db, id).offer_rider_id, env.riderId);
});

test('an open offer is never handed to a second rider at the same time', () => {
  const env = setup();
  const id = packedOrder(env);
  const again = dispatch.offerNextRider(env.db, id, T0 + 3000);
  assert.equal(again, env.riderId);
});

test('no offer is made when no rider is online', () => {
  const env = setup();
  env.db.prepare('UPDATE riders SET online = 0').run();
  const id = packedOrder(env);
  assert.equal(orderRow(env.db, id).offer_rider_id, null);
  assert.equal(dispatch.offerNextRider(env.db, id, T0 + 3000), null);
});

test('a rider already on a delivery is not offered another order', () => {
  const env = setup();
  const first = packedOrder(env);
  orders.riderAccept(env.db, env.riderId, first, T0 + 3000);
  const second = packedOrder(env, T0 + 10000);
  assert.equal(orderRow(env.db, second).offer_rider_id, null);
  assert.equal(dispatch.offerNextRider(env.db, second, T0 + 20000), null);
});

test('an offer that has run out moves on, and the rider who let it go is not asked again yet', () => {
  const env = setup();
  const other = otherRider(env.db, env.riderId);
  env.db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(other);
  const id = packedOrder(env);
  const first = orderRow(env.db, id).offer_rider_id;
  const next = dispatch.offerNextRider(env.db, id, T0 + 2000 + 61000);
  assert.notEqual(next, first);
  assert.ok(orderRow(env.db, id).offer_tried.split(',').includes(String(first)));
});

test('when every free rider has been asked, the round starts again from the beginning', () => {
  const env = setup();
  const other = otherRider(env.db, env.riderId);
  env.db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(other);
  const id = packedOrder(env);
  const first = orderRow(env.db, id).offer_rider_id;
  const t1 = T0 + 2000 + 61000;
  assert.equal(dispatch.offerNextRider(env.db, id, t1), other);
  assert.notEqual(other, first);
  const t2 = t1 + 61000;
  assert.equal(dispatch.offerNextRider(env.db, id, t2), null);
  assert.equal(orderRow(env.db, id).offer_tried, '');
});

test('an offer names one rider only while it is open, and never to the rider who was not offered', () => {
  const now = T0;
  const offer = { offer_rider_id: 7, offer_expires_at: now + 1000 };
  assert.equal(dispatch.offeredToOther(offer, 8, now), true);
  assert.equal(dispatch.offeredToOther(offer, 7, now), false);
  assert.equal(dispatch.offeredToOther(offer, 8, now + 2000), false);
});

test('a rider who is not the offered one is refused when they try to accept', () => {
  const env = setup();
  const other = otherRider(env.db, env.riderId);
  env.db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(other);
  const id = packedOrder(env);
  const offered = orderRow(env.db, id).offer_rider_id;
  const notOffered = offered === env.riderId ? other : env.riderId;
  assert.throws(() => orders.riderAccept(env.db, notOffered, id, T0 + 3000), { code: 'offered_elsewhere' });
});

test('marking a rider as tried and clearing an offer both work', () => {
  const env = setup();
  const id = packedOrder(env);
  dispatch.markTried(env.db, id, 42);
  assert.ok(orderRow(env.db, id).offer_tried.split(',').includes('42'));
  dispatch.clearOffer(env.db, id);
  assert.equal(orderRow(env.db, id).offer_rider_id, null);
  assert.equal(orderRow(env.db, id).offer_expires_at, null);
});

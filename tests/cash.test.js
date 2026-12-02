'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cash = require('../server/domain/cash');
const orders = require('../server/domain/orders');
const { setup, product, setStock, body, T0 } = require('./helpers');

const DAY = cash.istDay(T0);

// Cash rows point at a real order, so every collection test places one first.
function withOrders(count = 2) {
  const env = setup();
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 50);
  const ids = [];
  for (let i = 0; i < count; i++) {
    ids.push(orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }]), T0).id);
  }
  return { ...env, ids };
}

test('the IST day rolls over at 00:00 Asia/Kolkata, not at UTC midnight', () => {
  assert.equal(cash.istDay(Date.UTC(2026, 11, 1, 18, 0)), '2026-12-01'); // 23:30 IST
  assert.equal(cash.istDay(Date.UTC(2026, 11, 1, 19, 0)), '2026-12-02'); // 00:30 IST
});

test('collections add up for a rider on one day', () => {
  const { db, riderId, ids } = withOrders();
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 100, now: T0 });
  cash.recordCollected(db, { riderId, orderId: ids[1], amount: 50, now: T0 + 1000 });
  assert.deepEqual(cash.riderBalance(db, riderId, DAY), { collected: 150, settled: 0, balance: 150 });
});

test('a zero collection writes nothing to the ledger', () => {
  const { db, riderId, ids } = withOrders(1);
  const before = db.prepare('SELECT COUNT(*) AS n FROM cash_ledger').get().n;
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 0, now: T0 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cash_ledger').get().n, before);
});

test('settling hands in cash and lowers what the rider owes', () => {
  const { db, riderId, ids } = withOrders(1);
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 200, now: T0 });
  const res = cash.settle(db, { riderId, day: DAY, amount: 120, now: T0 + 1000 });
  assert.equal(res.balance, 80);
  assert.equal(cash.riderBalance(db, riderId, DAY).balance, 80);
});

test('a settlement larger than what is owed is refused and changes nothing', () => {
  const { db, riderId, ids } = withOrders(1);
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 100, now: T0 });
  assert.throws(() => cash.settle(db, { riderId, day: DAY, amount: 101, now: T0 }), { code: 'over_settlement' });
  assert.equal(cash.riderBalance(db, riderId, DAY).balance, 100);
});

test('a settlement needs a day in date form and a whole rupee amount above zero', () => {
  const { db, riderId, ids } = withOrders(1);
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 100, now: T0 });
  assert.throws(() => cash.settle(db, { riderId, day: 'yesterday', amount: 10, now: T0 }), { code: 'invalid_day' });
  assert.throws(() => cash.settle(db, { riderId, day: DAY, amount: 10.5, now: T0 }), { code: 'invalid_amount' });
  assert.throws(() => cash.settle(db, { riderId, day: DAY, amount: 0, now: T0 }), { code: 'invalid_amount' });
});

test('settling for a rider who does not exist is refused', () => {
  const { db } = setup();
  assert.throws(() => cash.settle(db, { riderId: 99999, day: DAY, amount: 10, now: T0 }), { code: 'not_found' });
});

test('the balances list every rider with a name and their figures for the day', () => {
  const { db, riderId, ids } = withOrders(1);
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 75, now: T0 });
  const rows = cash.balances(db, DAY);
  assert.equal(rows.length, db.prepare('SELECT COUNT(*) AS n FROM riders').get().n);
  const mine = rows.find((r) => r.riderId === riderId);
  assert.equal(mine.name, 'Ravi');
  assert.equal(mine.balance, 75);
});

test('the rider cash view lists entries in order with the rider name', () => {
  const { db, riderId, ids } = withOrders(1);
  cash.recordCollected(db, { riderId, orderId: ids[0], amount: 40, now: T0 });
  cash.settle(db, { riderId, day: DAY, amount: 15, now: T0 + 1 });
  const view = cash.riderCash(db, riderId, DAY);
  assert.equal(view.rider.name, 'Ravi');
  assert.deepEqual(view.entries.map((e) => [e.kind, e.amount]), [['collected', 40], ['settled', 15]]);
  assert.equal(view.balance, 25);
});

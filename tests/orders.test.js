'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { seedDatabase } = require('../server/seed');
const orders = require('../server/domain/orders');
const catalog = require('../server/domain/catalog');

const HERE = { lat: 20.2800, lng: 85.8400 }; // inside Saheed Nagar radius
const FAR = { lat: 20.2440, lng: 85.8320 }; // Old Town, outside every store radius

function setup() {
  const db = openDatabase(':memory:');
  seedDatabase(db, 1000);
  const customerId = Number(db.prepare(`INSERT INTO customers (phone, name, created_at) VALUES ('9000000001', 'Test', 0)`)
    .run().lastInsertRowid);
  const store = db.prepare("SELECT * FROM stores WHERE code = 'SAHEED'").get();
  const riderId = db.prepare("SELECT id FROM riders WHERE name = 'Ravi'").get().id;
  db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(riderId);
  return { db, customerId, store, riderId };
}

function product(db, sku) {
  return db.prepare('SELECT id, name, price FROM products WHERE sku = ?').get(sku);
}

function setStock(db, storeId, productId, qty) {
  catalog.setStoreStock(db, storeId, productId, qty, 1000);
}

function stockOf(db, storeId, productId) {
  const row = db.prepare('SELECT qty, reserved FROM store_stock WHERE store_id = ? AND product_id = ?').get(storeId, productId);
  return { qty: row.qty, reserved: row.reserved };
}

function body(items, extra = {}) {
  return {
    address: { label: 'Home', line: 'Plot 12, Lane 3', area: 'Saheed Nagar', location: HERE },
    items,
    ...extra,
  };
}

test('places an order, reserves stock and writes the status log', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 10);

  const view = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 2 }]), 2000);
  assert.equal(view.status, 'placed');
  assert.match(view.orderNo, /^JH\d{6}$/);
  assert.equal(view.items.length, 1);
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 10, reserved: 2 });
  const log = db.prepare('SELECT to_status FROM order_status_log WHERE order_id = ?').all(view.id);
  assert.deepEqual(log.map((l) => l.to_status), ['placed']);
});

test('refuses an order that would exceed free stock and reserves nothing', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 3);
  orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 2 }]), 2000);

  assert.throws(
    () => orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 2 }]), 2001),
    (err) => err.code === 'items_unavailable' && err.status === 409,
  );
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 3, reserved: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
});

test('refuses delivery outside every store radius', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 5);
  const far = { ...body([{ productId: p.id, qty: 1 }]), address: { line: 'x', area: 'Old Town', location: FAR } };
  assert.throws(() => orders.placeOrder(db, customerId, far, 2000), (err) => err.code === 'not_serviceable');
});

test('full happy path: pack commits stock, rider delivers with OTP and exact cash', () => {
  const { db, customerId, store, riderId } = setup();
  const p = product(db, 'ATA-102');
  setStock(db, store.id, p.id, 10);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 3 }]), 2000);
  const row = db.prepare('SELECT pickup_code, delivery_otp, grand_total FROM orders WHERE id = ?').get(placed.id);

  orders.storeAccept(db, store.id, placed.id, 2100);
  const packed = orders.storeMarkPacked(db, store.id, placed.id, 2200);
  assert.equal(packed.status, 'packed');
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 7, reserved: 0 });
  assert.equal(packed.pickupCode, row.pickup_code);

  const assigned = orders.riderAccept(db, riderId, placed.id, 2300);
  assert.equal(assigned.status, 'rider_assigned');
  assert.throws(() => orders.riderPickup(db, riderId, placed.id, '0000'), (err) => err.code === 'wrong_pickup_code');
  const picked = orders.riderPickup(db, riderId, placed.id, row.pickup_code, 2400);
  assert.equal(picked.status, 'picked_up');
  assert.equal(orders.riderStart(db, riderId, placed.id, 2500).status, 'on_the_way');

  assert.throws(
    () => orders.riderDeliver(db, riderId, placed.id, { otp: '0000', cashCollected: row.grand_total }),
    (err) => err.code === 'wrong_otp',
  );
  assert.throws(
    () => orders.riderDeliver(db, riderId, placed.id, { otp: row.delivery_otp, cashCollected: row.grand_total - 1 }),
    (err) => err.code === 'cash_mismatch',
  );
  const done = orders.riderDeliver(db, riderId, placed.id, { otp: row.delivery_otp, cashCollected: row.grand_total }, 2600);
  assert.equal(done.status, 'delivered');
  assert.equal(done.cashCollected, row.grand_total);

  const log = db.prepare('SELECT to_status FROM order_status_log WHERE order_id = ? ORDER BY id').all(placed.id)
    .map((l) => l.to_status);
  assert.deepEqual(log, ['placed', 'packing', 'packed', 'rider_assigned', 'picked_up', 'on_the_way', 'delivered']);
});

test('customer cancel before packing releases the reservation', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'BEV-401');
  setStock(db, store.id, p.id, 4);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 4 }]), 2000);
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 4, reserved: 4 });

  const cancelled = orders.customerCancel(db, customerId, placed.id, 2100);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelReason, 'customer_cancelled');
  assert.equal(cancelled.refundStatus, 'not_required');
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 4, reserved: 0 });
});

test('cancelling a packed order puts the goods back on the shelf', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'BEV-401');
  setStock(db, store.id, p.id, 5);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 2 }]), 2000);
  orders.storeAccept(db, store.id, placed.id, 2100);
  orders.storeMarkPacked(db, store.id, placed.id, 2200);
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 3, reserved: 0 });

  const cancelled = orders.storeCancel(db, store.id, placed.id, 2300);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 5, reserved: 0 });
});

test('store removes an out-of-stock item: bill is recalculated and stock written off', () => {
  const { db, customerId, store } = setup();
  const a = product(db, 'RIC-104');
  const b = product(db, 'SNK-304');
  setStock(db, store.id, a.id, 5);
  setStock(db, store.id, b.id, 5);
  const placed = orders.placeOrder(db, customerId, body([
    { productId: a.id, qty: 1 },
    { productId: b.id, qty: 2 },
  ]), 2000);
  const item = placed.items.find((i) => i.productId === b.id);

  const updated = orders.storeRemoveItem(db, store.id, placed.id, item.id, 2100);
  assert.equal(updated.status, 'placed');
  assert.equal(updated.items.find((i) => i.productId === b.id).removed, true);
  assert.equal(updated.bill.itemsTotal, a.price * 1);
  assert.deepEqual(stockOf(db, store.id, b.id), { qty: 3, reserved: 0 });
  assert.deepEqual(stockOf(db, store.id, a.id), { qty: 5, reserved: 1 });
});

test('removing the last item cancels the order as out of stock', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'RIC-104');
  setStock(db, store.id, p.id, 5);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);
  const item = placed.items[0];
  const cancelled = orders.storeRemoveItem(db, store.id, placed.id, item.id, 2100);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelReason, 'out_of_stock');
  assert.deepEqual(stockOf(db, store.id, p.id), { qty: 4, reserved: 0 });
});

test('a store cannot touch another store order or move an order out of turn', () => {
  const { db, customerId, store } = setup();
  const other = db.prepare("SELECT id FROM stores WHERE code = 'PATIA'").get();
  const p = product(db, 'RIC-104');
  setStock(db, store.id, p.id, 5);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);

  assert.throws(() => orders.storeAccept(db, other.id, placed.id), (err) => err.status === 404);
  assert.throws(() => orders.storeMarkPacked(db, store.id, placed.id), (err) => err.code === 'invalid_transition');
});

test('a rider cannot take an order that is not packed, or one that is already taken', () => {
  const { db, customerId, store, riderId } = setup();
  const p = product(db, 'RIC-104');
  setStock(db, store.id, p.id, 5);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);
  assert.throws(() => orders.riderAccept(db, riderId, placed.id), (err) => err.code === 'already_taken');

  orders.storeAccept(db, store.id, placed.id);
  orders.storeMarkPacked(db, store.id, placed.id);
  orders.riderAccept(db, riderId, placed.id);
  const second = db.prepare("INSERT INTO riders (name, online) VALUES ('Other', 1)").run();
  assert.throws(() => orders.riderAccept(db, Number(second.lastInsertRowid), placed.id), (err) => err.code === 'already_taken');
});

test('a customer only sees their own order', () => {
  const { db, customerId, store } = setup();
  const stranger = Number(db.prepare(`INSERT INTO customers (phone, name, created_at) VALUES ('9000000002', 'X', 0)`)
    .run().lastInsertRowid);
  const p = product(db, 'RIC-104');
  setStock(db, store.id, p.id, 5);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);
  assert.throws(() => orders.getOrderForCustomer(db, stranger, placed.id), (err) => err.status === 404);
});

test('daily report counts delivered value and cash for the day', () => {
  const { db, customerId, store, riderId } = setup();
  const p = product(db, 'RIC-104');
  setStock(db, store.id, p.id, 5);
  const day = orders.ist(Date.now());
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]));
  orders.storeAccept(db, store.id, placed.id);
  orders.storeMarkPacked(db, store.id, placed.id);
  orders.riderAccept(db, riderId, placed.id);
  const row = db.prepare('SELECT pickup_code, delivery_otp, grand_total FROM orders WHERE id = ?').get(placed.id);
  orders.riderPickup(db, riderId, placed.id, row.pickup_code);
  orders.riderStart(db, riderId, placed.id);
  orders.riderDeliver(db, riderId, placed.id, { otp: row.delivery_otp, cashCollected: row.grand_total });

  const report = orders.dailyReport(db, day);
  assert.equal(report.orders, 1);
  assert.equal(report.delivered, 1);
  assert.equal(report.cashCollected, row.grand_total);
});

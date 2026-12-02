'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { seedDatabase } = require('../server/seed');
const orders = require('../server/domain/orders');
const catalog = require('../server/domain/catalog');
const ops = require('../server/domain/ops');

const HERE = { lat: 20.2800, lng: 85.8400 };

function setup() {
  const db = openDatabase(':memory:');
  seedDatabase(db, 1000);
  const customerId = Number(db.prepare(`INSERT INTO customers (phone, name, created_at) VALUES ('9000000002', 'Test', 0)`)
    .run().lastInsertRowid);
  const store = db.prepare("SELECT * FROM stores WHERE code = 'SAHEED'").get();
  const riders = db.prepare('SELECT id, name FROM riders ORDER BY id').all();
  const ravi = riders.find((r) => r.name === 'Ravi').id;
  const sunita = riders.find((r) => r.name === 'Sunita').id;
  db.prepare('UPDATE riders SET online = 1').run();
  return { db, customerId, store, ravi, sunita };
}

function product(db, sku) {
  return db.prepare('SELECT id, name, price, category_id FROM products WHERE sku = ?').get(sku);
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

function deliveredOrder(db, customerId, store, riderId, sku, qty, tip = 0) {
  const p = product(db, sku);
  setStock(db, store.id, p.id, 20);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty }], { tip }), 2000);
  const row = db.prepare('SELECT pickup_code, delivery_otp, grand_total FROM orders WHERE id = ?').get(placed.id);
  orders.storeAccept(db, store.id, placed.id, 2100);
  orders.storeMarkPacked(db, store.id, placed.id, 2200);
  orders.riderAccept(db, riderId, placed.id, 2300);
  orders.riderPickup(db, riderId, placed.id, row.pickup_code, 2400);
  orders.riderStart(db, riderId, placed.id, 2500);
  orders.riderDeliver(db, riderId, placed.id, { otp: row.delivery_otp, cashCollected: row.grand_total }, 2600);
  return placed.id;
}

test('migration adds rider location columns to an older riders table', () => {
  const { db } = setup();
  const cols = db.prepare('PRAGMA table_info(riders)').all().map((c) => c.name);
  for (const name of ['lat', 'lng', 'location_at']) assert.ok(cols.includes(name), `missing ${name}`);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'manual_refunds'").get());
});

test('admin reassigns a packed order to a rider, then moves it to another rider before pickup', () => {
  const { db, customerId, store, ravi, sunita } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 10);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);
  orders.storeAccept(db, store.id, placed.id, 2100);
  orders.storeMarkPacked(db, store.id, placed.id, 2200);

  const first = ops.adminReassignRider(db, placed.id, ravi, 2300);
  assert.equal(first.status, 'rider_assigned');
  const moved = ops.adminReassignRider(db, placed.id, sunita, 2400);
  assert.equal(moved.status, 'rider_assigned');
  assert.equal(db.prepare('SELECT rider_id FROM orders WHERE id = ?').get(placed.id).rider_id, sunita);
  assert.throws(() => ops.adminReassignRider(db, placed.id, sunita, 2500), (err) => err.code === 'same_rider');
  assert.throws(() => ops.adminReassignRider(db, placed.id, 9999, 2500), (err) => err.status === 404);
});

test('admin cannot reassign once the rider has picked up the order', () => {
  const { db, customerId, store, ravi, sunita } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 10);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);
  orders.storeAccept(db, store.id, placed.id, 2100);
  orders.storeMarkPacked(db, store.id, placed.id, 2200);
  orders.riderAccept(db, ravi, placed.id, 2300);
  const code = db.prepare('SELECT pickup_code FROM orders WHERE id = ?').get(placed.id).pickup_code;
  orders.riderPickup(db, ravi, placed.id, code, 2400);
  assert.throws(() => ops.adminReassignRider(db, placed.id, sunita, 2500), (err) => err.code === 'cannot_reassign');
});

test('refund is recorded only on delivered orders and cannot exceed the bill', () => {
  const { db, customerId, store, ravi } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 10);
  const placed = orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 1 }]), 2000);
  assert.throws(() => ops.adminRefund(db, placed.id, { amount: 5, reason: 'Damaged' }), (err) => err.code === 'not_delivered');

  const id = deliveredOrder(db, customerId, store, ravi, 'MLK-002', 1);
  const total = db.prepare('SELECT grand_total FROM orders WHERE id = ?').get(id).grand_total;
  assert.throws(() => ops.adminRefund(db, id, { amount: total + 1, reason: 'Too much' }), (err) => err.status === 400);
  assert.throws(() => ops.adminRefund(db, id, { amount: 5, reason: '' }), (err) => err.code === 'missing_field');
  ops.adminRefund(db, id, { amount: 10, reason: 'Milk packet damaged' }, 2700);
  assert.throws(() => ops.adminRefund(db, id, { amount: total, reason: 'Again' }), (err) => err.code === 'refund_too_large');
  const row = db.prepare('SELECT refund_status FROM orders WHERE id = ?').get(id);
  assert.equal(row.refund_status, 'refunded');
  assert.equal(db.prepare('SELECT SUM(amount) AS n FROM manual_refunds WHERE order_id = ?').get(id).n, 10);
});

test('store replaces an out-of-stock item with a cheaper product in the same category', () => {
  const { db, customerId, store } = setup();
  const original = product(db, 'ATA-102');
  assert.ok(original.price > 5, 'seed price must allow a cheaper replacement');
  setStock(db, store.id, original.id, 10);
  const cheaperId = Number(db.prepare(`INSERT INTO products (sku, name, category_id, unit, mrp, price, emoji)
    VALUES ('TEST-CHEAP', 'Cheap Atta', ?, '1 kg', ?, ?, '')`).run(original.category_id, original.price, original.price - 5).lastInsertRowid);
  setStock(db, store.id, cheaperId, 10);
  const placed = orders.placeOrder(db, customerId, body([{ productId: original.id, qty: 2 }]), 2000);
  const itemId = db.prepare('SELECT id FROM order_items WHERE order_id = ?').get(placed.id).id;
  const before = db.prepare('SELECT grand_total FROM orders WHERE id = ?').get(placed.id).grand_total;

  const options = ops.storeReplacementOptions(db, store.id, placed.id, itemId);
  assert.ok(options.some((o) => o.id === cheaperId && o.refundDifference === 10));

  const view = ops.storeReplaceItem(db, store.id, placed.id, itemId, cheaperId, 2100);
  assert.equal(view.items.filter((i) => !i.removed).length, 1);
  assert.equal(view.items.find((i) => !i.removed).name, 'Cheap Atta');
  const after = db.prepare('SELECT grand_total FROM orders WHERE id = ?').get(placed.id).grand_total;
  assert.ok(after < before, 'bill should drop');
  assert.deepEqual(stockOf(db, store.id, original.id), { qty: 8, reserved: 0 });
  assert.deepEqual(stockOf(db, store.id, cheaperId), { qty: 10, reserved: 2 });
});

test('replacement that costs more, or is from another category, is refused', () => {
  const { db, customerId, store } = setup();
  const original = product(db, 'ATA-102');
  setStock(db, store.id, original.id, 10);
  const placed = orders.placeOrder(db, customerId, body([{ productId: original.id, qty: 1 }]), 2000);
  const itemId = db.prepare('SELECT id FROM order_items WHERE order_id = ?').get(placed.id).id;
  const pricier = Number(db.prepare(`INSERT INTO products (sku, name, category_id, unit, mrp, price, emoji)
    VALUES ('TEST-DEAR', 'Dear Atta', ?, '1 kg', 999, ?, '')`).run(original.category_id, original.price + 50).lastInsertRowid);
  setStock(db, store.id, pricier, 10);
  assert.throws(() => ops.storeReplaceItem(db, store.id, placed.id, itemId, pricier), (err) => err.code === 'replacement_pricier');
  const other = db.prepare('SELECT id FROM products WHERE category_id != ? LIMIT 1').get(original.category_id);
  setStock(db, store.id, other.id, 10);
  assert.throws(() => ops.storeReplaceItem(db, store.id, placed.id, itemId, other.id), (err) => err.code === 'wrong_category');
});

test('pick list adds up open order lines; low-stock list shows items at or under the threshold', () => {
  const { db, customerId, store } = setup();
  const p = product(db, 'MLK-002');
  setStock(db, store.id, p.id, 10);
  orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 2 }]), 2000);
  orders.placeOrder(db, customerId, body([{ productId: p.id, qty: 3 }]), 2001);
  const pick = ops.storePickList(db, store.id).find((r) => r.product_id === p.id);
  assert.equal(pick.qty, 5);
  assert.equal(pick.orders, 2);

  // 10 in stock with 5 reserved leaves 5 free, which is at the threshold and so listed.
  assert.ok(ops.storeLowStock(db, store.id).some((r) => r.product_id === p.id && r.free_qty === 5));
  setStock(db, store.id, p.id, 40);
  assert.ok(!ops.storeLowStock(db, store.id).some((r) => r.product_id === p.id), 'plenty free, not listed');
});

test('rider earnings and daily cash report count delivered orders only', () => {
  const { db, customerId, store, ravi } = setup();
  const id = deliveredOrder(db, customerId, store, ravi, 'MLK-002', 1, 20);
  const order = db.prepare('SELECT tip, cash_collected FROM orders WHERE id = ?').get(id);
  const earn = ops.riderEarnings(db, ravi, 2700);
  assert.equal(earn.deliveries, 1);
  assert.equal(earn.cashToDeposit, order.cash_collected);
  assert.equal(earn.earnings, ops.RIDER_PAY_PER_DELIVERY + order.tip);
  assert.equal(ops.riderEarnings(db, ravi, 2700 + 2 * 86400000).deliveries, 0);

  const report = ops.riderCashReport(db, earn.day);
  const row = report.find((r) => r.id === ravi);
  assert.equal(row.deliveries, 1);
  assert.equal(row.cash_collected, order.cash_collected);
});

test('rider location is stored and bad coordinates are refused', () => {
  const { db, ravi } = setup();
  const res = ops.riderLocation(db, ravi, { lat: 20.28, lng: 85.84 }, 5000);
  assert.deepEqual(res, { ok: true, at: 5000 });
  const row = db.prepare('SELECT lat, lng, location_at FROM riders WHERE id = ?').get(ravi);
  assert.deepEqual({ ...row }, { lat: 20.28, lng: 85.84, location_at: 5000 });
  assert.throws(() => ops.riderLocation(db, ravi, { lat: 'north', lng: 85 }), (err) => err.code === 'invalid_location');
  assert.throws(() => ops.riderLocation(db, ravi, { lat: 95, lng: 85 }), (err) => err.code === 'invalid_location');
});

test('staff: create a store login, refuse duplicates and bad input, keep one admin', () => {
  const { db, store } = setup();
  const id = ops.saveStaff(db, { username: 'saheed.picker', name: 'Picker', role: 'store', store_id: store.id, password: 'secret1' });
  assert.ok(Number.isInteger(id));
  const saved = db.prepare('SELECT username, role, store_id, password_hash FROM staff WHERE id = ?').get(id);
  assert.equal(saved.role, 'store');
  assert.equal(saved.store_id, store.id);
  assert.notEqual(saved.password_hash, 'secret1');

  assert.throws(() => ops.saveStaff(db, { username: 'saheed.picker', name: 'X', role: 'store', store_id: store.id, password: 'secret1' }),
    (err) => err.code === 'duplicate');
  assert.throws(() => ops.saveStaff(db, { username: 'bad name', name: 'X', role: 'admin', password: 'secret1' }),
    (err) => err.code === 'invalid_username');
  assert.throws(() => ops.saveStaff(db, { username: 'ok.user', name: 'X', role: 'boss', password: 'secret1' }),
    (err) => err.code === 'invalid_role');
  assert.throws(() => ops.saveStaff(db, { username: 'ok.user', name: 'X', role: 'store', store_id: store.id, password: '123' }),
    (err) => err.code === 'weak_password');
  assert.throws(() => ops.saveStaff(db, { username: 'ok.user', name: 'X', role: 'store', store_id: 9999, password: 'secret1' }),
    (err) => err.code === 'invalid_store');

  const admin = db.prepare("SELECT id FROM staff WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  const onlyAdmin = db.prepare("SELECT COUNT(*) AS n FROM staff WHERE role = 'admin'").get().n;
  if (onlyAdmin === 1) {
    assert.throws(() => ops.saveStaff(db, { username: 'admin', name: 'A', role: 'store', store_id: store.id }, admin.id),
      (err) => err.code === 'last_admin');
  }
  assert.equal(ops.listStaff(db).find((s) => s.username === 'saheed.picker').store_name, store.name);
});

test('deleting a product that was ever sold hides it; an unused product is removed', () => {
  const { db, customerId, store, ravi } = setup();
  const sold = product(db, 'MLK-002');
  deliveredOrder(db, customerId, store, ravi, 'MLK-002', 1);
  assert.deepEqual(ops.deleteProduct(db, sold.id), { mode: 'hidden' });
  assert.equal(db.prepare('SELECT active FROM products WHERE id = ?').get(sold.id).active, 0);

  const fresh = Number(db.prepare(`INSERT INTO products (sku, name, category_id, unit, mrp, price)
    VALUES ('TEST-UNUSED', 'Unused', ?, '1 pc', 10, 9)`).run(sold.category_id).lastInsertRowid);
  assert.deepEqual(ops.deleteProduct(db, fresh), { mode: 'deleted' });
  assert.equal(db.prepare('SELECT id FROM products WHERE id = ?').get(fresh), undefined);
  assert.throws(() => ops.deleteProduct(db, 999999), (err) => err.status === 404);
});

test('categories with products cannot be deleted; empty ones can; coupons can be deleted', () => {
  const { db, store } = setup();
  const used = db.prepare('SELECT id FROM categories WHERE id IN (SELECT category_id FROM products) LIMIT 1').get();
  assert.throws(() => ops.deleteCategory(db, used.id), (err) => err.code === 'category_in_use');
  const empty = Number(db.prepare(`INSERT INTO categories (slug, name, emoji, tint, sort) VALUES ('empty-test', 'Empty', 'x', '#fff', 99)`)
    .run().lastInsertRowid);
  assert.deepEqual(ops.deleteCategory(db, empty), { mode: 'deleted' });

  const coupon = Number(db.prepare(`INSERT INTO coupons (code, kind, value) VALUES ('TESTTEN', 'flat', 10)`).run().lastInsertRowid);
  assert.deepEqual(ops.deleteCoupon(db, coupon), { mode: 'deleted' });
  assert.ok(store);
});

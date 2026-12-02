'use strict';

// Admin and store/rider operations added for the prototype: reassigning riders, refunds,
// replacing out-of-stock items, low-stock and pick lists, rider earnings and location,
// staff logins, and deletes. Order rules live in orders.js; this module reuses them.

const { tx } = require('../db');
const { computeBill } = require('./pricing');
const { productForStore, text, toInt } = require('./catalog');
const { orderView, ist } = require('./orders');
const { hashPassword } = require('./auth');
const { notFound, badRequest, conflict } = require('./errors');

// Demo rate only: what a rider earns per delivered order, on top of the customer's tip.
const RIDER_PAY_PER_DELIVERY = 30;
// Store picker warns when free stock (qty minus reserved) is at or below this.
const LOW_STOCK_AT = 5;
const STAFF_ROLES = ['admin', 'store', 'rider'];

function dayRange(day) {
  const start = Date.parse(`${day}T00:00:00+05:30`);
  return [start, start + 86400000];
}

function loadOrderRow(db, orderId) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw notFound('Order');
  return order;
}

function assertStoreOwns(order, storeId) {
  if (order.store_id !== storeId) throw notFound('Order');
}

function itemRow(db, orderId, itemId) {
  const item = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(itemId, orderId);
  if (!item) throw notFound('Item');
  return item;
}

// Recalculates the bill from the lines that are still in the order.
function recalcBill(db, order, now) {
  const remaining = db.prepare('SELECT price, qty FROM order_items WHERE order_id = ? AND removed = 0').all(order.id);
  const coupon = order.coupon_code
    ? db.prepare('SELECT * FROM coupons WHERE code = ?').get(order.coupon_code) || null
    : null;
  const bill = computeBill({ lines: remaining.map((r) => ({ price: r.price, qty: r.qty })), coupon, tip: order.tip });
  db.prepare(`UPDATE orders SET items_total = ?, discount = ?, coupon_code = ?, taxable = ?, tax = ?,
    delivery_fee = ?, handling_fee = ?, grand_total = ?, updated_at = ? WHERE id = ?`).run(
    bill.itemsTotal, bill.discount, bill.couponCode, bill.taxable, bill.tax, bill.deliveryFee,
    bill.handlingFee, bill.grandTotal, now, order.id,
  );
  return bill;
}

function logStatus(db, orderId, from, to, actor, note, now) {
  db.prepare(`INSERT INTO order_status_log (order_id, from_status, to_status, actor, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(orderId, from, to, actor, note, now);
}

// ---- Admin: orders ----

// Puts a packed order on a rider, or moves an assigned order to another rider before pickup.
function adminReassignRider(db, orderId, riderId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrderRow(db, orderId);
    const rider = db.prepare('SELECT * FROM riders WHERE id = ?').get(riderId);
    if (!rider) throw notFound('Rider');
    if (order.status === 'packed') {
      db.prepare(`UPDATE orders SET status = 'rider_assigned', rider_id = ?, updated_at = ? WHERE id = ?`)
        .run(riderId, now, orderId);
      logStatus(db, orderId, 'packed', 'rider_assigned', 'admin', `Admin assigned ${rider.name}`, now);
    } else if (order.status === 'rider_assigned') {
      if (order.rider_id === riderId) throw conflict('same_rider', `${rider.name} already has this order`);
      const previous = db.prepare('SELECT name FROM riders WHERE id = ?').get(order.rider_id);
      db.prepare('UPDATE orders SET rider_id = ?, updated_at = ? WHERE id = ?').run(riderId, now, orderId);
      logStatus(db, orderId, 'rider_assigned', 'rider_assigned', 'admin',
        `Reassigned from ${previous ? previous.name : 'nobody'} to ${rider.name}`, now);
    } else {
      throw conflict('cannot_reassign', 'Only packed or assigned orders (before pickup) can get a rider');
    }
    return orderView(db, orderId, { role: 'admin' });
  });
}

// Records money given back to the customer on a delivered order (for example a damaged item).
// Cash on delivery: this is a record for the team, not a payment.
function adminRefund(db, orderId, { amount, reason }, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrderRow(db, orderId);
    if (order.status !== 'delivered') throw conflict('not_delivered', 'Refunds can be recorded on delivered orders');
    const value = toInt(amount, 'Refund amount', { min: 1, max: order.grand_total });
    const already = db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM manual_refunds WHERE order_id = ?').get(orderId).n;
    if (already + value > order.grand_total) {
      throw badRequest('refund_too_large', `Only ₹${order.grand_total - already} can still be refunded on this order`);
    }
    const note = text(reason, 'Reason', { required: true, max: 200 });
    db.prepare('INSERT INTO manual_refunds (order_id, amount, reason, created_at) VALUES (?, ?, ?, ?)').run(orderId, value, note, now);
    db.prepare(`UPDATE orders SET refund_status = 'refunded', updated_at = ? WHERE id = ?`).run(now, orderId);
    logStatus(db, orderId, 'delivered', 'delivered', 'admin', `Refund ₹${value}: ${note}`, now);
    return orderView(db, orderId, { role: 'admin' });
  });
}

// ---- Store picker ----

// Items that are still to be picked, added up across open orders.
function storePickList(db, storeId) {
  return db.prepare(`SELECT i.product_id, i.name, i.unit, SUM(i.qty) AS qty, COUNT(DISTINCT o.id) AS orders
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.store_id = ? AND o.status IN ('placed', 'packing') AND i.removed = 0
    GROUP BY i.product_id ORDER BY i.name`).all(storeId);
}

function storeLowStock(db, storeId, threshold = LOW_STOCK_AT) {
  return db.prepare(`SELECT p.id AS product_id, p.sku, p.name, p.unit, s.qty, s.reserved,
      (s.qty - s.reserved) AS free_qty
    FROM store_stock s JOIN products p ON p.id = s.product_id
    WHERE s.store_id = ? AND p.active = 1 AND (s.qty - s.reserved) <= ?
    ORDER BY free_qty, p.name`).all(storeId, threshold);
}

// Products the picker can swap in for an out-of-stock line: same category, same or lower price, in stock.
function storeReplacementOptions(db, storeId, orderId, itemId) {
  const order = loadOrderRow(db, orderId);
  assertStoreOwns(order, storeId);
  const item = itemRow(db, orderId, itemId);
  if (item.removed) throw conflict('already_removed', 'This item is already removed');
  const original = db.prepare('SELECT category_id FROM products WHERE id = ?').get(item.product_id);
  if (!original) return [];
  return db.prepare(`SELECT p.id, p.name, p.unit, p.price, p.emoji, (s.qty - s.reserved) AS free_qty
    FROM products p JOIN store_stock s ON s.product_id = p.id AND s.store_id = ?
    WHERE p.active = 1 AND p.category_id = ? AND p.id != ? AND p.price <= ? AND (s.qty - s.reserved) >= ?
      AND p.id NOT IN (SELECT product_id FROM order_items WHERE order_id = ? AND removed = 0)
    ORDER BY p.price, p.name`).all(storeId, original.category_id, item.product_id, item.price, item.qty, orderId)
    .map((p) => ({ ...p, refundDifference: (item.price - p.price) * item.qty }));
}

// Swaps an out-of-stock line for a cheaper or same-price product. The bill drops by the difference.
function storeReplaceItem(db, storeId, orderId, itemId, productId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrderRow(db, orderId);
    assertStoreOwns(order, storeId);
    if (!['placed', 'packing'].includes(order.status)) {
      throw conflict('cannot_edit', 'Items can only be replaced before the order is packed');
    }
    const item = itemRow(db, orderId, itemId);
    if (item.removed) throw conflict('already_removed', 'This item is already removed');
    const original = db.prepare('SELECT category_id FROM products WHERE id = ?').get(item.product_id);
    const repl = productForStore(db, storeId, toInt(productId, 'Replacement', { min: 1, max: 1e9 }));
    if (!repl) throw badRequest('replacement_unavailable', 'That product is not sold at this store');
    if (repl.id === item.product_id) throw badRequest('same_product', 'Pick a different product');
    if (!original || repl.category_id !== original.category_id) {
      throw badRequest('wrong_category', 'Pick a product from the same category');
    }
    if (repl.price > item.price) {
      throw badRequest('replacement_pricier', 'A replacement must cost the same or less, so the customer never pays more');
    }
    if (repl.free_qty < item.qty) throw conflict('replacement_low_stock', 'Not enough of that product in stock');
    const dup = db.prepare('SELECT id FROM order_items WHERE order_id = ? AND product_id = ? AND removed = 0').get(orderId, repl.id);
    if (dup) throw conflict('already_in_order', 'That product is already in this order');

    const difference = (item.price - repl.price) * item.qty;
    db.prepare("UPDATE order_items SET removed = 1, remove_reason = 'out_of_stock' WHERE id = ?").run(itemId);
    db.prepare('UPDATE store_stock SET qty = qty - ?, reserved = reserved - ? WHERE store_id = ? AND product_id = ?')
      .run(item.qty, item.qty, storeId, item.product_id);
    db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
      VALUES (?, ?, ?, ?, 'missing_at_pick', ?, ?)`).run(storeId, item.product_id, -item.qty, -item.qty, orderId, now);

    db.prepare('INSERT INTO order_items (order_id, product_id, name, unit, price, qty) VALUES (?, ?, ?, ?, ?, ?)')
      .run(orderId, repl.id, repl.name, repl.unit, repl.price, item.qty);
    db.prepare('UPDATE store_stock SET reserved = reserved + ? WHERE store_id = ? AND product_id = ?')
      .run(item.qty, storeId, repl.id);
    db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
      VALUES (?, ?, 0, ?, 'reserve', ?, ?)`).run(storeId, repl.id, item.qty, orderId, now);

    recalcBill(db, order, now);
    logStatus(db, orderId, order.status, order.status, 'store',
      `Replaced ${item.name} with ${repl.name} (out of stock), ₹${difference} less on the bill`, now);
    return orderView(db, orderId, { role: 'store' });
  });
}

// ---- Rider ----

function riderEarnings(db, riderId, now = Date.now()) {
  const day = ist(now);
  const [start, end] = dayRange(day);
  const row = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(cash_collected), 0) AS cash,
      COALESCE(SUM(tip), 0) AS tips FROM orders
    WHERE rider_id = ? AND status = 'delivered' AND updated_at >= ? AND updated_at < ?`).get(riderId, start, end);
  return {
    day,
    deliveries: row.n,
    payPerDelivery: RIDER_PAY_PER_DELIVERY,
    tips: row.tips,
    earnings: row.n * RIDER_PAY_PER_DELIVERY + row.tips,
    cashToDeposit: row.cash,
  };
}

function riderLocation(db, riderId, body, now = Date.now()) {
  const lat = Number(body?.lat);
  const lng = Number(body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw badRequest('invalid_location', 'Location could not be read. Try again outside.');
  }
  db.prepare('UPDATE riders SET lat = ?, lng = ?, location_at = ? WHERE id = ?').run(lat, lng, now, riderId);
  return { ok: true, at: now };
}

// ---- Admin: reports, staff, deletes ----

// Per rider: deliveries, cash collected and earnings for one day (IST).
function riderCashReport(db, day) {
  const [start, end] = dayRange(day);
  return db.prepare(`SELECT r.id, r.name, COUNT(o.id) AS deliveries,
      COALESCE(SUM(o.cash_collected), 0) AS cash_collected, COALESCE(SUM(o.tip), 0) AS tips
    FROM riders r LEFT JOIN orders o ON o.rider_id = r.id AND o.status = 'delivered'
      AND o.updated_at >= ? AND o.updated_at < ?
    GROUP BY r.id ORDER BY r.id`).all(start, end)
    .map((r) => ({ ...r, earnings: r.deliveries * RIDER_PAY_PER_DELIVERY + r.tips }));
}

function listStaff(db) {
  return db.prepare(`SELECT s.id, s.username, s.name, s.role, s.store_id, s.rider_id,
      st.name AS store_name, r.name AS rider_name
    FROM staff s LEFT JOIN stores st ON st.id = s.store_id LEFT JOIN riders r ON r.id = s.rider_id
    ORDER BY s.role, s.username`).all();
}

function saveStaff(db, input, id) {
  const username = String(input?.username ?? '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    throw badRequest('invalid_username', 'Username: 3 to 30 letters, digits, dot, dash or underscore');
  }
  const name = text(input?.name, 'Name', { required: true, max: 60 });
  const role = String(input?.role || '');
  if (!STAFF_ROLES.includes(role)) throw badRequest('invalid_role', 'Pick admin, store or rider');
  const existing = id ? db.prepare('SELECT * FROM staff WHERE id = ?').get(id) : null;
  if (id && !existing) throw notFound('Staff');

  const storeId = role === 'store' ? Number(input.store_id) : null;
  if (role === 'store' && !db.prepare('SELECT id FROM stores WHERE id = ?').get(storeId)) {
    throw badRequest('invalid_store', 'Pick the store for this login');
  }
  const riderId = role === 'rider' ? Number(input.rider_id) : null;
  if (role === 'rider' && !db.prepare('SELECT id FROM riders WHERE id = ?').get(riderId)) {
    throw badRequest('invalid_rider', 'Pick the rider profile for this login');
  }
  const password = input?.password ? String(input.password) : '';
  if ((!existing || password) && password.length < 6) {
    throw badRequest('weak_password', 'Password must be at least 6 characters');
  }
  const clash = db.prepare('SELECT id FROM staff WHERE username = ? AND id != ?').get(username, id || 0);
  if (clash) throw conflict('duplicate', 'That username is already taken');
  if (existing && existing.role === 'admin' && role !== 'admin') {
    const admins = db.prepare("SELECT COUNT(*) AS n FROM staff WHERE role = 'admin'").get().n;
    if (admins <= 1) throw conflict('last_admin', 'Keep at least one admin login');
  }

  return tx(db, () => {
    if (existing) {
      db.prepare('UPDATE staff SET username = ?, name = ?, role = ?, store_id = ?, rider_id = ? WHERE id = ?')
        .run(username, name, role, storeId, riderId, id);
      if (password) db.prepare('UPDATE staff SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
      if (existing.role !== role) db.prepare('DELETE FROM sessions WHERE role = ? AND subject_id = ?').run(existing.role, id);
      return id;
    }
    const res = db.prepare(`INSERT INTO staff (username, password_hash, role, name, store_id, rider_id)
      VALUES (?, ?, ?, ?, ?, ?)`).run(username, hashPassword(password), role, name, storeId, riderId);
    return Number(res.lastInsertRowid);
  });
}

// Products already sold cannot be erased (order history needs them), so they are hidden instead.
function deleteProduct(db, id) {
  if (!db.prepare('SELECT id FROM products WHERE id = ?').get(id)) throw notFound('Product');
  return tx(db, () => {
    const used = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE product_id = ?').get(id).n;
    if (used > 0) {
      db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
      return { mode: 'hidden' };
    }
    db.prepare('DELETE FROM store_stock WHERE product_id = ?').run(id);
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
    return { mode: 'deleted' };
  });
}

function deleteCategory(db, id) {
  if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(id)) throw notFound('Category');
  const products = db.prepare('SELECT COUNT(*) AS n FROM products WHERE category_id = ?').get(id).n;
  if (products > 0) throw conflict('category_in_use', 'Move or delete its products first, or hide the category instead');
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  return { mode: 'deleted' };
}

function deleteCoupon(db, id) {
  if (!db.prepare('SELECT id FROM coupons WHERE id = ?').get(id)) throw notFound('Coupon');
  db.prepare('DELETE FROM coupons WHERE id = ?').run(id);
  return { mode: 'deleted' };
}

module.exports = {
  RIDER_PAY_PER_DELIVERY,
  LOW_STOCK_AT,
  STAFF_ROLES,
  adminReassignRider,
  adminRefund,
  storePickList,
  storeLowStock,
  storeReplacementOptions,
  storeReplaceItem,
  riderEarnings,
  riderLocation,
  riderCashReport,
  listStaff,
  saveStaff,
  deleteProduct,
  deleteCategory,
  deleteCoupon,
};

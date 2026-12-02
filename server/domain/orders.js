'use strict';

const crypto = require('node:crypto');
const { tx } = require('../db');
const { computeBill } = require('./pricing');
const { nearestStore } = require('./geo');
const { productForStore, text, toInt } = require('./catalog');
const {
  findTransition,
  nextStatuses,
  STATUS_LABELS,
  TRACK_STEPS,
  trackStepIndex,
  ACTIVE_STATUSES,
} = require('./stateMachine');
const { notFound, badRequest, conflict, forbidden } = require('./errors');
const ledger = require('./payments/ledger');
const cash = require('./cash');
const dispatch = require('./dispatch');
const { policyFromEnv } = require('./policy');

const MAX_QTY_PER_LINE = 10;
const MAX_LINES = 30;
const BASE_ETA_MIN = 10;
const PAYMENT_METHODS = ['cod', 'online'];
const DEFAULT_CANCEL_REASON = { customer: 'customer_cancelled', store: 'store_cancelled', admin: 'admin_cancelled' };

function fourDigitCode() {
  return String(crypto.randomInt(1000, 10000));
}

function ist(ms) {
  return new Date(ms + 19800000).toISOString().slice(0, 10);
}

function offerMs() {
  return policyFromEnv().RIDER_OFFER_SEC * 1000;
}

function parseLocation(body) {
  const lat = Number(body?.lat);
  const lng = Number(body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw badRequest('invalid_location', 'Pick a delivery area first');
  }
  return { lat, lng };
}

function locate(db, point) {
  const stores = db.prepare('SELECT * FROM stores WHERE active = 1').all();
  return nearestStore(stores, point);
}

function etaFor(db, storeId) {
  const queue = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE store_id = ? AND status IN ('placed', 'packing')`)
    .get(storeId).n;
  return Math.min(25, BASE_ETA_MIN + Math.floor(queue / 3));
}

function normaliseItems(raw) {
  if (!Array.isArray(raw)) throw badRequest('invalid_items', 'Cart items are missing');
  const merged = new Map();
  for (const entry of raw.slice(0, MAX_LINES)) {
    const productId = toInt(entry?.productId, 'Product', { min: 1, max: 1e9 });
    const qty = toInt(entry?.qty, 'Quantity', { min: 1, max: MAX_QTY_PER_LINE });
    merged.set(productId, (merged.get(productId) || 0) + qty);
  }
  return [...merged].map(([productId, qty]) => ({ productId, qty: Math.min(qty, MAX_QTY_PER_LINE) }));
}

function loadCoupon(db, code) {
  if (!code) return null;
  return db.prepare('SELECT * FROM coupons WHERE code = ?').get(String(code).trim().toUpperCase()) || null;
}

// Works out what the cart costs at the store that serves this location.
// Nothing is reserved here; placeOrder re-checks stock inside its transaction.
function quoteCart(db, { items, lat, lng, couponCode, tip }) {
  const point = parseLocation({ lat, lng });
  const loc = locate(db, point);
  const cleanItems = normaliseItems(items || []);
  const base = { serviceable: loc.serviceable, distanceKm: loc.distanceKm, store: null };
  if (!loc.store) return { ...base, lines: [], bill: null, coupon: null, etaMin: null };
  base.store = { id: loc.store.id, name: loc.store.name, colony: loc.store.colony };
  if (!loc.serviceable) return { ...base, lines: [], bill: null, coupon: null, etaMin: null };

  const lines = cleanItems.map((item) => {
    const p = productForStore(db, loc.store.id, item.productId);
    if (!p) {
      return { productId: item.productId, name: 'Item no longer sold', unit: '', price: 0, mrp: 0,
        qty: item.qty, available: false, availableQty: 0, reason: 'not_found', emoji: '' };
    }
    const free = Math.max(0, p.free_qty || 0);
    const available = free >= item.qty;
    let reason = null;
    if (!available) reason = free > 0 ? 'low_stock' : 'out_of_stock';
    return {
      productId: p.id,
      name: p.name,
      unit: p.unit,
      emoji: p.emoji,
      price: p.price,
      mrp: p.mrp,
      qty: item.qty,
      available,
      availableQty: Math.min(free, item.qty),
      reason,
    };
  });

  const code = couponCode ? String(couponCode).trim().toUpperCase() : null;
  const couponRow = loadCoupon(db, code);
  const billLines = lines.filter((l) => l.available).map((l) => ({ price: l.price, qty: l.qty }));
  const bill = computeBill({ lines: billLines, coupon: couponRow, tip });
  let couponMessage = bill.couponMessage;
  if (code && !couponRow) couponMessage = `${code} is not a valid coupon code`;
  const couponValid = Boolean(code && couponRow && bill.couponCode);
  return {
    ...base,
    lines,
    bill: { ...bill, couponMessage },
    coupon: code ? { code, valid: couponValid, message: couponMessage } : null,
    etaMin: etaFor(db, loc.store.id),
  };
}

function reserveStock(db, storeId, productId, qty, orderId, now) {
  db.prepare('UPDATE store_stock SET reserved = reserved + ? WHERE store_id = ? AND product_id = ?')
    .run(qty, storeId, productId);
  db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
    VALUES (?, ?, 0, ?, 'reserve', ?, ?)`).run(storeId, productId, qty, orderId, now);
}

// ctx.gateway is the payment gateway (see server/domain/payments). Without one only cash on delivery works.
function placeOrder(db, customerId, body, now = Date.now(), ctx = {}) {
  const address = body?.address || {};
  const label = text(address.label, 'Address label', { max: 30 }) || 'Home';
  const line = text(address.line, 'Address', { required: true, max: 200 });
  const area = text(address.area, 'Area', { required: true, max: 80 });
  const point = parseLocation(address.location || body?.location || body);
  const couponCode = body?.couponCode ? String(body.couponCode).trim().toUpperCase() : null;
  const tip = toInt(body?.tip ?? 0, 'Tip', { min: 0, max: 500 });
  const paymentMethod = body?.paymentMethod === undefined ? 'cod' : String(body.paymentMethod);
  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    throw badRequest('invalid_payment_method', 'Choose cash on delivery or online payment');
  }
  if (paymentMethod === 'online' && !ctx.gateway) {
    throw conflict('online_unavailable', 'Online payment is not available right now. Choose cash on delivery.');
  }

  const quote = quoteCart(db, { items: body?.items, lat: point.lat, lng: point.lng, couponCode, tip });
  if (!quote.serviceable || !quote.store) {
    throw conflict('not_serviceable', 'We do not deliver to this area yet');
  }
  if (quote.lines.length === 0) throw badRequest('empty_cart', 'Your cart is empty');
  const unavailable = quote.lines.filter((l) => !l.available);
  if (unavailable.length) {
    throw conflict('items_unavailable', 'Some items are not available right now', unavailable.map((l) => ({
      productId: l.productId, name: l.name, reason: l.reason, availableQty: l.availableQty,
    })));
  }
  if (couponCode && !quote.coupon?.valid) {
    throw badRequest('coupon_invalid', quote.coupon?.message || 'Coupon is not valid');
  }

  return tx(db, () => {
    for (const line of quote.lines) {
      const fresh = productForStore(db, quote.store.id, line.productId);
      if (!fresh || fresh.free_qty < line.qty) {
        throw conflict('items_unavailable', 'Stock changed while you were checking out. Please review your cart.', [
          { productId: line.productId, name: line.name, reason: 'out_of_stock', availableQty: Math.max(0, fresh?.free_qty || 0) },
        ]);
      }
    }
    const bill = quote.bill;
    const paymentStatus = paymentMethod === 'online' ? 'pending' : 'not_required';
    const res = db.prepare(`INSERT INTO orders (customer_id, store_id, status, payment_method, payment_status, address_label,
      address_line, area, lat, lng, items_total, discount, coupon_code, taxable, tax, delivery_fee, handling_fee,
      tip, grand_total, pickup_code, delivery_otp, eta_min, created_at, updated_at)
      VALUES (?, ?, 'placed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      customerId, quote.store.id, paymentMethod, paymentStatus, label, line, area, point.lat, point.lng,
      bill.itemsTotal, bill.discount, bill.couponCode, bill.taxable, bill.tax, bill.deliveryFee,
      bill.handlingFee, bill.tip, bill.grandTotal, fourDigitCode(), fourDigitCode(), quote.etaMin, now, now,
    );
    const orderId = Number(res.lastInsertRowid);
    db.prepare('UPDATE orders SET order_no = ? WHERE id = ?').run(`JH${String(orderId).padStart(6, '0')}`, orderId);
    for (const line of quote.lines) {
      db.prepare(`INSERT INTO order_items (order_id, product_id, name, unit, price, qty) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(orderId, line.productId, line.name, line.unit, line.price, line.qty);
      reserveStock(db, quote.store.id, line.productId, line.qty, orderId, now);
    }
    if (paymentMethod === 'online') {
      ledger.createPaymentRecord(db, ctx.gateway, { orderId, amount: bill.grandTotal, reference: `JH${orderId}`, now });
    }
    const note = paymentMethod === 'online' ? 'Order placed (online payment pending)' : 'Order placed (cash on delivery)';
    db.prepare(`INSERT INTO order_status_log (order_id, from_status, to_status, actor, note, created_at)
      VALUES (?, NULL, 'placed', 'customer', ?, ?)`).run(orderId, note, now);
    return orderView(db, orderId, { role: 'customer', id: customerId });
  });
}

// Refund rules for a cancelled order:
// - money already captured is queued for refund in full (status 'pending' until the gateway confirms);
// - cash on delivery with nothing collected: 'not_required';
// - online order that was never paid: 'none'.
function refundOnCancel(db, order, reason, now) {
  if (order.amount_paid - order.refund_amount > 0) {
    ledger.queueRefund(db, order.id, { amount: order.amount_paid, reason, now });
    return 'pending';
  }
  return order.payment_method === 'cod' ? 'not_required' : 'none';
}

// Inside a transaction: applies the status change and its stock, refund and offer effects.
function applyTransition(db, order, to, { actor, note = '', cancelReason = null, riderId = null }, now) {
  const transition = findTransition(order.status, to, actor);
  if (!transition) {
    throw conflict('invalid_transition', `Cannot move from ${STATUS_LABELS[order.status]} to ${STATUS_LABELS[to]} as ${actor}`);
  }
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? AND removed = 0').all(order.id);
  if (to === 'packed' && order.status === 'packing') {
    // Picked from the shelf: on-hand stock leaves and the reservation is cleared.
    for (const it of items) {
      db.prepare('UPDATE store_stock SET qty = qty - ?, reserved = reserved - ? WHERE store_id = ? AND product_id = ?')
        .run(it.qty, it.qty, order.store_id, it.product_id);
      db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
        VALUES (?, ?, ?, ?, 'pick', ?, ?)`).run(order.store_id, it.product_id, -it.qty, -it.qty, order.id, now);
    }
  }
  if (to === 'cancelled') {
    const reserved = order.status === 'placed' || order.status === 'packing';
    for (const it of items) {
      if (reserved) {
        db.prepare('UPDATE store_stock SET reserved = reserved - ? WHERE store_id = ? AND product_id = ?')
          .run(it.qty, order.store_id, it.product_id);
        db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
          VALUES (?, ?, 0, ?, 'release', ?, ?)`).run(order.store_id, it.product_id, -it.qty, order.id, now);
      } else {
        // Already packed: the goods go back on the shelf.
        db.prepare('UPDATE store_stock SET qty = qty + ? WHERE store_id = ? AND product_id = ?')
          .run(it.qty, order.store_id, it.product_id);
        db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
          VALUES (?, ?, ?, 0, 'restock_cancel', ?, ?)`).run(order.store_id, it.product_id, it.qty, order.id, now);
      }
    }
    const reason = cancelReason || DEFAULT_CANCEL_REASON[actor] || 'admin_cancelled';
    const refundStatus = refundOnCancel(db, order, reason, now);
    // An online order whose payment never arrived in time: the payment is now marked failed.
    const paymentStatus = order.payment_status === 'pending' && reason === 'payment_failed' ? 'failed' : order.payment_status;
    db.prepare(`UPDATE orders SET status = 'cancelled', cancel_reason = ?, refund_status = ?, payment_status = ?,
      offer_rider_id = NULL, offer_expires_at = NULL, updated_at = ? WHERE id = ?`)
      .run(reason, refundStatus, paymentStatus, now, order.id);
  } else {
    const riderClause = to === 'packed' && order.status === 'rider_assigned' ? ', rider_id = NULL' : '';
    const riderSet = riderId ? ', rider_id = ?' : '';
    const params = [to, now];
    if (riderId) params.push(riderId);
    params.push(order.id);
    db.prepare(`UPDATE orders SET status = ?, updated_at = ?${riderSet}${riderClause},
      offer_rider_id = NULL, offer_expires_at = NULL WHERE id = ?`).run(...params);
  }
  db.prepare(`INSERT INTO order_status_log (order_id, from_status, to_status, actor, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(order.id, order.status, to, actor, note, now);
}

function loadOrder(db, orderId) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw notFound('Order');
  return order;
}

function transitionOrder(db, orderId, to, ctx, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrder(db, orderId);
    applyTransition(db, order, to, { ...ctx }, now);
    if (to === 'packed') dispatch.offerNextRider(db, orderId, now, offerMs());
    return orderView(db, orderId, { role: ctx.actor === 'customer' ? 'customer' : ctx.actor, id: ctx.actorId });
  });
}

function assertStoreOwns(order, storeId) {
  if (order.store_id !== storeId) throw notFound('Order');
}

function storeAccept(db, storeId, orderId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrder(db, orderId);
    assertStoreOwns(order, storeId);
    applyTransition(db, order, 'packing', { actor: 'store', note: 'Store accepted the order' }, now);
    return orderView(db, orderId, { role: 'store' });
  });
}

function storeMarkPacked(db, storeId, orderId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrder(db, orderId);
    assertStoreOwns(order, storeId);
    const live = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND removed = 0').get(orderId).n;
    if (live === 0) throw conflict('empty_order', 'No items left in this order');
    applyTransition(db, order, 'packed', { actor: 'store', note: 'Packed and ready for pickup' }, now);
    dispatch.offerNextRider(db, orderId, now, offerMs());
    return orderView(db, orderId, { role: 'store' });
  });
}

function storeCancel(db, storeId, orderId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrder(db, orderId);
    assertStoreOwns(order, storeId);
    applyTransition(db, order, 'cancelled', {
      actor: 'store', cancelReason: 'store_cancelled', note: 'Store could not fulfil the order',
    }, now);
    return orderView(db, orderId, { role: 'store' });
  });
}

// Picker marks one item as out of stock: the item leaves the order and the bill is recalculated.
function storeRemoveItem(db, storeId, orderId, itemId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrder(db, orderId);
    assertStoreOwns(order, storeId);
    if (!['placed', 'packing'].includes(order.status)) {
      throw conflict('cannot_edit', 'Items can only be removed before the order is packed');
    }
    const item = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(itemId, orderId);
    if (!item) throw notFound('Item');
    if (item.removed) throw conflict('already_removed', 'This item is already removed');

    db.prepare("UPDATE order_items SET removed = 1, remove_reason = 'out_of_stock' WHERE id = ?").run(itemId);
    db.prepare('UPDATE store_stock SET qty = qty - ?, reserved = reserved - ? WHERE store_id = ? AND product_id = ?')
      .run(item.qty, item.qty, storeId, item.product_id);
    db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
      VALUES (?, ?, ?, ?, 'missing_at_pick', ?, ?)`).run(storeId, item.product_id, -item.qty, -item.qty, orderId, now);

    const remaining = db.prepare('SELECT * FROM order_items WHERE order_id = ? AND removed = 0').all(orderId);
    const note = `Removed ${item.name} (out of stock)`;
    if (remaining.length === 0) {
      applyTransition(db, order, 'cancelled', { actor: 'store', cancelReason: 'out_of_stock', note }, now);
      return orderView(db, orderId, { role: 'store' });
    }
    const coupon = loadCoupon(db, order.coupon_code);
    const bill = computeBill({
      lines: remaining.map((r) => ({ price: r.price, qty: r.qty })),
      coupon,
      tip: order.tip,
    });
    db.prepare(`UPDATE orders SET items_total = ?, discount = ?, coupon_code = ?, taxable = ?, tax = ?,
      delivery_fee = ?, handling_fee = ?, grand_total = ?, updated_at = ? WHERE id = ?`).run(
      bill.itemsTotal, bill.discount, bill.couponCode, bill.taxable, bill.tax, bill.deliveryFee,
      bill.handlingFee, bill.grandTotal, now, orderId,
    );
    db.prepare(`INSERT INTO order_status_log (order_id, from_status, to_status, actor, note, created_at)
      VALUES (?, ?, ?, 'store', ?, ?)`).run(orderId, order.status, order.status, note, now);
    return orderView(db, orderId, { role: 'store' });
  });
}

function customerCancel(db, customerId, orderId, now = Date.now()) {
  return tx(db, () => {
    const order = loadOrder(db, orderId);
    if (order.customer_id !== customerId) throw notFound('Order');
    applyTransition(db, order, 'cancelled', {
      actor: 'customer', cancelReason: 'customer_cancelled', note: 'Cancelled by customer',
    }, now);
    return orderView(db, orderId, { role: 'customer', id: customerId });
  });
}

function riderRow(db, riderId) {
  const rider = db.prepare('SELECT * FROM riders WHERE id = ?').get(riderId);
  if (!rider) throw notFound('Rider');
  return rider;
}

function setRiderOnline(db, riderId, online) {
  riderRow(db, riderId);
  db.prepare('UPDATE riders SET online = ? WHERE id = ?').run(online ? 1 : 0, riderId);
  return { online: Boolean(online) };
}

function riderAccept(db, riderId, orderId, now = Date.now()) {
  return tx(db, () => {
    const rider = riderRow(db, riderId);
    if (!rider.online) throw conflict('rider_offline', 'Go online first to accept orders');
    const busy = db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE rider_id = ?
      AND status IN ('rider_assigned', 'picked_up', 'on_the_way')`).get(riderId).n;
    if (busy > 0) throw conflict('rider_busy', 'Finish your current delivery first');
    const order = loadOrder(db, orderId);
    if (order.status !== 'packed' || order.rider_id) {
      throw conflict('already_taken', 'This order is already taken or not ready');
    }
    if (dispatch.offeredToOther(order, riderId, now)) {
      throw conflict('offered_elsewhere', 'This order is being offered to another rider right now');
    }
    applyTransition(db, order, 'rider_assigned', { actor: 'rider', note: `${rider.name} accepted`, riderId }, now);
    return orderView(db, orderId, { role: 'rider', id: riderId });
  });
}

function ownOrder(db, riderId, orderId) {
  const order = loadOrder(db, orderId);
  if (order.rider_id !== riderId) throw forbidden('This order is not assigned to you');
  return order;
}

function riderDrop(db, riderId, orderId, now = Date.now()) {
  return tx(db, () => {
    const order = ownOrder(db, riderId, orderId);
    dispatch.markTried(db, orderId, riderId);
    applyTransition(db, order, 'packed', { actor: 'rider', note: 'Rider dropped the order' }, now);
    dispatch.offerNextRider(db, orderId, now, offerMs());
    return orderView(db, orderId, { role: 'rider', id: riderId });
  });
}

function riderPickup(db, riderId, orderId, code, now = Date.now()) {
  return tx(db, () => {
    const order = ownOrder(db, riderId, orderId);
    if (String(code || '').trim() !== order.pickup_code) {
      throw badRequest('wrong_pickup_code', 'Pickup code does not match. Ask the store for the code on their screen.');
    }
    applyTransition(db, order, 'picked_up', { actor: 'rider', note: 'Picked up from store' }, now);
    return orderView(db, orderId, { role: 'rider', id: riderId });
  });
}

function riderStart(db, riderId, orderId, now = Date.now()) {
  return tx(db, () => {
    const order = ownOrder(db, riderId, orderId);
    applyTransition(db, order, 'on_the_way', { actor: 'rider', note: 'Out for delivery' }, now);
    return orderView(db, orderId, { role: 'rider', id: riderId });
  });
}

function riderDeliver(db, riderId, orderId, { otp, cashCollected }, now = Date.now()) {
  return tx(db, () => {
    const order = ownOrder(db, riderId, orderId);
    if (String(otp || '').trim() !== order.delivery_otp) {
      throw badRequest('wrong_otp', 'Delivery code does not match. Ask the customer for the code in their app.');
    }
    const isCod = order.payment_method === 'cod';
    const cash_ = Number(cashCollected);
    const expected = isCod ? order.grand_total : 0;
    if (!Number.isInteger(cash_) || cash_ !== expected) {
      throw badRequest('cash_mismatch', isCod
        ? `Collect exactly ₹${order.grand_total} in cash and enter the same amount`
        : 'This order is paid online, so no cash is collected. Enter 0.');
    }
    applyTransition(db, order, 'delivered', { actor: 'rider', note: `Delivered, cash ₹${cash_} collected` }, now);
    db.prepare('UPDATE orders SET cash_collected = ? WHERE id = ?').run(cash_, orderId);
    if (isCod) cash.recordCollected(db, { riderId, orderId, amount: cash_, now });
    return orderView(db, orderId, { role: 'rider', id: riderId });
  });
}

function orderView(db, orderId, viewer) {
  const o = db.prepare(`SELECT o.*, s.name AS store_name, s.colony AS store_colony, r.name AS rider_name
    FROM orders o JOIN stores s ON s.id = o.store_id LEFT JOIN riders r ON r.id = o.rider_id WHERE o.id = ?`)
    .get(orderId);
  if (!o) throw notFound('Order');
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
  const log = db.prepare('SELECT from_status, to_status, actor, note, created_at FROM order_status_log WHERE order_id = ? ORDER BY id')
    .all(orderId);
  const role = viewer?.role;
  const step = trackStepIndex(o.status);
  const view = {
    id: o.id,
    orderNo: o.order_no,
    status: o.status,
    statusLabel: STATUS_LABELS[o.status],
    cancelReason: o.cancel_reason,
    refundStatus: o.refund_status,
    paymentMethod: o.payment_method,
    paymentStatus: o.payment_status,
    amountPaid: o.amount_paid,
    refundAmount: o.refund_amount,
    store: { id: o.store_id, name: o.store_name, colony: o.store_colony },
    address: { label: o.address_label, line: o.address_line, area: o.area },
    items: items.map((i) => ({ id: i.id, productId: i.product_id, name: i.name, unit: i.unit, price: i.price, qty: i.qty,
      removed: Boolean(i.removed), removeReason: i.remove_reason })),
    bill: {
      itemsTotal: o.items_total,
      discount: o.discount,
      couponCode: o.coupon_code,
      taxable: o.taxable,
      tax: o.tax,
      deliveryFee: o.delivery_fee,
      handlingFee: o.handling_fee,
      tip: o.tip,
      grandTotal: o.grand_total,
    },
    cashCollected: o.cash_collected,
    etaMin: o.eta_min,
    rider: o.rider_id ? { name: o.rider_name } : null,
    trackSteps: TRACK_STEPS.map((s, idx) => ({ key: s.key, label: s.label, done: step >= 0 && idx <= step })),
    statusLog: log.map((l) => ({ from: l.from_status, to: l.to_status, actor: l.actor, note: l.note, at: l.created_at,
      label: STATUS_LABELS[l.to_status] })),
    createdAt: o.created_at,
    updatedAt: o.updated_at,
    nextStatuses: role && role !== 'customer' ? nextStatuses(o.status, role) : [],
  };
  if (role === 'customer' && viewer.id === o.customer_id && ['picked_up', 'on_the_way'].includes(o.status)) {
    view.deliveryOtp = o.delivery_otp;
  }
  if (role === 'store' || role === 'admin') {
    view.pickupCode = ['packed', 'rider_assigned'].includes(o.status) ? o.pickup_code : null;
  }
  if (role === 'admin') {
    view.deliveryOtp = o.delivery_otp;
    view.customerId = o.customer_id;
    view.offerRiderId = o.offer_rider_id;
  }
  return view;
}

function getOrderForCustomer(db, customerId, orderId) {
  const order = loadOrder(db, orderId);
  if (order.customer_id !== customerId) throw notFound('Order');
  return orderView(db, orderId, { role: 'customer', id: customerId });
}

function listCustomerOrders(db, customerId) {
  return db.prepare(`SELECT o.id, o.order_no, o.status, o.grand_total, o.created_at, s.name AS store_name,
      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id AND i.removed = 0) AS item_count
    FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.customer_id = ? ORDER BY o.created_at DESC LIMIT 50`)
    .all(customerId).map((o) => ({ ...o, statusLabel: STATUS_LABELS[o.status] }));
}

// Reorder: what can be bought again at the customer's current location.
function reorderPlan(db, customerId, orderId, body) {
  const order = loadOrder(db, orderId);
  if (order.customer_id !== customerId) throw notFound('Order');
  const items = db.prepare('SELECT product_id, name, qty FROM order_items WHERE order_id = ? AND removed = 0').all(orderId);
  const quote = quoteCart(db, {
    items: items.map((i) => ({ productId: i.product_id, qty: i.qty })),
    lat: body?.lat, lng: body?.lng,
  });
  const available = quote.lines.filter((l) => l.available).map((l) => ({ productId: l.productId, qty: l.qty, name: l.name }));
  const unavailable = quote.lines.filter((l) => !l.available).map((l) => ({ productId: l.productId, name: l.name }));
  return { serviceable: quote.serviceable, available, unavailable };
}

function dailyReport(db, date) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : ist(Date.now());
  const start = Date.parse(`${day}T00:00:00+05:30`);
  const end = start + 86400000;
  const range = [start, end];
  const counts = db.prepare(`SELECT status, COUNT(*) AS n FROM orders WHERE created_at >= ? AND created_at < ? GROUP BY status`)
    .all(...range);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n]));
  const totals = db.prepare(`SELECT COUNT(*) AS orders,
      COALESCE(SUM(CASE WHEN status = 'delivered' THEN grand_total END), 0) AS delivered_value,
      COALESCE(SUM(CASE WHEN status = 'delivered' THEN cash_collected END), 0) AS cash_collected,
      COALESCE(AVG(CASE WHEN status = 'delivered' THEN grand_total END), 0) AS avg_order_value,
      COALESCE(SUM(CASE WHEN status = 'delivered' THEN tip END), 0) AS tips,
      COALESCE(SUM(discount), 0) AS discounts,
      COALESCE(SUM(CASE WHEN payment_method = 'online' THEN amount_paid END), 0) AS online_paid,
      COALESCE(SUM(refund_amount), 0) AS refunded
    FROM orders WHERE created_at >= ? AND created_at < ?`).get(...range);
  const perStore = db.prepare(`SELECT s.id, s.name, COUNT(o.id) AS orders,
      COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN o.grand_total END), 0) AS delivered_value,
      COALESCE(SUM(CASE WHEN o.status = 'cancelled' THEN 1 END), 0) AS cancelled
    FROM stores s LEFT JOIN orders o ON o.store_id = s.id AND o.created_at >= ? AND o.created_at < ?
    GROUP BY s.id ORDER BY s.id`).all(...range);
  const topItems = db.prepare(`SELECT i.name, SUM(i.qty) AS qty, SUM(i.qty * i.price) AS value
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.status = 'delivered' AND i.removed = 0 AND o.created_at >= ? AND o.created_at < ?
    GROUP BY i.product_id ORDER BY qty DESC, value DESC LIMIT 5`).all(...range);
  const cancelReasons = db.prepare(`SELECT cancel_reason AS reason, COUNT(*) AS n FROM orders
    WHERE status = 'cancelled' AND created_at >= ? AND created_at < ? GROUP BY cancel_reason`).all(...range);
  return {
    date: day,
    timezone: 'Asia/Kolkata',
    orders: totals.orders,
    byStatus,
    active: ACTIVE_STATUSES.reduce((sum, s) => sum + (byStatus[s] || 0), 0),
    delivered: byStatus.delivered || 0,
    cancelled: byStatus.cancelled || 0,
    deliveredValue: totals.delivered_value,
    cashCollected: totals.cash_collected,
    onlinePaid: totals.online_paid,
    refunded: totals.refunded,
    avgOrderValue: Math.round(totals.avg_order_value),
    tips: totals.tips,
    discounts: totals.discounts,
    perStore,
    topItems,
    cancelReasons,
  };
}

function adminOrderList(db, { status, storeId, riderId, q } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    clauses.push('o.status = ?');
    params.push(status);
  }
  if (storeId) {
    clauses.push('o.store_id = ?');
    params.push(storeId);
  }
  if (riderId) {
    clauses.push('o.rider_id = ?');
    params.push(riderId);
  }
  if (q) {
    clauses.push('(o.order_no LIKE ? OR o.area LIKE ? OR o.address_label LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db.prepare(`SELECT o.id, o.order_no, o.status, o.grand_total, o.cash_collected, o.created_at, o.updated_at,
      o.area, o.address_label, o.cancel_reason, o.payment_method, o.payment_status, o.refund_status,
      s.name AS store_name, r.name AS rider_name,
      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id AND i.removed = 0) AS item_count
    FROM orders o JOIN stores s ON s.id = o.store_id LEFT JOIN riders r ON r.id = o.rider_id
    ${where} ORDER BY o.created_at DESC LIMIT 200`).all(...params)
    .map((o) => ({ ...o, statusLabel: STATUS_LABELS[o.status] }));
}

function storeOrderList(db, storeId) {
  const ids = db.prepare(`SELECT id FROM orders WHERE store_id = ? AND (status IN ('placed', 'packing', 'packed', 'rider_assigned', 'picked_up', 'on_the_way')
      OR (status IN ('delivered', 'cancelled') AND updated_at >= ?))
    ORDER BY created_at ASC`).all(storeId, Date.now() - 6 * 3600000);
  return ids.map((r) => orderView(db, r.id, { role: 'store' }));
}

function riderJobs(db, riderId) {
  const available = db.prepare(`SELECT o.id FROM orders o WHERE o.status = 'packed' AND o.rider_id IS NULL ORDER BY o.updated_at`)
    .all().map((r) => orderView(db, r.id, { role: 'rider', id: riderId }));
  const mine = db.prepare(`SELECT id FROM orders WHERE rider_id = ? AND status IN ('rider_assigned', 'picked_up', 'on_the_way')
    ORDER BY updated_at`).all(riderId).map((r) => orderView(db, r.id, { role: 'rider', id: riderId }));
  return { available, mine };
}

module.exports = {
  quoteCart,
  placeOrder,
  loadOrder,
  applyTransition,
  transitionOrder,
  storeAccept,
  storeMarkPacked,
  storeCancel,
  storeRemoveItem,
  customerCancel,
  setRiderOnline,
  riderAccept,
  riderDrop,
  riderPickup,
  riderStart,
  riderDeliver,
  orderView,
  getOrderForCustomer,
  listCustomerOrders,
  reorderPlan,
  dailyReport,
  adminOrderList,
  storeOrderList,
  riderJobs,
  etaFor,
  ist,
};

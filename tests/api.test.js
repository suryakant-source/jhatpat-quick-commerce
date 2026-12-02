'use strict';

const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { seedDatabase } = require('../server/seed');
const { createApp } = require('../server/app');
const orders = require('../server/domain/orders');
const catalog = require('../server/domain/catalog');

const HERE = { lat: 20.2800, lng: 85.8400 };

async function start() {
  const db = openDatabase(':memory:');
  seedDatabase(db, 1000);
  const app = createApp(db, { log: () => {} });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  // node:http is used on purpose: fetch goes through the environment proxy, which cannot reach 127.0.0.1.
  const call = (method, path, { token, body } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(`${base}${path}`, {
      method,
      agent: new http.Agent(),
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
  const login = async (username, password) => {
    const r = await call('POST', '/staff/login', { body: { username, password } });
    assert.equal(r.status, 200, `login ${username}`);
    return r.body.token;
  };
  return { db, server, call, login, stop: () => new Promise((resolve) => server.close(resolve)) };
}

function placeOne(db, store, riderId, sku, qty, now) {
  const customerId = Number(db.prepare(`INSERT INTO customers (phone, name, created_at) VALUES (?, 'T', 0)`)
    .run(`9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`).lastInsertRowid);
  const p = db.prepare('SELECT id FROM products WHERE sku = ?').get(sku);
  catalog.setStoreStock(db, store.id, p.id, 30, 1000);
  const placed = orders.placeOrder(db, customerId, {
    address: { label: 'Home', line: 'Lane 1', area: 'Saheed Nagar', location: HERE },
    items: [{ productId: p.id, qty }],
  }, now);
  return placed.id;
}

test('every admin, store and rider route refuses callers without the right login', async () => {
  const t = await start();
  try {
    const admin = await t.login('admin', 'admin123');
    const store = await t.login('store-saheed', 'store123');
    assert.equal((await t.call('GET', '/admin/staff')).status, 401);
    assert.equal((await t.call('GET', '/admin/staff', { token: store })).status, 403);
    assert.equal((await t.call('GET', '/store/picklist', { token: admin })).status, 403);
    assert.equal((await t.call('POST', '/rider/location', { token: store, body: { lat: 1, lng: 1 } })).status, 403);
    assert.equal((await t.call('GET', '/admin/staff', { token: admin })).status, 200);
  } finally {
    await t.stop();
  }
});

test('admin can add a store login through the API and that login works', async () => {
  const t = await start();
  try {
    const admin = await t.login('admin', 'admin123');
    const store = t.db.prepare("SELECT id FROM stores WHERE code = 'PATIA'").get();
    const created = await t.call('POST', '/admin/staff', {
      token: admin,
      body: { username: 'patia.two', name: 'Patia second', role: 'store', store_id: store.id, password: 'pick-me-1' },
    });
    assert.equal(created.status, 201);
    const token = await t.login('patia.two', 'pick-me-1');
    const pick = await t.call('GET', '/store/picklist', { token });
    assert.equal(pick.status, 200);
    assert.deepEqual(pick.body.items, []);

    const dup = await t.call('POST', '/admin/staff', {
      token: admin,
      body: { username: 'patia.two', name: 'Again', role: 'store', store_id: store.id, password: 'pick-me-1' },
    });
    assert.equal(dup.status, 409);
  } finally {
    await t.stop();
  }
});

test('admin reassigns and refunds through the API; order list filters by store and search', async () => {
  const t = await start();
  try {
    const admin = await t.login('admin', 'admin123');
    const store = t.db.prepare("SELECT * FROM stores WHERE code = 'SAHEED'").get();
    const ravi = t.db.prepare("SELECT id FROM riders WHERE name = 'Ravi'").get().id;
    const sunita = t.db.prepare("SELECT id FROM riders WHERE name = 'Sunita'").get().id;
    const id = placeOne(t.db, store, ravi, 'MLK-002', 1, 2000);
    orders.storeAccept(t.db, store.id, id, 2100);
    orders.storeMarkPacked(t.db, store.id, id, 2200);

    const moved = await t.call('POST', `/admin/orders/${id}/reassign`, { token: admin, body: { riderId: sunita } });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.status, 'rider_assigned');

    const early = await t.call('POST', `/admin/orders/${id}/refund`, { token: admin, body: { amount: 5, reason: 'Late' } });
    assert.equal(early.status, 409);

    const list = await t.call('GET', `/admin/orders?store=${store.id}&q=${encodeURIComponent(t.db.prepare('SELECT order_no FROM orders WHERE id = ?').get(id).order_no)}`, { token: admin });
    assert.equal(list.status, 200);
    assert.equal(list.body.orders.length, 1);
    const none = await t.call('GET', '/admin/orders?store=999&q=zzz', { token: admin });
    assert.equal(none.body.orders.length, 0);
  } finally {
    await t.stop();
  }
});

test('store picker: pick list, low stock and replacement options over HTTP', async () => {
  const t = await start();
  try {
    const store = t.db.prepare("SELECT * FROM stores WHERE code = 'SAHEED'").get();
    const ravi = t.db.prepare("SELECT id FROM riders WHERE name = 'Ravi'").get().id;
    const picker = await t.login('store-saheed', 'store123');
    const id = placeOne(t.db, store, ravi, 'ATA-102', 2, 2000);

    const pick = await t.call('GET', '/store/picklist', { token: picker });
    assert.ok(pick.body.items.some((i) => i.qty === 2));

    const low = await t.call('GET', '/store/low-stock', { token: picker });
    assert.equal(low.status, 200);
    assert.equal(low.body.threshold, 5);

    const itemId = t.db.prepare('SELECT id FROM order_items WHERE order_id = ?').get(id).id;
    const opts = await t.call('GET', `/store/orders/${id}/items/${itemId}/replacements`, { token: picker });
    assert.equal(opts.status, 200);
    assert.ok(Array.isArray(opts.body.options));

    const bad = await t.call('POST', `/store/orders/${id}/items/${itemId}/replace`, { token: picker, body: { productId: 'x' } });
    assert.equal(bad.status, 400);
  } finally {
    await t.stop();
  }
});

test('rider: location is saved and state shows earnings; admin cash report answers for a day', async () => {
  const t = await start();
  try {
    const rider = await t.login('rider-1', 'rider123');
    const loc = await t.call('POST', '/rider/location', { token: rider, body: { lat: 20.28, lng: 85.84 } });
    assert.equal(loc.status, 200);
    assert.equal(loc.body.ok, true);
    const bad = await t.call('POST', '/rider/location', { token: rider, body: { lat: 'x', lng: 1 } });
    assert.equal(bad.status, 400);

    const state = await t.call('GET', '/rider/state', { token: rider });
    assert.equal(state.status, 200);
    assert.equal(state.body.rider.location.lat, 20.28);
    assert.equal(state.body.earnings.deliveries, 0);
    assert.equal(typeof state.body.earnings.payPerDelivery, 'number');

    const admin = await t.login('admin', 'admin123');
    const cash = await t.call('GET', '/admin/riders/cash?date=2026-01-01', { token: admin });
    assert.equal(cash.status, 200);
    assert.equal(cash.body.day, '2026-01-01');
    assert.equal(cash.body.riders.length, 2);
  } finally {
    await t.stop();
  }
});

test('admin deletes an unused coupon and gets 404 for it afterwards', async () => {
  const t = await start();
  try {
    const admin = await t.login('admin', 'admin123');
    const id = Number(t.db.prepare(`INSERT INTO coupons (code, kind, value) VALUES ('GONE10', 'flat', 10)`).run().lastInsertRowid);
    const del = await t.call('DELETE', `/admin/coupons/${id}`, { token: admin });
    assert.equal(del.status, 200);
    assert.equal((await t.call('DELETE', `/admin/coupons/${id}`, { token: admin })).status, 404);
  } finally {
    await t.stop();
  }
});

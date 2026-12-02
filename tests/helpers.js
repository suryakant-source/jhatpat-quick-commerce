'use strict';

// Shared test helpers. The file name does not end in .test.js, so the test runner skips it.
// Local test servers must not go through an outbound HTTP proxy, so loopback is always excluded.
process.env.NO_PROXY = ['127.0.0.1', 'localhost', process.env.NO_PROXY].filter(Boolean).join(',');
process.env.no_proxy = process.env.NO_PROXY;

const { openDatabase } = require('../server/db');
const { seedDatabase } = require('../server/seed');
const { createSession } = require('../server/domain/auth');
const catalog = require('../server/domain/catalog');

const HERE = { lat: 20.2800, lng: 85.8400 }; // inside Saheed Nagar radius
const T0 = 1800000000000; // a fixed "now" in ms, so every timer test is repeatable
const MIN = 60000;

function freshDb() {
  const db = openDatabase(':memory:');
  seedDatabase(db, 1000);
  return db;
}

function setup() {
  const db = freshDb();
  const customerId = Number(db.prepare(`INSERT INTO customers (phone, name, created_at) VALUES ('9000000001', 'Test', 0)`)
    .run().lastInsertRowid);
  const store = db.prepare("SELECT * FROM stores WHERE code = 'SAHEED'").get();
  const riderId = db.prepare("SELECT id FROM riders WHERE name = 'Ravi'").get().id;
  db.prepare('UPDATE riders SET online = 1 WHERE id = ?').run(riderId);
  return { db, customerId, store, riderId };
}

function addCustomer(db, phone) {
  return Number(db.prepare('INSERT INTO customers (phone, name, created_at) VALUES (?, ?, 0)')
    .run(phone, 'Other').lastInsertRowid);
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

function orderRow(db, id) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
}

function otherStore(db, id) {
  return db.prepare('SELECT * FROM stores WHERE id != ? ORDER BY id LIMIT 1').get(id);
}

function otherRider(db, id) {
  return db.prepare('SELECT id FROM riders WHERE id != ? ORDER BY id LIMIT 1').get(id).id;
}

// column is a fixed name from the code (store_id or rider_id), never user input.
function staffRow(db, role, column) {
  return db.prepare(`SELECT * FROM staff WHERE role = ? AND ${column} IS NOT NULL ORDER BY id LIMIT 1`).get(role);
}

function storeLogin(db) {
  const staff = staffRow(db, 'store', 'store_id');
  return { token: createSession(db, 'store', staff.id), staff };
}

function riderLogin(db) {
  const staff = staffRow(db, 'rider', 'rider_id');
  return { token: createSession(db, 'rider', staff.id), staff };
}

function adminToken(db) {
  return createSession(db, 'admin', 1);
}

// Starts the app on a random local port. close() drops open connections so tests end at once.
function serve(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((done) => {
          server.closeAllConnections();
          server.close(done);
        }),
      });
    });
  });
}

async function call(base, method, path, { token, body: json, raw, headers = {} } = {}) {
  const h = { ...headers };
  let payload;
  if (raw !== undefined) {
    payload = raw;
    h['content-type'] = h['content-type'] || 'application/json';
  } else if (json !== undefined) {
    payload = JSON.stringify(json);
    h['content-type'] = 'application/json';
  }
  if (token) h.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers: h, body: payload });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: res.status, headers: res.headers, json: parsed, text };
}

module.exports = {
  HERE,
  T0,
  MIN,
  freshDb,
  setup,
  addCustomer,
  product,
  setStock,
  stockOf,
  body,
  orderRow,
  otherStore,
  otherRider,
  staffRow,
  storeLogin,
  riderLogin,
  adminToken,
  serve,
  call,
};

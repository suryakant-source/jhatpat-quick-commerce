'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../server/db');
const { seedDatabase } = require('../server/seed');
const { parseCsv, csvToRecords } = require('../server/domain/csv');
const catalog = require('../server/domain/catalog');
const orders = require('../server/domain/orders');

function setup() {
  const db = openDatabase(':memory:');
  seedDatabase(db);
  const store = db.prepare("SELECT * FROM stores WHERE code = 'SAHEED'").get();
  return { db, store };
}

test('CSV parser handles quotes, doubled quotes, CRLF and a BOM', () => {
  const rows = parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n1,2\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'say "hi"'], ['1', '2']]);
});

test('CSV records are keyed by lower-case header with file line numbers', () => {
  const { headers, records } = csvToRecords('SKU,Name\nA1,Milk\nA2,Curd\n');
  assert.deepEqual(headers, ['sku', 'name']);
  assert.equal(records[0].sku, 'A1');
  assert.equal(records[1].__line, 3);
});

test('product import creates and updates by SKU and reports row errors', () => {
  const { db } = setup();
  const csv = [
    'sku,name,brand,category,unit,mrp,price,emoji,bestseller',
    'TST-001,Test Biscuit,Demo,snacks,100 g,30,25,🍪,1',
    'TST-002,Test Tea,Demo,beverages,250 g,120,99,🍵,0',
    'TST-003,Bad Category,Demo,nonexistent,1 kg,50,40,📦,0',
  ].join('\n');

  const first = catalog.importProductsCsv(db, csv);
  assert.equal(first.total, 3);
  assert.equal(first.created, 2);
  assert.equal(first.skipped, 1);
  assert.match(first.errors[0].message, /Unknown category/);

  const again = catalog.importProductsCsv(db, csv.replace('Test Tea', 'Test Tea Green'));
  assert.equal(again.created, 0);
  assert.equal(again.updated, 2);
  const tea = db.prepare("SELECT name FROM products WHERE sku = 'TST-002'").get();
  assert.equal(tea.name, 'Test Tea Green');
});

test('product import rejects a file missing required columns', () => {
  const { db } = setup();
  assert.throws(
    () => catalog.importProductsCsv(db, 'sku,name\nA,B\n'),
    (err) => err.code === 'bad_csv_header' && err.status === 400,
  );
});

test('stock cannot be set below what is already reserved for orders', () => {
  const { db, store } = setup();
  const p = db.prepare("SELECT id FROM products WHERE sku = 'RIC-104'").get();
  catalog.setStoreStock(db, store.id, p.id, 10, 1000);
  const customerId = Number(db.prepare(`INSERT INTO customers (phone, name, created_at) VALUES ('9000000003', 'T', 0)`)
    .run().lastInsertRowid);
  orders.placeOrder(db, customerId, {
    address: { line: 'Lane 1', area: 'Saheed Nagar', location: { lat: 20.28, lng: 85.84 } },
    items: [{ productId: p.id, qty: 4 }],
  }, 2000);

  assert.throws(() => catalog.setStoreStock(db, store.id, p.id, 3, 2001), (err) => err.status === 400 || err.status === 409);
  catalog.setStoreStock(db, store.id, p.id, 4, 2002);
  const row = db.prepare('SELECT qty, reserved FROM store_stock WHERE store_id = ? AND product_id = ?').get(store.id, p.id);
  assert.equal(row.qty, 4);
  assert.equal(row.reserved, 4);
});

test('a product with no free stock at the nearest store is hidden from that store catalog', () => {
  const { db, store } = setup();
  const p = db.prepare("SELECT id FROM products WHERE sku = 'RIC-104'").get();
  catalog.setStoreStock(db, store.id, p.id, 0, 1000);
  const { products } = catalog.storeCatalog(db, store.id);
  assert.equal(products.some((x) => x.id === p.id), false);
  catalog.setStoreStock(db, store.id, p.id, 2, 1001);
  assert.equal(catalog.storeCatalog(db, store.id).products.some((x) => x.id === p.id), true);
});

'use strict';

const path = require('node:path');
const { openDatabase, tx } = require('./db');
const { hashPassword } = require('./domain/auth');
const { STORES, CATEGORIES, PRODUCTS, COUPONS, STAFF, RIDERS } = require('./domain/seedData');

// Small seeded PRNG so every fresh seed gives the same stock picture.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stockFor(storeIndex, productIndex) {
  const rand = mulberry32(1000 * (storeIndex + 1) + productIndex + 7);
  const roll = rand();
  if (roll < 0.08) return 0; // a few items out of stock at each store
  if (roll < 0.16) return 1 + Math.floor(rand() * 3); // low stock
  return 6 + Math.floor(rand() * 40);
}

// Fills an empty database with the demo catalog. Returns false if it was already seeded.
function seedDatabase(db) {
  const existing = db.prepare('SELECT COUNT(*) AS n FROM stores').get().n;
  if (existing > 0) return false;

  tx(db, () => {
    const storeIds = STORES.map((s) => {
      const res = db.prepare(`INSERT INTO stores (code, name, colony, lat, lng, radius_km, active)
        VALUES (?, ?, ?, ?, ?, ?, 1)`).run(s.code, s.name, s.colony, s.lat, s.lng, s.radius_km);
      return Number(res.lastInsertRowid);
    });

    const categoryIds = new Map();
    for (const c of CATEGORIES) {
      const res = db.prepare(`INSERT INTO categories (slug, name, emoji, tint, sort, active)
        VALUES (?, ?, ?, ?, ?, 1)`).run(c.slug, c.name, c.emoji, c.tint, c.sort);
      categoryIds.set(c.slug, Number(res.lastInsertRowid));
    }

    const productIds = PRODUCTS.map(([sku, name, brand, cat, unit, mrp, price, emoji, bestseller]) => {
      const res = db.prepare(`INSERT INTO products (sku, name, brand, category_id, unit, mrp, price, emoji,
        description, bestseller, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(
        sku, name, brand, categoryIds.get(cat), unit, mrp, price, emoji,
        `${brand} ${name}, ${unit}`, bestseller,
      );
      return Number(res.lastInsertRowid);
    });

    storeIds.forEach((storeId, si) => {
      productIds.forEach((productId, pi) => {
        const qty = stockFor(si, pi);
        db.prepare('INSERT INTO store_stock (store_id, product_id, qty, reserved) VALUES (?, ?, ?, 0)')
          .run(storeId, productId, qty);
      });
    });

    for (const c of COUPONS) {
      db.prepare(`INSERT INTO coupons (code, kind, value, min_subtotal, max_discount, active)
        VALUES (?, ?, ?, ?, ?, 1)`).run(c.code, c.kind, c.value, c.min_subtotal, c.max_discount);
    }

    const riderIds = new Map();
    for (const name of RIDERS) {
      const res = db.prepare('INSERT INTO riders (name, online) VALUES (?, 0)').run(name);
      riderIds.set(name, Number(res.lastInsertRowid));
    }

    const storeIdByCode = new Map(STORES.map((s, i) => [s.code, storeIds[i]]));
    for (const s of STAFF) {
      db.prepare(`INSERT INTO staff (username, password_hash, role, name, store_id, rider_id)
        VALUES (?, ?, ?, ?, ?, ?)`).run(
        s.username,
        hashPassword(s.password),
        s.role,
        s.name,
        s.store ? storeIdByCode.get(s.store) : null,
        s.rider ? riderIds.get(s.rider) : null,
      );
    }
  });
  return true;
}

module.exports = { seedDatabase, stockFor };

if (require.main === module) {
  const file = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'quickkart.db');
  const db = openDatabase(file);
  const done = seedDatabase(db);
  console.log(done ? `Seeded demo data into ${file}` : `Database already has data: ${file}`);
  db.close();
}

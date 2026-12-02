'use strict';

const { badRequest, notFound } = require('./errors');
const { csvToRecords } = require('./csv');
const { tx } = require('../db');

function toInt(value, field, { min = 0, max = 1000000 } = {}) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isInteger(n) || n < min || n > max) {
    throw badRequest('invalid_number', `${field} must be a whole number between ${min} and ${max}`);
  }
  return n;
}

function text(value, field, { required = false, max = 200 } = {}) {
  const s = String(value ?? '').trim();
  if (required && !s) throw badRequest('missing_field', `${field} is required`);
  if (s.length > max) throw badRequest('too_long', `${field} is too long`);
  return s;
}

function listCategories(db, { activeOnly = false } = {}) {
  const where = activeOnly ? 'WHERE active = 1' : '';
  return db.prepare(`SELECT * FROM categories ${where} ORDER BY sort, name`).all();
}

function saveCategory(db, input, id) {
  const name = text(input.name, 'Name', { required: true, max: 60 });
  const slug = text(input.slug, 'Slug', { required: true, max: 40 }).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const emoji = text(input.emoji, 'Emoji', { max: 8 }) || '🛒';
  const tint = /^#[0-9a-fA-F]{6}$/.test(input.tint || '') ? input.tint : '#E8F1EF';
  const sort = toInt(input.sort ?? 0, 'Sort', { min: 0, max: 999 });
  const active = input.active === false || input.active === 0 ? 0 : 1;
  if (id) {
    db.prepare('UPDATE categories SET slug=?, name=?, emoji=?, tint=?, sort=?, active=? WHERE id=?')
      .run(slug, name, emoji, tint, sort, active, id);
    return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  }
  const res = db.prepare('INSERT INTO categories (slug, name, emoji, tint, sort, active) VALUES (?, ?, ?, ?, ?, ?)')
    .run(slug, name, emoji, tint, sort, active);
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(res.lastInsertRowid);
}

function productInput(db, input, existing) {
  const name = text(input.name, 'Name', { required: true, max: 120 });
  const sku = text(input.sku ?? existing?.sku, 'SKU', { required: true, max: 40 }).toUpperCase();
  const unit = text(input.unit, 'Unit', { required: true, max: 40 });
  const mrp = toInt(input.mrp, 'MRP');
  const price = toInt(input.price, 'Price');
  if (price > mrp) throw badRequest('price_above_mrp', 'Price cannot be more than MRP');
  if (price <= 0) throw badRequest('invalid_number', 'Price must be more than 0');
  const category = db.prepare('SELECT id FROM categories WHERE id = ?').get(Number(input.category_id));
  if (!category) throw badRequest('invalid_category', 'Pick a valid category');
  return {
    sku,
    name,
    brand: text(input.brand, 'Brand', { max: 60 }),
    category_id: category.id,
    unit,
    mrp,
    price,
    emoji: text(input.emoji, 'Emoji', { max: 8 }) || '🛒',
    description: text(input.description, 'Description', { max: 400 }),
    bestseller: input.bestseller ? 1 : 0,
    active: input.active === false || input.active === 0 ? 0 : 1,
  };
}

function saveProduct(db, input, id) {
  const existing = id ? db.prepare('SELECT * FROM products WHERE id = ?').get(id) : null;
  if (id && !existing) throw notFound('Product');
  const row = productInput(db, input, existing);
  if (id) {
    db.prepare(`UPDATE products SET sku=?, name=?, brand=?, category_id=?, unit=?, mrp=?, price=?, emoji=?,
      description=?, bestseller=?, active=? WHERE id=?`)
      .run(row.sku, row.name, row.brand, row.category_id, row.unit, row.mrp, row.price, row.emoji,
        row.description, row.bestseller, row.active, id);
    return id;
  }
  const res = db.prepare(`INSERT INTO products (sku, name, brand, category_id, unit, mrp, price, emoji,
    description, bestseller, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.sku, row.name, row.brand, row.category_id, row.unit, row.mrp, row.price, row.emoji,
      row.description, row.bestseller, row.active);
  return Number(res.lastInsertRowid);
}

function listProducts(db) {
  return db.prepare(`SELECT p.*, c.name AS category_name, c.slug AS category_slug
    FROM products p JOIN categories c ON c.id = p.category_id ORDER BY c.sort, p.name`).all();
}

// Upserts products from CSV by SKU. Bad rows are reported and skipped; good rows are saved.
function importProductsCsv(db, csvText) {
  const { headers, records } = csvToRecords(csvText);
  const required = ['sku', 'name', 'category', 'unit', 'mrp', 'price'];
  const missing = required.filter((h) => !headers.includes(h));
  if (missing.length) {
    throw badRequest('bad_csv_header', `CSV is missing column(s): ${missing.join(', ')}`);
  }
  if (records.length === 0) throw badRequest('empty_csv', 'CSV has no product rows');
  const categories = listCategories(db);
  const bySlugOrName = new Map();
  for (const c of categories) {
    bySlugOrName.set(c.slug.toLowerCase(), c.id);
    bySlugOrName.set(c.name.toLowerCase(), c.id);
  }
  const errors = [];
  const valid = [];
  for (const rec of records) {
    const categoryId = bySlugOrName.get(String(rec.category).toLowerCase());
    if (!categoryId) {
      errors.push({ line: rec.__line, message: `Unknown category "${rec.category}"` });
      continue;
    }
    try {
      const sku = text(rec.sku, 'SKU', { required: true, max: 40 });
      const row = productInput(db, {
        ...rec,
        sku,
        category_id: categoryId,
        bestseller: ['1', 'yes', 'true'].includes(String(rec.bestseller).toLowerCase()),
        active: String(rec.active || '1') !== '0',
      }, null);
      valid.push({ row, id: db.prepare('SELECT id FROM products WHERE sku = ?').get(row.sku)?.id ?? null });
    } catch (err) {
      errors.push({ line: rec.__line, message: err.message });
    }
  }
  let created = 0;
  let updated = 0;
  tx(db, () => {
    for (const { row, id } of valid) {
      if (id) {
        db.prepare(`UPDATE products SET name=?, brand=?, category_id=?, unit=?, mrp=?, price=?, emoji=?,
          description=?, bestseller=?, active=? WHERE id=?`)
          .run(row.name, row.brand, row.category_id, row.unit, row.mrp, row.price, row.emoji,
            row.description, row.bestseller, row.active, id);
        updated += 1;
      } else {
        db.prepare(`INSERT INTO products (sku, name, brand, category_id, unit, mrp, price, emoji,
          description, bestseller, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(row.sku, row.name, row.brand, row.category_id, row.unit, row.mrp, row.price, row.emoji,
            row.description, row.bestseller, row.active);
        created += 1;
      }
    }
  });
  return { total: records.length, created, updated, skipped: errors.length, errors };
}

function setStoreStock(db, storeId, productId, qty, now = Date.now()) {
  const store = db.prepare('SELECT id FROM stores WHERE id = ?').get(storeId);
  if (!store) throw notFound('Store');
  const product = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
  if (!product) throw notFound('Product');
  const newQty = toInt(qty, 'Stock quantity', { min: 0, max: 100000 });
  return tx(db, () => {
    const current = db.prepare('SELECT qty, reserved FROM store_stock WHERE store_id = ? AND product_id = ?')
      .get(storeId, productId) || { qty: 0, reserved: 0 };
    if (newQty < current.reserved) {
      throw badRequest('below_reserved', `${current.reserved} units are already in open orders, so stock cannot go below that`);
    }
    db.prepare(`INSERT INTO store_stock (store_id, product_id, qty, reserved) VALUES (?, ?, ?, 0)
      ON CONFLICT(store_id, product_id) DO UPDATE SET qty = excluded.qty`).run(storeId, productId, newQty);
    const delta = newQty - current.qty;
    if (delta !== 0) {
      db.prepare(`INSERT INTO stock_moves (store_id, product_id, qty_delta, reserved_delta, reason, order_id, created_at)
        VALUES (?, ?, ?, 0, 'admin_set', NULL, ?)`).run(storeId, productId, delta, now);
    }
    return { storeId, productId, qty: newQty, reserved: current.reserved };
  });
}

function stockTable(db, storeId) {
  return db.prepare(`SELECT p.id AS product_id, p.sku, p.name, p.unit, p.active,
      COALESCE(s.qty, 0) AS qty, COALESCE(s.reserved, 0) AS reserved
    FROM products p LEFT JOIN store_stock s ON s.product_id = p.id AND s.store_id = ?
    ORDER BY p.name`).all(storeId);
}

// Products a customer can see at one store: active, and with free stock (qty minus reserved) above zero.
function storeCatalog(db, storeId) {
  const categories = listCategories(db, { activeOnly: true });
  const products = db.prepare(`SELECT p.id, p.name, p.brand, p.unit, p.mrp, p.price, p.emoji, p.description,
      p.bestseller, p.category_id, (s.qty - s.reserved) AS free_qty
    FROM products p
    JOIN store_stock s ON s.product_id = p.id AND s.store_id = ?
    JOIN categories c ON c.id = p.category_id AND c.active = 1
    WHERE p.active = 1 AND (s.qty - s.reserved) > 0
    ORDER BY p.name`).all(storeId);
  return { categories, products };
}

function productForStore(db, storeId, productId) {
  return db.prepare(`SELECT p.*, c.slug AS category_slug, c.name AS category_name, (s.qty - s.reserved) AS free_qty
    FROM products p
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN store_stock s ON s.product_id = p.id AND s.store_id = ?
    WHERE p.id = ? AND p.active = 1`).get(storeId, productId) || null;
}

module.exports = {
  listCategories,
  saveCategory,
  saveProduct,
  listProducts,
  importProductsCsv,
  setStoreStock,
  stockTable,
  storeCatalog,
  productForStore,
  toInt,
  text,
};

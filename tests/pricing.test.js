'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeBill, validateCoupon } = require('../server/domain/pricing');

const PERCENT = { code: 'JHATPAT50', kind: 'percent', value: 50, min_subtotal: 150, max_discount: 100, active: 1 };
const FLAT = { code: 'FLAT30', kind: 'flat', value: 30, min_subtotal: 249, max_discount: null, active: 1 };

test('under the free-delivery line: delivery and handling fees apply, tax is 5 percent', () => {
  const bill = computeBill({ lines: [{ price: 100, qty: 1 }], coupon: null, tip: 0 });
  assert.equal(bill.itemsTotal, 100);
  assert.equal(bill.discount, 0);
  assert.equal(bill.tax, 5);
  assert.equal(bill.deliveryFee, 20);
  assert.equal(bill.handlingFee, 4);
  assert.equal(bill.grandTotal, 100 + 5 + 20 + 4);
});

test('at or above the free-delivery line the delivery fee is waived', () => {
  const bill = computeBill({ lines: [{ price: 199, qty: 1 }], coupon: null, tip: 0 });
  assert.equal(bill.deliveryFee, 0);
  assert.equal(bill.grandTotal, 199 + Math.round(199 * 0.05) + 4);
});

test('percent coupon is capped by max_discount and tax is on the discounted amount', () => {
  const bill = computeBill({ lines: [{ price: 500, qty: 1 }], coupon: PERCENT, tip: 0 });
  assert.equal(bill.discount, 100);
  assert.equal(bill.taxable, 400);
  assert.equal(bill.tax, 20);
  assert.equal(bill.couponCode, 'JHATPAT50');
});

test('percent coupon below its minimum subtotal is ignored with a helpful message', () => {
  const result = validateCoupon(PERCENT, 120);
  assert.equal(result.valid, false);
  assert.equal(result.discount, 0);
  assert.match(result.message, /Add ₹30 more/);
});

test('flat coupon takes off the flat value and never more than the items total', () => {
  const bill = computeBill({ lines: [{ price: 260, qty: 1 }], coupon: FLAT, tip: 0 });
  assert.equal(bill.discount, 30);
  assert.equal(bill.couponCode, 'FLAT30');
  const tiny = validateCoupon({ ...FLAT, min_subtotal: 0 }, 10);
  assert.equal(tiny.discount, 10);
});

test('inactive coupon is refused', () => {
  const result = validateCoupon({ ...FLAT, active: 0 }, 500);
  assert.equal(result.valid, false);
  assert.equal(result.discount, 0);
});

test('tip is clamped to the 0 to 500 range and added on top', () => {
  const base = computeBill({ lines: [{ price: 300, qty: 1 }], coupon: null, tip: 0 });
  const tipped = computeBill({ lines: [{ price: 300, qty: 1 }], coupon: null, tip: 50 });
  assert.equal(tipped.grandTotal - base.grandTotal, 50);
  assert.equal(computeBill({ lines: [{ price: 300, qty: 1 }], tip: 9999 }).tip, 500);
  assert.equal(computeBill({ lines: [{ price: 300, qty: 1 }], tip: -5 }).tip, 0);
});

test('an empty cart has no fees', () => {
  const bill = computeBill({ lines: [], coupon: null, tip: 0 });
  assert.equal(bill.itemsTotal, 0);
  assert.equal(bill.deliveryFee, 0);
  assert.equal(bill.handlingFee, 0);
  assert.equal(bill.grandTotal, 0);
});

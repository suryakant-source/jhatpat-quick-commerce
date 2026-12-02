'use strict';

// All money is whole rupees (integers). Rates are demo values, not tax advice.
const TAX_PERCENT = 5;
const FREE_DELIVERY_ABOVE = 199;
const DELIVERY_FEE = 20;
const HANDLING_FEE = 4;
const MAX_TIP = 500;
const TIP_OPTIONS = [0, 10, 20, 50];

function validateCoupon(coupon, itemsTotal) {
  if (!coupon) return { code: null, valid: false, message: null, discount: 0 };
  const code = coupon.code;
  if (!coupon.active) {
    return { code, valid: false, message: `${code} is not active right now`, discount: 0 };
  }
  if (itemsTotal < coupon.min_subtotal) {
    const more = coupon.min_subtotal - itemsTotal;
    return { code, valid: false, message: `Add ₹${more} more to use ${code}`, discount: 0 };
  }
  let discount = coupon.kind === 'percent'
    ? Math.floor((itemsTotal * coupon.value) / 100)
    : coupon.value;
  if (coupon.max_discount != null) discount = Math.min(discount, coupon.max_discount);
  discount = Math.max(0, Math.min(discount, itemsTotal));
  return { code, valid: true, message: `${code} applied`, discount };
}

// lines: [{ price, qty }] for lines that are available to buy.
function computeBill({ lines, coupon, tip }) {
  const itemsTotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  const couponResult = validateCoupon(coupon, itemsTotal);
  const discount = couponResult.valid ? couponResult.discount : 0;
  const taxable = itemsTotal - discount;
  const tax = Math.round((taxable * TAX_PERCENT) / 100);
  const deliveryFee = itemsTotal === 0 || itemsTotal >= FREE_DELIVERY_ABOVE ? 0 : DELIVERY_FEE;
  const handlingFee = itemsTotal === 0 ? 0 : HANDLING_FEE;
  const tipAmount = Math.max(0, Math.min(MAX_TIP, Math.round(Number(tip) || 0)));
  const grandTotal = taxable + tax + deliveryFee + handlingFee + tipAmount;
  return {
    itemsTotal,
    discount,
    couponCode: couponResult.valid ? couponResult.code : null,
    couponMessage: couponResult.message,
    taxable,
    tax,
    deliveryFee,
    handlingFee,
    tip: tipAmount,
    grandTotal,
    freeDeliveryAbove: FREE_DELIVERY_ABOVE,
  };
}

module.exports = {
  computeBill,
  validateCoupon,
  TAX_PERCENT,
  FREE_DELIVERY_ABOVE,
  DELIVERY_FEE,
  HANDLING_FEE,
  TIP_OPTIONS,
  MAX_TIP,
};

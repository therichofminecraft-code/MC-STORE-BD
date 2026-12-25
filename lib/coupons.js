'use strict';
// Discount coupons: PERCENT (%) or FLAT (minor units), min order, max discount cap,
// global + per-customer limits, scheduled start/expiry. Validation is pure + testable;
// redemption is recorded inside the purchase transaction so a coupon can never be
// spent twice (usage is counted from coupon_redemptions, the source of truth).
const db = require('./db');
const S = require('./secure');
const { HttpError } = S;

const cleanCode = (v) => S.cleanStr(String(v || '').toUpperCase().replace(/\s+/g, ''), 32, { name: 'Coupon code' });
function validateCode(code) {
  const c = cleanCode(code);
  if (!/^[A-Z0-9_-]{3,32}$/.test(c)) throw new HttpError(400, 'invalid_code', 'Coupon codes use 3-32 letters, numbers, dashes or underscores.');
  return c;
}

function computeDiscount(coupon, subtotal) {
  if (coupon.type === 'PERCENT') {
    let d = Math.floor((subtotal * coupon.value) / 100);
    if (coupon.max_discount_paise) d = Math.min(d, coupon.max_discount_paise);
    return d;
  }
  return Math.min(coupon.value, subtotal);
}

/** Throws a customer-safe error, or returns { coupon, discount }. */
function quote(codeRaw, customerId, subtotal) {
  const code = validateCode(codeRaw);
  const c = db.get('SELECT * FROM coupons WHERE code = ?', code);
  const bad = (msg) => new HttpError(400, 'coupon_invalid', msg);
  if (!c || !c.active) throw bad('That coupon is not valid.');
  const now = Date.now();
  if (c.starts_at && now < c.starts_at) throw bad('This coupon is not active yet.');
  if (c.expires_at && now > c.expires_at) throw bad('This coupon has expired.');
  if (subtotal < c.min_amount_paise) throw bad(`This coupon needs a minimum order of ${(c.min_amount_paise / 100).toFixed(2)}.`);
  if (c.max_uses && c.used_count >= c.max_uses) throw bad('This coupon has been fully redeemed.');
  const mine = db.get('SELECT COUNT(*) AS n FROM coupon_redemptions WHERE coupon_id = ? AND customer_id = ?', c.id, customerId).n;
  if (mine >= (c.per_customer_limit || 1)) throw bad('You have already used this coupon.');
  const discount = computeDiscount(c, subtotal);
  if (discount <= 0) throw bad('This coupon gives no discount on this order.');
  return { coupon: c, discount };
}

/** MUST run inside the purchase db.tx. */
function redeem(couponId, customerId, orderId, discount) {
  db.run('INSERT INTO coupon_redemptions(coupon_id,customer_id,order_id,discount_paise,created_at) VALUES (?,?,?,?,?)', couponId, customerId, orderId, discount, Date.now());
  db.run('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?', couponId);
}

function publicView(c) {
  return { code: c.code, type: c.type, value: c.value, discountPaise: undefined };
}
function adminView(c) {
  return {
    id: c.id, code: c.code, description: c.description, type: c.type, value: c.value,
    minAmountPaise: c.min_amount_paise, maxDiscountPaise: c.max_discount_paise,
    maxUses: c.max_uses, usedCount: c.used_count, perCustomerLimit: c.per_customer_limit,
    startsAt: c.starts_at, expiresAt: c.expires_at, active: !!c.active, createdAt: c.created_at,
  };
}

module.exports = { cleanCode, validateCode, computeDiscount, quote, redeem, adminView, publicView };

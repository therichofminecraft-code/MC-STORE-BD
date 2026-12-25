'use strict';
// Product reviews + wishlist. A review needs a completed purchase of that product
// (verified purchase badge). One review per customer per product; editing keeps the row.
const db = require('./db');
const S = require('./secure');
const { HttpError } = S;

function assertPurchased(customerId, productId) {
  const o = db.get("SELECT public_id FROM orders WHERE customer_id = ? AND product_id = ? AND kind = 'PURCHASE' ORDER BY created_at DESC LIMIT 1", customerId, productId);
  return o ? o.public_id : null;
}

function upsert(customerId, productId, { rating, title, body }) {
  const orderId = assertPurchased(customerId, productId);
  if (!orderId) throw new HttpError(403, 'not_purchased', 'You can only review a product you have bought.');
  const r = Math.round(Number(rating));
  if (!Number.isInteger(r) || r < 1 || r > 5) throw new HttpError(400, 'invalid_rating', 'Rating must be 1-5 stars.');
  const t = S.cleanStr(title || '', 100); const b = S.cleanStr(body || '', 1500);
  const now = Date.now();
  return db.tx(() => {
    const ex = db.get('SELECT id FROM reviews WHERE product_id = ? AND customer_id = ?', productId, customerId);
    if (ex) db.run('UPDATE reviews SET rating = ?, title = ?, body = ?, order_id = ?, verified = 1, approved = 1, updated_at = ? WHERE id = ?', r, t, b, orderId, now, ex.id);
    else db.run('INSERT INTO reviews(product_id,customer_id,order_id,rating,title,body,verified,approved,created_at,updated_at) VALUES (?,?,?,?,?,?,1,1,?,?)', productId, customerId, orderId, r, t, b, now, now);
    refreshProductRating(productId);
    return view(db.get('SELECT * FROM reviews WHERE product_id = ? AND customer_id = ?', productId, customerId));
  });
}

function remove(customerId, productId, isAdmin = false) {
  return db.tx(() => {
    const n = isAdmin
      ? db.run('DELETE FROM reviews WHERE product_id = ?', productId).changes
      : db.run('DELETE FROM reviews WHERE product_id = ? AND customer_id = ?', productId, customerId).changes;
    if (!n) throw new HttpError(404, 'not_found', 'Review not found.');
    refreshProductRating(productId);
  });
}

function refreshProductRating(productId) {
  const a = db.get('SELECT COUNT(*) AS n, COALESCE(AVG(rating),0) AS avg FROM reviews WHERE product_id = ? AND approved = 1', productId);
  db.run('UPDATE products SET rating_avg = ?, rating_count = ? WHERE id = ?', Math.round(a.avg * 10) / 10, a.n, productId);
}

function view(r) {
  const c = r.customer_id ? db.get('SELECT discord_username, mc_username FROM customers WHERE id = ?', r.customer_id) : null;
  return {
    id: r.id, productId: r.product_id, rating: r.rating, title: r.title, body: r.body,
    verified: !!r.verified, approved: !!r.approved, createdAt: r.created_at, updatedAt: r.updated_at,
    author: c ? (c.mc_username || c.discord_username || 'Customer') : 'Customer',
  };
}
const listForProduct = (productId, limit = 20) => db.all('SELECT * FROM reviews WHERE product_id = ? AND approved = 1 ORDER BY created_at DESC LIMIT ?', productId, Math.min(limit, 50)).map(view);
const myReview = (customerId, productId) => { const r = db.get('SELECT * FROM reviews WHERE product_id = ? AND customer_id = ?', productId, customerId); return r ? view(r) : null; };
const listAllAdmin = (limit = 100) => db.all('SELECT * FROM reviews ORDER BY created_at DESC LIMIT ?', Math.min(limit, 300)).map(view);

/* wishlist */
function toggle(customerId, productId) {
  const p = db.get('SELECT id FROM products WHERE id = ? AND deleted_at IS NULL', productId);
  if (!p) throw new HttpError(404, 'not_found', 'Product not found.');
  return db.tx(() => {
    const ex = db.get('SELECT 1 FROM wishlist WHERE customer_id = ? AND product_id = ?', customerId, productId);
    if (ex) { db.run('DELETE FROM wishlist WHERE customer_id = ? AND product_id = ?', customerId, productId); return { wished: false }; }
    db.run('INSERT INTO wishlist(customer_id,product_id,created_at) VALUES (?,?,?)', customerId, productId, Date.now());
    return { wished: true };
  });
}
const myWishlistIds = (customerId) => db.all('SELECT product_id FROM wishlist WHERE customer_id = ? ORDER BY created_at DESC', customerId).map((r) => r.product_id);

module.exports = { upsert, remove, view, listForProduct, myReview, listAllAdmin, refreshProductRating, toggle, myWishlistIds, assertPurchased };

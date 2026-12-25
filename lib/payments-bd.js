'use strict';
// Bangladesh payment support for the Child Panel v2.
//
// Two independent ways to accept BDT:
//  1. Manual mobile banking (bKash / Nagad / Rocket / Upay): the customer sends money to the
//     owner's number, submits the sender number + TrxID, and the admin approves/rejects it in
//     the dashboard. The wallet is credited ONLY after approval. Works with zero API keys -
//     this is how most small BD Minecraft stores actually run.
//  2. SSLCommerz hosted gateway (optional, needs a store id + password): creates a real
//     SSLCommerz session, verifies the IPN/callback signature server-side, then credits.
//
// India (UPI via Main Panel) is untouched and keeps working exactly as before.
const crypto = require('crypto');
const db = require('./db');
const S = require('./secure');
const W = require('./wallet');
const { HttpError } = S;

const METHODS = {
  bkash: { id: 'bkash', label: 'bKash', accountType: 'personal/agent', hint: 'Send Money to the number below, then enter your TrxID.' },
  nagad: { id: 'nagad', label: 'Nagad', accountType: 'personal', hint: 'Send Money to the number below, then enter your TrxID.' },
  rocket: { id: 'rocket', label: 'Rocket (DBBL)', accountType: 'personal', hint: 'Send Money to the number below, then enter your TrxID.' },
  upay: { id: 'upay', label: 'Upay', accountType: 'personal', hint: 'Send Money to the number below, then enter your TrxID.' },
  sslcommerz: { id: 'sslcommerz', label: 'SSLCommerz (Card / bKash / Nagad)', accountType: 'gateway', hint: 'Pay securely on the SSLCommerz hosted page.' },
};

const bdEnabled = () => S.getSetting('bd_payments_enabled') === '1';
const manualEnabled = () => bdEnabled() && S.getSetting('bd_manual_enabled', '1') === '1';
const sslEnabled = () => bdEnabled() && S.getSetting('sslcommerz_enabled') === '1' && !!(S.getSetting('sslcommerz_store_id') && S.getSetting('sslcommerz_store_password'));

function publicConfig() {
  const num = (k) => S.getSetting(k, '');
  const methods = [];
  if (manualEnabled()) {
    for (const id of ['bkash', 'nagad', 'rocket', 'upay']) {
      const n = num('bd_' + id + '_number');
      if (n) methods.push({ id, label: METHODS[id].label, number: n, accountType: num('bd_' + id + '_type') || METHODS[id].accountType, hint: METHODS[id].hint });
    }
  }
  if (sslEnabled()) methods.push({ id: 'sslcommerz', label: METHODS.sslcommerz.label, hint: METHODS.sslcommerz.hint });
  return {
    enabled: bdEnabled(), methods,
    instructions: S.getSetting('bd_instructions', ''),
    minDepositPoisha: S.getInt('bd_min_deposit_poisha', 1000),
    maxDepositPoisha: S.getInt('bd_max_deposit_poisha', 5000000),
  };
}

/* ---------------- manual mobile-banking deposits ---------------- */
const BD_OPEN_LIMIT = 3;

function cleanBdNumber(v) {
  const n = String(v || '').replace(/[\s-]/g, '').replace(/^\+88/, '0').replace(/^88/, '0');
  if (!/^01[3-9]\d{8}$/.test(n)) throw new HttpError(400, 'invalid_number', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX).');
  return n;
}
function cleanTrx(v) {
  const t = String(v || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6,20}$/.test(t)) throw new HttpError(400, 'invalid_trx', 'TrxID must be 6-20 letters/numbers (copy it from your payment receipt).');
  return t;
}

function createManualDeposit(customer, { method, amountPoisha, senderNumber, trxId }) {
  if (!manualEnabled()) throw new HttpError(503, 'bd_not_enabled', 'Bangladeshi mobile payments are not enabled on this store.');
  if (!METHODS[method] || method === 'sslcommerz') throw new HttpError(400, 'invalid_method', 'Choose bKash, Nagad, Rocket or Upay.');
  const number = S.getSetting('bd_' + method + '_number', '');
  if (!number) throw new HttpError(503, 'method_unavailable', METHODS[method].label + ' is not configured yet.');
  const min = S.getInt('bd_min_deposit_poisha', 1000); const max = S.getInt('bd_max_deposit_poisha', 5000000);
  if (!Number.isInteger(amountPoisha) || amountPoisha < min || amountPoisha > max) {
    throw new HttpError(400, 'invalid_amount', `Deposit must be between ৳${(min / 100).toFixed(2)} and ৳${(max / 100).toLocaleString('en-IN')}.`);
  }
  const sender = cleanBdNumber(senderNumber);
  const trx = cleanTrx(trxId);
  return db.tx(() => {
    const dup = db.get("SELECT id FROM deposits WHERE method = ? AND trx_id = ? AND status IN ('PENDING_REVIEW','SUCCESS')", method, trx);
    if (dup) throw new HttpError(409, 'duplicate_trx', 'This TrxID has already been submitted. One payment can only be used once.');
    const open = db.get("SELECT COUNT(*) AS n FROM deposits WHERE customer_id = ? AND status = 'PENDING_REVIEW' AND created_at > ?", customer.id, Date.now() - 24 * 36e5).n;
    if (open >= BD_OPEN_LIMIT) throw new HttpError(429, 'too_many_open_deposits', 'You already have 3 deposits waiting for review. Please wait for them to be checked.');
    const publicId = 'BDD-' + S.randomToken(6).toUpperCase().replace(/[-_]/g, 'X');
    const r = db.run("INSERT INTO deposits(public_id,customer_id,amount_paise,status,method,sender_number,trx_id,created_at) VALUES (?,?,?,'PENDING_REVIEW',?,?,?,?)",
      publicId, customer.id, amountPoisha, method, sender, trx, Date.now());
    const d = db.get('SELECT * FROM deposits WHERE id = ?', r.lastInsertRowid);
    S.audit('customer:' + customer.id, 'deposit.bd_manual_create', { deposit: publicId, method, amount: amountPoisha }, null);
    return d;
  });
}

function manualView(d) {
  return {
    id: d.public_id, numericId: d.id, kind: 'bd_manual', method: d.method, amountPoisha: d.amount_paise, amountPaise: d.amount_paise,
    status: d.status === 'PENDING_REVIEW' ? 'PENDING_REVIEW' : d.status, credited: !!d.credited,
    senderNumber: d.sender_number, trxId: d.trx_id, createdAt: d.created_at,
    rejectReason: d.status === 'REJECTED' ? d.reject_reason : null,
    reviewedAt: d.reviewed_at, payNumber: d.method ? S.getSetting('bd_' + d.method + '_number', '') : null,
  };
}

/** Admin approves a manual BD deposit -> credit wallet exactly once (same ledger path as UPI). */
function approveManualDeposit(depositId, adminEmail, req) {
  const out = db.tx(() => {
    const d = db.get('SELECT * FROM deposits WHERE id = ?', depositId);
    if (!d) throw new HttpError(404, 'not_found', 'Deposit not found.');
    if (d.status !== 'PENDING_REVIEW') throw new HttpError(409, 'invalid_state', 'This deposit is no longer waiting for review.');
    const claim = db.run("UPDATE deposits SET credited = 1, status = 'SUCCESS', credited_at = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND credited = 0 AND status = 'PENDING_REVIEW'",
      Date.now(), adminEmail, Date.now(), d.id);
    if (claim.changes !== 1) throw new HttpError(409, 'invalid_state', 'This deposit was already reviewed.');
    const bal = W.addLedger({ customerId: d.customer_id, type: 'DEPOSIT', amount: d.amount_paise, refType: 'deposit', refId: d.public_id, note: `BD deposit ${d.public_id} (${METHODS[d.method] ? METHODS[d.method].label : d.method})` });
    return { deposit: db.get('SELECT * FROM deposits WHERE id = ?', d.id), balance: bal };
  });
  S.audit(adminEmail, 'deposit.bd_approve', { deposit: out.deposit.public_id, method: out.deposit.method, amount: out.deposit.amount_paise }, req);
  return out;
}

function rejectManualDeposit(depositId, adminEmail, reason, req) {
  const r = S.cleanStr(reason || '', 300) || 'Payment could not be verified. Please check your TrxID and try again.';
  return db.tx(() => {
    const d = db.get('SELECT * FROM deposits WHERE id = ?', depositId);
    if (!d) throw new HttpError(404, 'not_found', 'Deposit not found.');
    if (d.status !== 'PENDING_REVIEW') throw new HttpError(409, 'invalid_state', 'This deposit is no longer waiting for review.');
    db.run("UPDATE deposits SET status = 'REJECTED', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?", r, adminEmail, Date.now(), d.id);
    S.audit(adminEmail, 'deposit.bd_reject', { deposit: d.public_id, reason: r }, req);
    return db.get('SELECT * FROM deposits WHERE id = ?', d.id);
  });
}

function listPendingReview() {
  return db.all("SELECT d.*, c.discord_username, c.mc_username FROM deposits d JOIN customers c ON c.id = d.customer_id WHERE d.status = 'PENDING_REVIEW' ORDER BY d.created_at ASC")
    .map((d) => ({ ...manualView(d), customer: { id: d.customer_id, discord: d.discord_username, minecraft: d.mc_username } }));
}
function listMyBdDeposits(customerId, limit = 50) {
  return db.all("SELECT * FROM deposits WHERE customer_id = ? AND method IS NOT NULL ORDER BY created_at DESC LIMIT ?", customerId, Math.min(limit, 100)).map(manualView);
}

/* ---------------- SSLCommerz ---------------- */
const sslBase = () => (S.getSetting('sslcommerz_sandbox', '1') === '1' ? 'https://sandbox.sslcommerz.com' : 'https://securepay.sslcommerz.com');
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

async function sslFetch(path, bodyObj) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(sslBase() + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(bodyObj).toString(), signal: ac.signal, redirect: 'error' });
    const text = await r.text();
    try { return JSON.parse(text); } catch (_) { throw new HttpError(502, 'sslcommerz_bad_response', 'Payment gateway returned an unreadable response.'); }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'sslcommerz_network', 'Could not reach the payment gateway. Please try again.');
  } finally { clearTimeout(t); }
}

/** Creates an SSLCommerz session. Returns { gatewayUrl, deposit }. */
async function createSslDeposit(customer, amountPoisha, reqBaseUrl) {
  if (!sslEnabled()) throw new HttpError(503, 'sslcommerz_not_enabled', 'SSLCommerz is not enabled on this store.');
  const min = S.getInt('bd_min_deposit_poisha', 1000); const max = S.getInt('bd_max_deposit_poisha', 5000000);
  if (!Number.isInteger(amountPoisha) || amountPoisha < min || amountPoisha > max) {
    throw new HttpError(400, 'invalid_amount', `Deposit must be between ৳${(min / 100).toFixed(2)} and ৳${(max / 100).toLocaleString('en-IN')}.`);
  }
  const open = db.get("SELECT COUNT(*) AS n FROM deposits WHERE customer_id = ? AND status = 'PENDING' AND method = 'sslcommerz' AND created_at > ?", customer.id, Date.now() - 36e5).n;
  if (open >= 3) throw new HttpError(429, 'too_many_open_deposits', 'You already have 3 unfinished SSLCommerz payments. Please finish or wait for them to expire.');
  const publicId = 'SSL-' + S.randomToken(6).toUpperCase().replace(/[-_]/g, 'X');
  const amountBdt = (amountPoisha / 100).toFixed(2);
  const r = db.run("INSERT INTO deposits(public_id,customer_id,amount_paise,status,method,created_at) VALUES (?,?,?,'PENDING','sslcommerz',?)", publicId, customer.id, amountPoisha, Date.now());
  const id = r.lastInsertRowid;
  try {
    const j = await sslFetch('/gwprocess/v4/api.php', {
      store_id: S.getSetting('sslcommerz_store_id'), store_passwd: S.getSetting('sslcommerz_store_password'),
      total_amount: amountBdt, currency: 'BDT', tran_id: publicId,
      success_url: reqBaseUrl + '/api/payments/sslcommerz/success', fail_url: reqBaseUrl + '/api/payments/sslcommerz/fail',
      cancel_url: reqBaseUrl + '/api/payments/sslcommerz/cancel', ipn_url: reqBaseUrl + '/api/payments/sslcommerz/ipn',
      cus_name: String(customer.mc_username || customer.discord_username || 'Customer').slice(0, 60),
      cus_email: 'customer@' + new URL(reqBaseUrl).hostname, cus_phone: '01XXXXXXXXX',
      shipping_method: 'NO', product_name: 'Minecraft store wallet deposit', product_category: 'Digital goods', product_profile: 'general',
      value_a: String(customer.id),
    });
    if (j.status !== 'SUCCESS' || !j.GatewayPageURL) throw new HttpError(502, 'sslcommerz_failed', 'The payment gateway could not start this payment. Please try again.');
    db.run('UPDATE deposits SET main_transaction_id = ?, payment_link = ? WHERE id = ?', String(j.sessionkey || publicId), j.GatewayPageURL, id);
    return { gatewayUrl: j.GatewayPageURL, deposit: manualView(db.get('SELECT * FROM deposits WHERE id = ?', id)) };
  } catch (e) {
    db.run("UPDATE deposits SET status = 'FAILED', last_error = ? WHERE id = ?", String(e.message).slice(0, 200), id);
    throw e;
  }
}

/** Verifies an SSLCommerz callback/IPN payload. Returns true only for a genuinely paid, correctly signed payment. */
function verifySslPayload(body) {
  const storePass = S.getSetting('sslcommerz_store_password');
  if (!storePass || !body || !body.verify_sign || !body.verify_key) return false;
  const keys = String(body.verify_key).split(',').map((s) => s.trim()).filter(Boolean);
  const parts = keys.map((k) => `${k}=${body[k] !== undefined ? body[k] : ''}`);
  parts.push(`store_passwd=${md5(storePass)}`);
  return S.safeEq(md5(parts.join('&')), String(body.verify_sign));
}

/** Handles a verified SSLCommerz success: credits the wallet exactly once. */
function settleSslDeposit(tranId, body) {
  return db.tx(() => {
    const d = db.get('SELECT * FROM deposits WHERE public_id = ? AND method = ?', String(tranId || '').slice(0, 40), 'sslcommerz');
    if (!d) throw new HttpError(404, 'not_found', 'Payment not found.');
    if (d.credited) return { deposit: d, credited: false };
    const status = String(body.status || '').toUpperCase();
    if (!['VALID', 'VALIDATED'].includes(status)) {
      db.run("UPDATE deposits SET status = ? WHERE id = ? AND credited = 0", status === 'FAILED' ? 'FAILED' : 'EXPIRED', d.id);
      return { deposit: db.get('SELECT * FROM deposits WHERE id = ?', d.id), credited: false };
    }
    const paidMinor = Math.round(parseFloat(String(body.amount || '0')) * 100);
    if (!Number.isFinite(paidMinor) || paidMinor !== d.amount_paise) {
      S.audit('system', 'deposit.ssl_amount_mismatch', { deposit: d.public_id, got: body.amount, want: d.amount_paise });
      throw new HttpError(409, 'amount_mismatch', 'Paid amount does not match this deposit.');
    }
    const claim = db.run("UPDATE deposits SET credited = 1, status = 'SUCCESS', credited_at = ?, trx_id = ? WHERE id = ? AND credited = 0", Date.now(), String(body.bank_tran_id || body.tran_id || '').slice(0, 40) || null, d.id);
    if (claim.changes !== 1) return { deposit: db.get('SELECT * FROM deposits WHERE id = ?', d.id), credited: false };
    W.addLedger({ customerId: d.customer_id, type: 'DEPOSIT', amount: d.amount_paise, refType: 'deposit', refId: d.public_id, note: 'SSLCommerz deposit ' + d.public_id });
    S.audit('system', 'deposit.ssl_success', { deposit: d.public_id, amount: d.amount_paise }, null);
    return { deposit: db.get('SELECT * FROM deposits WHERE id = ?', d.id), credited: true };
  });
}

module.exports = {
  METHODS, bdEnabled, manualEnabled, sslEnabled, publicConfig,
  cleanBdNumber, cleanTrx, createManualDeposit, manualView, approveManualDeposit, rejectManualDeposit, listPendingReview, listMyBdDeposits,
  createSslDeposit, verifySslPayload, settleSslDeposit,
};

'use strict';
// Gift cards: admin creates a code worth X (store currency minor units); the customer
// redeems it into their wallet. Only a SHA-256 hash is stored; a short hint (last 4
// chars) is kept so the admin can recognise a card. Redeem is one-time into the wallet
// and is recorded in gift_card_transactions + the wallet ledger.
const db = require('./db');
const S = require('./secure');
const W = require('./wallet');
const { HttpError } = S;

function genCode() {
  const seg = () => S.randomToken(4).toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 5);
  return `GC-${seg()}-${seg()}-${seg()}`;
}
const hintOf = (code) => '••••' + String(code).slice(-4);

function create({ amountPaise, currency, expiresAt, note }, adminEmail) {
  if (!Number.isInteger(amountPaise) || amountPaise < 100 || amountPaise > 10000000) throw new HttpError(400, 'invalid_amount', 'Gift card value must be between 1.00 and 100,000.00.');
  const cur = String(currency || 'INR').toUpperCase() === 'BDT' ? 'BDT' : 'INR';
  let code; let tries = 0;
  for (;;) {
    code = genCode();
    if (!db.get('SELECT 1 FROM gift_cards WHERE code_hash = ?', S.sha256(code))) break;
    if (++tries > 10) throw new HttpError(500, 'code_collision', 'Could not generate a gift card code.');
  }
  const now = Date.now();
  const r = db.run('INSERT INTO gift_cards(code_hash,code_hint,initial_paise,balance_paise,currency,max_uses,used_count,created_by,note,expires_at,active,created_at,updated_at) VALUES (?,?,?,?,?,?,0,?,?,?,1,?,?)',
    S.sha256(code), hintOf(code), amountPaise, amountPaise, cur, 1, adminEmail, S.cleanStr(note || '', 200) || null, expiresAt || null, now, now);
  db.run('INSERT INTO gift_card_transactions(gift_card_id,amount_paise,balance_after_paise,type,created_at) VALUES (?,?,?,\'CREATE\',?)', r.lastInsertRowid, amountPaise, amountPaise, now);
  return { code, card: view(db.get('SELECT * FROM gift_cards WHERE id = ?', r.lastInsertRowid)) };
}

function view(g) {
  return {
    id: g.id, hint: g.code_hint, initialPaise: g.initial_paise, balancePaise: g.balance_paise,
    currency: g.currency, active: !!g.active && g.balance_paise > 0, usedCount: g.used_count,
    expiresAt: g.expires_at, createdAt: g.created_at, createdBy: g.created_by, note: g.note,
    redeemed: g.balance_paise === 0,
  };
}
const listAdmin = (limit = 100) => db.all('SELECT * FROM gift_cards ORDER BY created_at DESC LIMIT ?', Math.min(limit, 300)).map(view);

/** Redeem into wallet. Returns the credited amount. The card is burned in the same tx. */
function redeem(customerId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!/^GC-[A-Z0-9-]{8,24}$/.test(code)) throw new HttpError(400, 'invalid_code', 'Enter the gift card code exactly as shown (GC-XXXXX-XXXXX-XXXXX).');
  return db.tx(() => {
    const g = db.get('SELECT * FROM gift_cards WHERE code_hash = ?', S.sha256(code));
    if (!g || !g.active) throw new HttpError(404, 'not_found', 'That gift card does not exist.');
    if (g.expires_at && g.expires_at < Date.now()) throw new HttpError(410, 'expired', 'That gift card has expired.');
    if (g.balance_paise <= 0 || g.used_count >= (g.max_uses || 1)) throw new HttpError(409, 'already_redeemed', 'That gift card has already been redeemed.');
    const claim = db.run('UPDATE gift_cards SET balance_paise = 0, used_count = used_count + 1, updated_at = ? WHERE id = ? AND balance_paise > 0', Date.now(), g.id);
    if (claim.changes !== 1) throw new HttpError(409, 'already_redeemed', 'That gift card has already been redeemed.');
    const bal = W.addLedger({ customerId, type: 'ADJUSTMENT', amount: g.initial_paise, refType: 'giftcard', refId: g.code_hint, note: 'Gift card redeemed' });
    db.run('INSERT INTO gift_card_transactions(gift_card_id,customer_id,amount_paise,balance_after_paise,type,created_at) VALUES (?,?,?,0,\'REDEEM\',?)', g.id, customerId, g.initial_paise, Date.now());
    S.audit('customer:' + customerId, 'giftcard.redeem', { card: g.id, amount: g.initial_paise });
    return { amountPaise: g.initial_paise, currency: g.currency, balancePaise: bal };
  });
}

function deactivate(id, adminEmail, req) {
  const g = db.get('SELECT * FROM gift_cards WHERE id = ?', id);
  if (!g) throw new HttpError(404, 'not_found', 'Gift card not found.');
  db.run('UPDATE gift_cards SET active = 0, updated_at = ? WHERE id = ?', Date.now(), id);
  S.audit(adminEmail, 'giftcard.deactivate', { card: id }, req);
}

module.exports = { create, view, listAdmin, redeem, deactivate, genCode };

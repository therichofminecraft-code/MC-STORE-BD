'use strict';
const express = require('express');
const db = require('../lib/db');
const S = require('../lib/secure');
const MP = require('../lib/mainpanel');
const C = require('./common');
const { HttpError } = S;

const r = express.Router();
const DEFAULT_MAIN = 'https://mkweb-panel.onrender.com';
let busy = false;

r.get('/status', (req, res) => {
  res.json({ configured: C.configured(), standalone: !S.getSetting('main_panel_id'), defaultMainUrl: DEFAULT_MAIN, contractConfirmed: !!MP.getContract().confirmed });
});

/** Optional legacy path: link an existing Main Panel with its one-time code (kept for compatibility). */
async function setupWithMainPanel(req, b, publicUrl) {
  const code = S.cleanStr(b.code, 128, { allowEmpty: false, name: 'Setup code' });
  const origin = MP.validateMainUrl(b.mainUrl || DEFAULT_MAIN);
  const passHash = await S.hashPassword(b.password);
  const reg = await MP.redeemSetupCode(origin, code, publicUrl);   // single-use code is burned here
  db.tx(() => {
    S.setSetting('main_url', reg.origin); S.setSetting('main_panel_id', reg.panelId); S.setSetting('main_secret', reg.secret);
    S.setSetting('public_url', publicUrl); S.setSetting('store_name', 'MC Store BD'); S.setSetting('default_colour', 'blue');
    S.setSetting('store_currency', b.currency === 'BDT' ? 'BDT' : 'INR');
    S.setSetting('mp_state', 'OK'); S.setSetting('mp_last_ok_at', Date.now());
    db.run('DELETE FROM admin');
    db.run('INSERT INTO admin(id,email,password_hash,created_at,updated_at) VALUES (1,?,?,?,?)', reg.ownerEmail, passHash, Date.now(), Date.now());
    S.setSetting('setup_complete', '1');
  });
  S.audit(reg.ownerEmail, 'setup.complete', { panelId: reg.panelId }, req);
  MP.pushServerInfo().catch(() => {});
  return reg.ownerEmail;
}

/** MC Store BD default: NO activation code and NO Main Panel needed. The store runs standalone
 *  (BD manual/SSLCommerz payments, Minecraft plugin, Discord login all work). If a Main Panel
 *  code is supplied it is linked as well, so the India UPI flow keeps working too. */
async function setupStandalone(req, b, publicUrl) {
  const email = S.cleanStr(b.email, 200, { allowEmpty: false, name: 'Admin email' }).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid_email', 'Enter a valid admin email address.');
  const passHash = await S.hashPassword(b.password);
  const storeName = S.cleanStr(b.storeName || 'MC Store BD', 60) || 'MC Store BD';
  db.tx(() => {
    S.setSetting('public_url', publicUrl); S.setSetting('store_name', storeName); S.setSetting('default_colour', 'blue');
    S.setSetting('store_currency', b.currency === 'BDT' ? 'BDT' : 'INR');
    S.setSetting('mp_state', 'STANDALONE'); S.setSetting('mp_last_error', null);
    db.run('DELETE FROM admin');
    db.run('INSERT INTO admin(id,email,password_hash,created_at,updated_at) VALUES (1,?,?,?,?)', email, passHash, Date.now(), Date.now());
    S.setSetting('setup_complete', '1');
  });
  S.audit(email, 'setup.standalone_complete', {}, req);
  return email;
}

r.post('/redeem', C.ah(async (req, res) => {
  if (C.configured()) throw new HttpError(409, 'already_configured', 'This panel is already set up.');
  S.rateGuard('setup', S.clientIp(req), 10, 15 * 60 * 1000);
  if (busy) throw new HttpError(409, 'busy', 'Setup is already running.');
  busy = true;
  try {
    const b = req.body || {};
    S.checkPasswordStrength(b.password);
    if (b.password !== b.passwordConfirm) throw new HttpError(400, 'password_mismatch', 'Passwords do not match.');
    let publicUrl = S.cleanStr(b.publicUrl, 300, { allowEmpty: false, name: 'Public URL' });
    try {
      const u = new URL(publicUrl);
      const local = ['localhost', '127.0.0.1'].includes(u.hostname);
      if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('scheme');
      publicUrl = u.origin;
    } catch (_) { throw new HttpError(400, 'invalid_url', 'Public URL must be this site\'s https:// address.'); }
    // Activation code is OPTIONAL in MC Store BD: only when a code is supplied do we
    // link a Main Panel (India UPI flow). With no code the store runs fully standalone.
    const hasCode = typeof b.code === 'string' && b.code.trim().length > 0;
    const adminEmail = hasCode ? await setupWithMainPanel(req, b, publicUrl) : await setupStandalone(req, b, publicUrl);
    const old = S.loadSession(req, 'admin'); if (old) db.run('DELETE FROM sessions WHERE id = ?', old.id);
    S.createSession(req, res, 'admin', 1);
    res.json({ ok: true, adminEmail, standalone: !hasCode });
  } finally { busy = false; }
}));

/** Dedicated activation-free endpoint (same handler, clearer name for the new wizard). */
r.post('/standalone', C.ah(async (req, res) => {
  if (C.configured()) throw new HttpError(409, 'already_configured', 'This panel is already set up.');
  S.rateGuard('setup', S.clientIp(req), 10, 15 * 60 * 1000);
  if (busy) throw new HttpError(409, 'busy', 'Setup is already running.');
  busy = true;
  try {
    const b = req.body || {};
    S.checkPasswordStrength(b.password);
    if (b.password !== b.passwordConfirm) throw new HttpError(400, 'password_mismatch', 'Passwords do not match.');
    let publicUrl = S.cleanStr(b.publicUrl, 300, { allowEmpty: false, name: 'Public URL' });
    try {
      const u = new URL(publicUrl);
      const local = ['localhost', '127.0.0.1'].includes(u.hostname);
      if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('scheme');
      publicUrl = u.origin;
    } catch (_) { throw new HttpError(400, 'invalid_url', 'Public URL must be this site\'s https:// address.'); }
    const adminEmail = await setupStandalone(req, b, publicUrl);
    const old = S.loadSession(req, 'admin'); if (old) db.run('DELETE FROM sessions WHERE id = ?', old.id);
    S.createSession(req, res, 'admin', 1);
    res.json({ ok: true, adminEmail, standalone: true });
  } finally { busy = false; }
}));

module.exports = r;

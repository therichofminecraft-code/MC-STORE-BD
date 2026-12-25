'use strict';
// Support tickets: customers open threads from their account (optionally tied to an
// order); admin replies from the dashboard. Statuses: OPEN / IN_PROGRESS /
// WAITING_CUSTOMER / RESOLVED / CLOSED. Every message is a row; nothing is deleted.
const db = require('./db');
const S = require('./secure');
const { HttpError } = S;

const STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'];
const CATEGORIES = ['general', 'payment', 'delivery', 'account', 'other'];

function newPublicId() {
  for (let i = 0; i < 5; i++) {
    const id = 'TKT-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    if (!db.get('SELECT 1 FROM tickets WHERE public_id = ?', id)) return id;
  }
  throw new HttpError(500, 'id_collision', 'Could not allocate a ticket id.');
}

function create(customerId, { subject, body, category, orderId }) {
  const subj = S.cleanStr(subject, 140, { allowEmpty: false, name: 'Subject' });
  const msg = S.cleanStr(body, 3000, { allowEmpty: false, name: 'Message' });
  const cat = CATEGORIES.includes(category) ? category : 'general';
  let oid = null;
  if (orderId) {
    const o = db.get('SELECT id FROM orders WHERE public_id = ? AND customer_id = ?', String(orderId).slice(0, 30), customerId);
    if (!o) throw new HttpError(404, 'not_found', 'That order does not belong to you.');
    oid = o.id;
  }
  return db.tx(() => {
    const now = Date.now();
    const r = db.run('INSERT INTO tickets(public_id,customer_id,subject,category,status,priority,order_id,created_at,updated_at,last_reply_at) VALUES (?,?,?,?,\'OPEN\',\'normal\',?,?,?,?)',
      newPublicId(), customerId, subj, cat, oid, now, now, now);
    db.run('INSERT INTO ticket_messages(ticket_id,author_type,author_id,body,created_at) VALUES (?,\'customer\',?,?,?)', r.lastInsertRowid, String(customerId), msg, now);
    return detail(db.get('SELECT * FROM tickets WHERE id = ?', r.lastInsertRowid));
  });
}

function own(customerId, publicId) {
  const t = db.get('SELECT * FROM tickets WHERE public_id = ? AND customer_id = ?', String(publicId).slice(0, 30), customerId);
  if (!t) throw new HttpError(404, 'not_found', 'Ticket not found.');
  return t;
}
function detail(t) {
  const msgs = db.all('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC, id ASC', t.id)
    .map((m) => ({ id: m.id, authorType: m.author_type, body: m.body, createdAt: m.created_at }));
  const c = db.get('SELECT discord_username, mc_username FROM customers WHERE id = ?', t.customer_id);
  const ord = t.order_id ? db.get('SELECT public_id FROM orders WHERE id = ?', t.order_id) : null;
  return {
    id: t.public_id, subject: t.subject, category: t.category, status: t.status, priority: t.priority,
    orderId: ord ? ord.public_id : null, createdAt: t.created_at, updatedAt: t.updated_at, lastReplyAt: t.last_reply_at,
    customer: c ? (c.mc_username || c.discord_username || 'Customer') : 'Customer', customerId: t.customer_id, messages: msgs,
  };
}
const listMine = (customerId) => db.all('SELECT * FROM tickets WHERE customer_id = ? ORDER BY updated_at DESC LIMIT 50', customerId).map((t) => detail(t));
const listAdmin = ({ status, q } = {}) => {
  const w = []; const p = [];
  if (status && STATUSES.includes(status)) { w.push('status = ?'); p.push(status); }
  if (q) { w.push('(subject LIKE ? OR public_id LIKE ?)'); const l = '%' + String(q).slice(0, 40).replace(/[%_]/g, '') + '%'; p.push(l, l); }
  const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
  return db.all(`SELECT * FROM tickets ${where} ORDER BY last_reply_at DESC LIMIT 100`, ...p).map(detail);
};

function replyCustomer(customerId, publicId, body) {
  const msg = S.cleanStr(body, 3000, { allowEmpty: false, name: 'Message' });
  return db.tx(() => {
    const t = own(customerId, publicId);
    if (['RESOLVED', 'CLOSED'].includes(t.status)) throw new HttpError(409, 'ticket_closed', 'This ticket is closed. Open a new one if you still need help.');
    const now = Date.now();
    db.run('INSERT INTO ticket_messages(ticket_id,author_type,author_id,body,created_at) VALUES (?,\'customer\',?,?,?)', t.id, String(customerId), msg, now);
    db.run("UPDATE tickets SET status = 'OPEN', updated_at = ?, last_reply_at = ? WHERE id = ?", now, now, t.id);
    return detail(db.get('SELECT * FROM tickets WHERE id = ?', t.id));
  });
}
function replyAdmin(publicId, body, adminEmail, req, status) {
  const msg = S.cleanStr(body, 3000, { allowEmpty: false, name: 'Message' });
  return db.tx(() => {
    const t = db.get('SELECT * FROM tickets WHERE public_id = ?', String(publicId).slice(0, 30));
    if (!t) throw new HttpError(404, 'not_found', 'Ticket not found.');
    const now = Date.now();
    db.run('INSERT INTO ticket_messages(ticket_id,author_type,author_id,body,created_at) VALUES (?,\'admin\',?,?,?)', t.id, adminEmail, msg, now);
    const st = STATUSES.includes(status) ? status : 'WAITING_CUSTOMER';
    db.run('UPDATE tickets SET status = ?, updated_at = ?, last_reply_at = ? WHERE id = ?', st, now, now, t.id);
    S.audit(adminEmail, 'ticket.reply', { ticket: t.public_id, status: st }, req);
    return detail(db.get('SELECT * FROM tickets WHERE id = ?', t.id));
  });
}
function setStatus(publicId, status, adminEmail, req) {
  if (!STATUSES.includes(status)) throw new HttpError(400, 'invalid_status', 'Unknown ticket status.');
  const t = db.get('SELECT * FROM tickets WHERE public_id = ?', String(publicId).slice(0, 30));
  if (!t) throw new HttpError(404, 'not_found', 'Ticket not found.');
  db.run('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?', status, Date.now(), t.id);
  S.audit(adminEmail, 'ticket.status', { ticket: t.public_id, status }, req);
  return detail(db.get('SELECT * FROM tickets WHERE id = ?', t.id));
}

module.exports = { create, own, detail, listMine, listAdmin, replyCustomer, replyAdmin, setStatus, STATUSES, CATEGORIES };

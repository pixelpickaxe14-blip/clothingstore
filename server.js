const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(path.join(__dirname, 'store.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT, email TEXT UNIQUE, pass TEXT, role TEXT DEFAULT 'customer');
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER, expires INTEGER);
CREATE TABLE IF NOT EXISTS logins(user_id INTEGER, at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, name TEXT, price INTEGER, image TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, user_id INTEGER, address TEXT, phone TEXT, items TEXT, total INTEGER, status TEXT DEFAULT 'Placed', at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
try { db.exec("ALTER TABLE products ADD COLUMN category TEXT DEFAULT 'New arrivals'"); } catch {}
db.exec('CREATE TABLE IF NOT EXISTS sections(name TEXT PRIMARY KEY, image TEXT)');
try { db.exec('ALTER TABLE sessions ADD COLUMN seen INTEGER DEFAULT 0'); } catch {}
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const matches = (pw, stored) =>
  crypto.timingSafeEqual(Buffer.from(hash(pw, stored.split(':')[0])), Buffer.from(stored));
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (ADMIN_EMAIL && ADMIN_PASSWORD) {
  run(`INSERT INTO users(name,email,pass,role) VALUES('Admin',?,?,'admin')
       ON CONFLICT(email) DO UPDATE SET pass=excluded.pass, role='admin'`,
    ADMIN_EMAIL.toLowerCase(), hash(ADMIN_PASSWORD));
}
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const token = req => (req.headers.cookie || '').match(/(?:^|; )sid=([a-f0-9]+)/)?.[1];
app.use((req, res, next) => {
  req.user = one(`SELECT u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id
                  WHERE s.token=? AND s.expires>?`, token(req) || '', Date.now());
  if (req.user) run('UPDATE sessions SET seen=? WHERE token=?', Date.now(), token(req));
  next();
});
const need = role => (req, res, next) =>
  !req.user ? res.status(401).json({ error: 'Please log in first.' })
  : role && req.user.role !== role ? res.status(403).json({ error: 'Admins only.' })
  : next();
function login(res, userId) {
  const t = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', t, userId, Date.now() + 7 * 864e5);
  run('INSERT INTO logins(user_id) VALUES(?)', userId);
  res.cookie('sid', t, { httpOnly: true, sameSite: 'strict', maxAge: 7 * 864e5,
    secure: process.env.NODE_ENV === 'production' });
  res.json({ ok: true });
}
const text = v => String(v ?? '').trim();
app.post('/api/signup', (req, res) => {
  const name = text(req.body.name), email = text(req.body.email).toLowerCase(), pw = String(req.body.password || '');
  if (!name || !email.includes('@') || pw.length < 8)
    return res.status(400).json({ error: 'Enter a name, a valid email and a password of 8+ characters.' });
  if (one('SELECT 1 FROM users WHERE email=?', email))
    return res.status(409).json({ error: 'That email already has an account. Log in instead.' });
  login(res, run('INSERT INTO users(name,email,pass) VALUES(?,?,?)', name, email, hash(pw)).lastInsertRowid);
});
app.post('/api/login', (req, res) => {
  const u = one('SELECT * FROM users WHERE email=?', text(req.body.email).toLowerCase());
  if (!u || !matches(String(req.body.password || ''), u.pass))
    return res.status(401).json({ error: 'Wrong email or password.' });
  login(res, u.id);
});
app.post('/api/logout', (req, res) => {
  run('DELETE FROM sessions WHERE token=?', token(req) || '');
  res.clearCookie('sid').json({ ok: true });
});
app.get('/api/me', (req, res) => res.json(req.user || null));
app.get('/api/products', (req, res) => res.json(q('SELECT * FROM products WHERE active=1 ORDER BY id DESC')));
app.post('/api/orders', need(), (req, res) => {
  const address = text(req.body.address), phone = text(req.body.phone);
  const items = [];
  for (const i of Array.isArray(req.body.items) ? req.body.items : []) {
    const p = one('SELECT name,price FROM products WHERE id=? AND active=1', Number(i?.id) || 0);
    const qty = Number(i?.qty);
    if (p && Number.isInteger(qty) && qty > 0 && qty <= 20) items.push({ ...p, qty });
  }
  if (!items.length || !address || !phone)
    return res.status(400).json({ error: 'Add items, an address and a phone number.' });
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  run('INSERT INTO orders(user_id,address,phone,items,total) VALUES(?,?,?,?,?)',
    req.user.id, address, phone, JSON.stringify(items), total);
  res.json({ total });
});
app.get('/api/sections', (req, res) =>
  res.json(Object.fromEntries(q('SELECT name,image FROM sections').map(s => [s.name, s.image]))));
app.post('/api/admin/sections', need('admin'), (req, res) => {
  const name = text(req.body.category), image = text(req.body.image);
  if (!name || !image) return res.status(400).json({ error: 'Choose a section and add a photo.' });
  run('INSERT INTO sections VALUES(?,?) ON CONFLICT(name) DO UPDATE SET image=excluded.image', name, image);
  res.json({ ok: true });
});
app.post('/api/admin/upload', need('admin'),
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }), (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length)
    return res.status(400).json({ error: 'Choose a JPG, PNG or WebP photo.' });
  const fs = require('node:fs'), dir = path.join(__dirname, 'public', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const file = crypto.randomUUID() + '.' + req.get('content-type').split('/')[1];
  fs.writeFileSync(path.join(dir, file), req.body);
  res.json({ url: '/uploads/' + file });
});
app.post('/api/admin/products', need('admin'), (req, res) => {
  const name = text(req.body.name), price = Number(req.body.price), image = text(req.body.image);
  if (!name || !Number.isInteger(price) || price <= 0)
    return res.status(400).json({ error: 'Enter a name and a whole-number price.' });
  run('INSERT INTO products(name,price,image,category) VALUES(?,?,?,?)', name, price, image, text(req.body.category) || 'New arrivals');
  res.json({ ok: true });
});
app.delete('/api/admin/products/:id', need('admin'), (req, res) => {
  run('UPDATE products SET active=0 WHERE id=?', Number(req.params.id) || 0);
  res.json({ ok: true });
});
app.patch('/api/admin/orders/:id', need('admin'), (req, res) => {
  if (!['Placed', 'Delivered', 'Cancelled'].includes(req.body.status))
    return res.status(400).json({ error: 'Unknown status.' });
  run('UPDATE orders SET status=? WHERE id=?', req.body.status, Number(req.params.id) || 0);
  res.json({ ok: true });
});
app.get('/api/admin/stats', need('admin'), (req, res) => res.json({
  ...one(`SELECT
    (SELECT COUNT(*) FROM users WHERE role='customer') AS customers,
    (SELECT COUNT(DISTINCT l.user_id) FROM logins l JOIN users u ON u.id=l.user_id WHERE u.role='customer') AS loggedIn,
    (SELECT COUNT(*) FROM orders WHERE status!='Cancelled') AS orderCount,
    (SELECT COALESCE(SUM(total),0) FROM orders WHERE status='Delivered') AS sales`),
  users: q(`SELECT u.name, u.email,
      (SELECT COUNT(*) FROM logins WHERE user_id=u.id) AS logins,
      (SELECT MAX(at) FROM logins WHERE user_id=u.id) AS lastLogin,
      EXISTS(SELECT 1 FROM sessions WHERE user_id=u.id AND seen>? AND expires>?) AS active
    FROM users u WHERE u.role='customer' ORDER BY active DESC, lastLogin DESC`, Date.now() - 180000, Date.now()),
  orders: q('SELECT o.*,u.name,u.email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id DESC'),
}));
app.listen(process.env.PORT || 3000, () => console.log('Open http://localhost:' + (process.env.PORT || 3000)));

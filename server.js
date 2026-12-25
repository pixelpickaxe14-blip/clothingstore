const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !anonKey || !serviceKey) {
  throw new Error('Missing SUPABASE_URL, SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY environment variable.');
}
const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const auth = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const text = v => String(v ?? '').trim();
const fail = (res, status, message) => res.status(status).json({ error: message });
async function currentUser(req, res, next) {
  try {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) { req.user = null; return next(); }
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) { req.user = null; return next(); }
    const { data: profile, error: profileError } = await db.from('profiles')
      .select('id,name,email,role').eq('id', data.user.id).maybeSingle();
    if (profileError) throw profileError;
    req.user = profile ? { ...profile } : null;
    if (req.user) await db.from('profiles').update({ last_seen: new Date().toISOString() }).eq('id', req.user.id);
    next();
  } catch (e) { next(e); }
}
app.use('/api', currentUser);
const need = role => (req, res, next) => {
  if (!req.user) return fail(res, 401, 'Please log in first.');
  if (role && req.user.role !== role) return fail(res, 403, 'Admins only.');
  next();
};
async function issueSession(res, userId, email, password) {
  const { data, error } = await auth.auth.signInWithPassword({ email, password });
  if (error || !data.session) return fail(res, 401, error?.message || 'Could not start your session.');
  await db.from('login_events').insert({ user_id: userId });
  return res.json({ ok: true, access_token: data.session.access_token, user: { id: userId } });
}
app.post('/api/signup', async (req, res, next) => {
  try {
    const name = text(req.body.name), email = text(req.body.email).toLowerCase(), password = String(req.body.password || '');
    if (!name || !email.includes('@') || password.length < 8) return fail(res, 400, 'Enter a name, valid email and password of 8+ characters.');
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { name } });
    if (error) return fail(res, 409, error.message);
    const { error: pErr } = await db.from('profiles').insert({ id: data.user.id, name, email, role: 'customer' });
    if (pErr) return fail(res, 500, pErr.message);
    await issueSession(res, data.user.id, email, password);
  } catch (e) { next(e); }
});
app.post('/api/login', async (req, res, next) => {
  try {
    const email = text(req.body.email).toLowerCase(), password = String(req.body.password || '');
    const { data, error } = await auth.auth.signInWithPassword({ email, password });
    if (error || !data.user) return fail(res, 401, 'Wrong email or password.');
    const { data: profile, error: pErr } = await db.from('profiles').select('id,name,email,role').eq('id', data.user.id).maybeSingle();
    if (pErr) throw pErr;
    if (!profile) return fail(res, 403, 'Your account profile is not set up. Contact the shop administrator.');
    await db.from('login_events').insert({ user_id: profile.id });
    res.json({ ok: true, access_token: data.session.access_token, user: profile });
  } catch (e) { next(e); }
});
app.post('/api/logout', (req, res) => res.json({ ok: true }));
app.get('/api/me', (req, res) => res.json(req.user || null));
app.get('/api/products', async (req, res, next) => {
  try {
    const { data, error } = await db.from('products').select('*').eq('active', true).order('created_at', { ascending: false });
    if (error) throw error;
    res.json(data || []);
  } catch (e) { next(e); }
});
app.get('/api/sections', async (req, res, next) => {
  try {
    const { data, error } = await db.from('sections').select('name,image');
    if (error) throw error;
    res.json(Object.fromEntries((data || []).map(s => [s.name, s.image])));
  } catch (e) { next(e); }
});
app.post('/api/orders', need(), async (req, res, next) => {
  try {
    const address = text(req.body.address), phone = text(req.body.phone), requested = Array.isArray(req.body.items) ? req.body.items : [];
    if (!address || !phone || !requested.length) return fail(res, 400, 'Add items, a delivery address and a phone number.');
    const ids = requested.map(i => String(i?.id || ''));
    const { data: products, error } = await db.from('products').select('id,name,price').in('id', ids).eq('active', true);
    if (error) throw error;
    const items = [];
    for (const i of requested) {
      const p = products.find(x => x.id === i.id);
      const qty = Number(i.qty);
      if (p && Number.isInteger(qty) && qty > 0 && qty <= 20) items.push({ name: p.name, price: p.price, qty });
    }
    if (!items.length) return fail(res, 400, 'Your cart has no valid products.');
    const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
    const { error: insertError } = await db.from('orders').insert({ user_id: req.user.id, address, phone, items, total });
    if (insertError) throw insertError;
    res.json({ total });
  } catch (e) { next(e); }
});
app.post('/api/admin/sections', need('admin'), async (req, res, next) => {
  try {
    const name = text(req.body.category), image = text(req.body.image);
    if (!name || !image) return fail(res, 400, 'Choose a section and add a photo.');
    const { error } = await db.from('sections').upsert({ name, image });
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.post('/api/admin/upload', need('admin'), express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return fail(res, 400, 'Choose a JPG, PNG or WebP photo.');
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[req.get('content-type')];
    if (!ext) return fail(res, 400, 'Only JPG, PNG and WebP photos are supported.');
    const file = crypto.randomUUID() + '.' + ext;
    const { error } = await db.storage.from('product-images').upload(file, req.body, { contentType: req.get('content-type'), upsert: false });
    if (error) throw error;
    const { data } = db.storage.from('product-images').getPublicUrl(file);
    res.json({ url: data.publicUrl });
  } catch (e) { next(e); }
});
app.post('/api/admin/products', need('admin'), async (req, res, next) => {
  try {
    const name = text(req.body.name), price = Number(req.body.price), image = text(req.body.image);
    if (!name || !Number.isInteger(price) || price <= 0) return fail(res, 400, 'Enter a name and a whole-number price.');
    const { error } = await db.from('products').insert({ name, price, image, category: text(req.body.category) || 'New arrivals' });
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.delete('/api/admin/products/:id', need('admin'), async (req, res, next) => {
  try {
    const { error } = await db.from('products').update({ active: false }).eq('id', req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.patch('/api/admin/orders/:id', need('admin'), async (req, res, next) => {
  try {
    if (!['Placed', 'Delivered', 'Cancelled'].includes(req.body.status)) return fail(res, 400, 'Unknown status.');
    const { error } = await db.from('orders').update({ status: req.body.status }).eq('id', req.params.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.get('/api/admin/stats', need('admin'), async (req, res, next) => {
  try {
    const [usersR, loginsR, ordersR] = await Promise.all([
      db.from('profiles').select('id,name,email,role,last_seen').eq('role', 'customer'),
      db.from('login_events').select('user_id,created_at').order('created_at', { ascending: false }),
      db.from('orders').select('*, profiles(name,email)').order('created_at', { ascending: false })
    ]);
    if (usersR.error) throw usersR.error;
    if (loginsR.error) throw loginsR.error;
    if (ordersR.error) throw ordersR.error;
    const users = usersR.data || [], logins = loginsR.data || [], orders = ordersR.data || [];
    const recent = Date.now() - 180000;
    const customers = users.length;
    const loggedIn = new Set(logins.map(x => x.user_id)).size;
    res.json({
      customers, loggedIn,
      orderCount: orders.filter(o => o.status !== 'Cancelled').length,
      sales: orders.filter(o => o.status === 'Delivered').reduce((s, o) => s + o.total, 0),
      users: users.map(u => ({ name: u.name, email: u.email, logins: logins.filter(l => l.user_id === u.id).length,
        lastLogin: logins.find(l => l.user_id === u.id)?.created_at || null, active: !!u.last_seen && new Date(u.last_seen).getTime() > recent })),
      orders: orders.map(o => ({ ...o, name: o.profiles?.name || '', email: o.profiles?.email || '', at: o.created_at }))
    });
  } catch (e) { next(e); }
});
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Server error: ' + (process.env.NODE_ENV === 'development' ? err.message : 'Please check the server configuration.') });
});
if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log('Mama Dukan running on port ' + port));
}
module.exports = app;

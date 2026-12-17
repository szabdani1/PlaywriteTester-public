// "Trailhead": a small demo shop (single-page web app + JSON API in one process)
// used to exercise PlaywriteTester before real projects are connected.
// No dependencies. All state is in memory; POST /api/reset restores the baseline.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';

const PORT = Number(process.env.PORT ?? 5180);
/** The card fields are served from a second origin (PORT + 1), like a payment provider's iframe. */
const CARD_PORT = PORT + 1;
const PUBLIC = join(import.meta.dirname, 'public');

const products = [
  { id: 1, name: 'Trail Runner', category: 'footwear', price: 129, color: '#ef6c57', sizes: ['39', '40', '41', '42', '43', '44', '45'], description: 'A light trail shoe with a grippy sole for muddy weekends.' },
  { id: 2, name: 'City Backpack', category: 'bags', price: 89, color: '#4f8fe6', description: 'A 22 L everyday pack with a padded laptop sleeve.' },
  { id: 3, name: 'Thermo Bottle', category: 'kitchen', price: 29, color: '#43b48a', description: 'Keeps drinks hot for 12 hours or cold for 24.' },
  { id: 4, name: 'Rain Shell', category: 'clothing', price: 159, color: '#9b7be8', sizes: ['XS', 'S', 'M', 'L', 'XL'], description: 'Waterproof, breathable and packs into its own pocket.' },
  { id: 5, name: 'Wool Beanie', category: 'clothing', price: 24, color: '#e8a93c', description: 'Soft merino wool that does not itch.' },
  { id: 6, name: 'Camp Mug', category: 'kitchen', price: 18, color: '#d9668f', description: 'Enamel mug that survives campfires and dishwashers.' },
  { id: 7, name: 'Day Pack 20L', category: 'bags', price: 69, color: '#3f9fb5', description: 'Minimal hiking pack with a hydration sleeve.' },
  { id: 8, name: 'Approach Shoe', category: 'footwear', price: 149, color: '#7c8a99', sizes: ['39', '40', '41', '42', '43', '44', '45'], description: 'Sticky rubber for scrambling to the crag.' },
];
const users = [{ email: 'demo@shop.test', password: 'demo1234', name: 'Demo User' }];
const PROMOS = { WEEKEND10: 0.1 };
const COUNTRIES = ['Hungary', 'Austria', 'Germany', 'Czechia', 'Slovakia'];

let sessions = new Map(); // sid → { cart: [], promo, user }
let orders = [];
let nextLine = 1;

// ── helpers ──────────────────────────────────────────────────────────────

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const readBody = async (req) => {
  let data = '';
  for await (const chunk of req) data += chunk;
  try {
    return data ? JSON.parse(data) : {};
  } catch {
    return {};
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 100) / 100;

function session(req, res) {
  const sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (sid && sessions.has(sid)) return sessions.get(sid);
  const id = randomBytes(12).toString('hex');
  const s = { cart: [], promo: null, user: null };
  sessions.set(id, s);
  res.setHeader('set-cookie', `sid=${id}; Path=/; HttpOnly; SameSite=Lax`);
  return s;
}

function cartView(s) {
  const items = s.cart.map((line) => {
    const p = products.find((x) => x.id === line.productId);
    return { id: line.id, productId: p.id, name: p.name, color: p.color, size: line.size, price: p.price, qty: line.qty, total: p.price * line.qty };
  });
  const subtotal = items.reduce((sum, i) => sum + i.total, 0);
  const discount = s.promo ? round(subtotal * PROMOS[s.promo]) : 0;
  return { items, count: items.reduce((n, i) => n + i.qty, 0), subtotal, promo: s.promo, discount, total: round(subtotal - discount) };
}

function shippingFor(delivery, amount) {
  if (delivery === 'express') return 12.9;
  return amount >= 100 ? 0 : 4.9;
}

function validateOrder(body) {
  const errors = {};
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email ?? '')) errors.email = 'Enter a valid email address.';
  if (!body.name?.trim()) errors.name = 'Enter your full name.';
  if (!body.address?.trim()) errors.address = 'Enter your street address.';
  if (!body.city?.trim()) errors.city = 'Enter your city.';
  if (!/^\d{4,5}$/.test(body.postalCode ?? '')) errors.postalCode = 'Postal code must be 4–5 digits.';
  if (!COUNTRIES.includes(body.country)) errors.country = 'Choose a country.';
  if (!['standard', 'express'].includes(body.delivery)) errors.delivery = 'Choose a delivery option.';
  if (!['card', 'invoice'].includes(body.payment)) errors.payment = 'Choose a payment method.';
  if (body.payment === 'card' && !/^\d{16}$/.test((body.cardNumber ?? '').replace(/\s/g, '')))
    errors.cardNumber = 'Card number must be 16 digits.';
  if (body.terms !== true) errors.terms = 'You must accept the terms.';
  return errors;
}

// ── API ──────────────────────────────────────────────────────────────────

async function api(req, res, url) {
  const s = session(req, res);
  const path = url.pathname;
  const method = req.method;
  let m;

  if (path === '/api/products' && method === 'GET') {
    await sleep(150);
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const category = url.searchParams.get('category') ?? '';
    const sort = url.searchParams.get('sort') ?? 'featured';
    let list = products.filter(
      (p) => (!q || p.name.toLowerCase().includes(q)) && (!category || p.category === category),
    );
    if (sort === 'price-asc') list = [...list].sort((a, b) => a.price - b.price);
    if (sort === 'price-desc') list = [...list].sort((a, b) => b.price - a.price);
    return json(res, 200, list);
  }
  if ((m = /^\/api\/products\/(\d+)$/.exec(path)) && method === 'GET') {
    const p = products.find((x) => x.id === Number(m[1]));
    return p ? json(res, 200, p) : json(res, 404, { error: 'Product not found' });
  }

  if (path === '/api/cart' && method === 'GET') return json(res, 200, cartView(s));
  if (path === '/api/cart/items' && method === 'POST') {
    const { productId, size = null, qty = 1 } = await readBody(req);
    const p = products.find((x) => x.id === productId);
    if (!p) return json(res, 404, { error: 'Unknown product' });
    if (p.sizes && !p.sizes.includes(size)) return json(res, 400, { error: 'Choose a size' });
    const quantity = Math.max(1, Math.min(10, Number(qty) || 1));
    const existing = s.cart.find((l) => l.productId === p.id && l.size === size);
    if (existing) existing.qty = Math.min(10, existing.qty + quantity);
    else s.cart.push({ id: nextLine++, productId: p.id, size, qty: quantity });
    return json(res, 201, cartView(s));
  }
  if ((m = /^\/api\/cart\/items\/(\d+)$/.exec(path))) {
    const line = s.cart.find((l) => l.id === Number(m[1]));
    if (!line) return json(res, 404, { error: 'Not in cart' });
    if (method === 'PATCH') {
      const { qty } = await readBody(req);
      line.qty = Math.max(1, Math.min(10, Number(qty) || 1));
      return json(res, 200, cartView(s));
    }
    if (method === 'DELETE') {
      s.cart = s.cart.filter((l) => l !== line);
      return json(res, 200, cartView(s));
    }
  }
  if (path === '/api/cart/promo' && method === 'POST') {
    const code = String((await readBody(req)).code ?? '').trim().toUpperCase();
    if (!PROMOS[code]) return json(res, 400, { error: `"${code || ' '}" is not a valid promo code.` });
    s.promo = code;
    return json(res, 200, cartView(s));
  }

  if (path === '/api/orders' && method === 'POST') {
    const body = await readBody(req);
    const cart = cartView(s);
    if (cart.items.length === 0) return json(res, 400, { errors: { cart: 'Your cart is empty.' } });
    const errors = validateOrder(body);
    if (Object.keys(errors).length) return json(res, 400, { errors });
    await sleep(300);
    const shipping = shippingFor(body.delivery, cart.total);
    const order = {
      id: randomBytes(3).toString('hex').toUpperCase(),
      user: s.user,
      email: body.email,
      name: body.name.trim(),
      address: `${body.address}, ${body.postalCode} ${body.city}, ${body.country}`,
      delivery: body.delivery,
      payment: body.payment,
      items: cart.items,
      subtotal: cart.subtotal,
      discount: cart.discount,
      shipping,
      total: round(cart.total + shipping),
      createdAt: Date.now(),
    };
    orders.push(order);
    s.cart = [];
    s.promo = null;
    return json(res, 201, order);
  }
  if ((m = /^\/api\/orders\/([A-F0-9]+)$/.exec(path)) && method === 'GET') {
    const order = orders.find((o) => o.id === m[1]);
    return order ? json(res, 200, order) : json(res, 404, { error: 'Order not found' });
  }
  if (path === '/api/orders' && method === 'GET') {
    if (!s.user) return json(res, 401, { error: 'Sign in to see your orders' });
    return json(res, 200, orders.filter((o) => o.user === s.user).reverse());
  }

  if (path === '/api/me' && method === 'GET') {
    const user = users.find((u) => u.email === s.user);
    return json(res, 200, { user: user ? { email: user.email, name: user.name } : null });
  }
  if (path === '/api/login' && method === 'POST') {
    const { email, password } = await readBody(req);
    await sleep(200);
    const user = users.find((u) => u.email === String(email ?? '').trim().toLowerCase() && u.password === password);
    if (!user) return json(res, 401, { error: 'Invalid email or password.' });
    s.user = user.email;
    console.log(`signed in: ${user.email}`);
    return json(res, 200, { user: { email: user.email, name: user.name } });
  }
  if (path === '/api/logout' && method === 'POST') {
    s.user = null;
    return json(res, 200, { ok: true });
  }

  if (path === '/api/reset' && method === 'POST') {
    sessions = new Map();
    orders = [];
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'Not found' });
}

// ── static files + SPA fallback ──────────────────────────────────────────

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
    if (url.pathname === '/card.html') return json(res, 404, { error: 'Not found' }); // only on the card origin
    // Files have an extension; every other path is a client-side route.
    const file = extname(url.pathname) ? url.pathname.slice(1) : 'index.html';
    const body = await readFile(join(PUBLIC, file));
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    json(res, 404, { error: 'Not found' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`demo-shop listening on http://localhost:${PORT}`));

// ── card fields origin ───────────────────────────────────────────────────

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== '/card') return json(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(await readFile(join(PUBLIC, 'card.html')));
}).listen(CARD_PORT, '127.0.0.1', () => console.log(`demo-shop card fields on http://127.0.0.1:${CARD_PORT}/card`));

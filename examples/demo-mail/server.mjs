// "Mailbox": a small demo email app (single-page web app + JSON API in one
// process) to try PlaywriteTester on: sign-in with a password and a 2FA code,
// an inbox, reading, writing and deleting messages. Signed in like an OIDC
// app: no session cookie; the page keeps a Bearer token (with expires_at) in
// sessionStorage and sends it with every call. No dependencies; all state is in
// memory; POST /api/reset puts it back.
import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';

const PORT = Number(process.env.PORT ?? 5190);
const PUBLIC = join(import.meta.dirname, 'public');

/** totp: the 2FA setup key (an authenticator app set up with it shows the codes). */
const USERS = [
  { email: 'anna@mail.test', password: 'anna-pass-1', name: 'Anna Berg', totp: 'JBSWY3DPEHPK3PXP' },
  { email: 'ben@mail.test', password: 'ben-pass-1', name: 'Ben Carter', totp: 'KRSXG5CTMVRXEZLU' },
  { email: 'carol@mail.test', password: 'carol-pass-1', name: 'Carol Diaz' },
];

/** Bearer tokens → the signed-in user and when the token expires (ms); half-signed-in (password done, code to come) → the user. */
let tokens = new Map();
let pending = new Map();
/** How long a token lasts (like an OIDC access token). */
const TOKEN_MS = 15 * 60_000;
let messages = [];
/** The last code time step each user signed in with: like real sites, a code works once. */
const usedSteps = new Map();

function seed() {
  const at = Date.now() - 3_600_000;
  messages = USERS.map((u, i) => ({
    id: randomBytes(4).toString('hex'),
    from: 'team@mail.test',
    fromName: 'Mailbox team',
    to: u.email,
    subject: 'Welcome to Mailbox',
    body: `Hi ${u.name.split(' ')[0]}, this is your inbox. Write to anyone at mail.test.`,
    at: at + i,
    read: false,
  }));
}
seed();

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

/** The user of the request's Bearer token, if it's valid. */
function bearer(req) {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const t = token && tokens.get(token);
  if (!t || t.exp < Date.now()) return null;
  return t.email;
}

/** A signed-in user's token, as an OIDC client keeps it (access_token, expires_at in seconds, profile). */
function signedIn(user) {
  const access_token = randomBytes(24).toString('hex');
  const exp = Date.now() + TOKEN_MS;
  tokens.set(access_token, { email: user.email, exp });
  return { access_token, token_type: 'Bearer', expires_at: Math.floor(exp / 1000), profile: publicUser(user) };
}

const userOf = (email) => USERS.find((u) => u.email === String(email ?? '').trim().toLowerCase());
const publicUser = (u) => ({ email: u.email, name: u.name });

// ── two-step sign-in (RFC 6238 codes) ────────────────────────────────────

function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of text.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | alphabet.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32(secret)).update(counter).digest();
  const o = mac[mac.length - 1] & 0x0f;
  const n = ((mac[o] & 0x7f) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

/** The code of now (or the step before or after: clocks differ a little), never one used before. */
function codeOk(user, code) {
  const now = Math.floor(Date.now() / 30_000);
  for (const step of [now - 1, now, now + 1]) {
    if (codeAt(user.totp, step) === String(code ?? '').trim() && step > (usedSteps.get(user.email) ?? -1)) {
      usedSteps.set(user.email, step);
      return true;
    }
  }
  return false;
}

// ── API ──────────────────────────────────────────────────────────────────

async function api(req, res, url) {
  const me = bearer(req);
  const path = url.pathname;
  const method = req.method;
  let m;

  if (path === '/api/me' && method === 'GET') {
    const user = userOf(me);
    return json(res, 200, { user: user ? publicUser(user) : null });
  }
  if (path === '/api/login' && method === 'POST') {
    const { email, password } = await readBody(req);
    await sleep(200);
    const user = userOf(email);
    if (!user || user.password !== password) return json(res, 401, { error: 'Wrong email or password.' });
    if (user.totp) {
      const ticket = randomBytes(12).toString('hex');
      pending.set(ticket, user.email);
      return json(res, 200, { twoFactor: true, pending: ticket });
    }
    return json(res, 200, signedIn(user));
  }
  if (path === '/api/login/code' && method === 'POST') {
    const { code, pending: ticket } = await readBody(req);
    const user = userOf(pending.get(ticket));
    if (!user) return json(res, 400, { error: 'Sign in with your email and password first.' });
    if (!codeOk(user, code)) return json(res, 401, { error: 'That code is not right, or it was already used. Wait for the next one.' });
    pending.delete(ticket);
    console.log(`signed in with a code: ${user.email}`);
    return json(res, 200, signedIn(user));
  }
  if (path === '/api/logout' && method === 'POST') {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (token) tokens.delete(token);
    return json(res, 200, { ok: true });
  }
  if (path === '/api/reset' && method === 'POST') {
    tokens = new Map();
    pending = new Map();
    seed();
    return json(res, 200, { ok: true });
  }

  // Everything below is the signed-in user's mail.
  if (!me) return json(res, 401, { error: 'Sign in first.' });

  if (path === '/api/messages' && method === 'GET') {
    const box = url.searchParams.get('box') === 'sent' ? 'sent' : 'inbox';
    const list = messages.filter((x) => (box === 'sent' ? x.from === me : x.to === me)).sort((a, b) => b.at - a.at);
    return json(res, 200, list);
  }
  if (path === '/api/messages' && method === 'POST') {
    const { to, subject, body } = await readBody(req);
    await sleep(250);
    if (!String(subject ?? '').trim()) return json(res, 422, { error: 'Give the message a subject.' });
    const recipient = userOf(to);
    if (!recipient) return json(res, 404, { error: 'No user with that email.', code: 'user_not_found' });
    const sender = userOf(me);
    const message = { id: randomBytes(4).toString('hex'), from: sender.email, fromName: sender.name, to: recipient.email, subject: String(subject).trim(), body: String(body ?? ''), at: Date.now(), read: false };
    messages.push(message);
    console.log(`message sent: ${message.subject} → ${recipient.email}`);
    return json(res, 201, { id: message.id });
  }
  if ((m = /^\/api\/messages\/([a-f0-9]+)$/.exec(path))) {
    const message = messages.find((x) => x.id === m[1] && (x.to === me || x.from === me));
    if (!message) return json(res, 404, { error: 'That message is gone.' });
    if (method === 'GET') {
      if (message.to === me) message.read = true;
      return json(res, 200, message);
    }
    if (method === 'DELETE') {
      messages = messages.filter((x) => x !== message);
      return json(res, 200, { ok: true });
    }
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
    // Files have an extension; every other path is a page of the app.
    const file = extname(url.pathname) ? url.pathname.slice(1) : 'index.html';
    const body = await readFile(join(PUBLIC, file));
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    json(res, 404, { error: 'Not found' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`demo-mail listening on http://localhost:${PORT}`));

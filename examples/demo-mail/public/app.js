// Mailbox: the demo email app's pages (sign-in with a 2FA code, inbox, sent,
// a message, writing one). Signed in like an OIDC client: the token is in
// sessionStorage and goes with every call as a Bearer token. Plain JavaScript,
// no build.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const main = $('#main');
let me = null;

/** Where the signed-in user's token is kept, as oidc-client keeps it. */
const TOKEN_KEY = 'oidc.user:mailbox';
/** The token, while it hasn't expired. */
function token() {
  try {
    const user = JSON.parse(sessionStorage.getItem(TOKEN_KEY) ?? 'null');
    if (user && user.expires_at * 1000 > Date.now()) return user.access_token;
  } catch {
    /* not a token */
  }
  sessionStorage.removeItem(TOKEN_KEY);
  return null;
}

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(token() ? { authorization: `Bearer ${token()}` } : {}) };
    res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status >= 500 ? `The server is having trouble (HTTP ${res.status}). Try again later.` : (data.error ?? `HTTP ${res.status}`));
  return data;
}

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 4000);
}

function when(at) {
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-GB');
}

// ── router ───────────────────────────────────────────────────────────────

const routes = [
  [/^\/login$/, loginPage],
  [/^\/(inbox)?$/, () => listPage('inbox')],
  [/^\/sent$/, () => listPage('sent')],
  [/^\/compose$/, composePage],
  [/^\/message\/([a-f0-9]+)$/, messagePage],
];

function navigate(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  render();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.origin !== location.origin || a.target) return;
  e.preventDefault();
  navigate(a.pathname + a.search);
});
addEventListener('popstate', render);

async function refreshMe() {
  me = (await api('/api/me').catch(() => ({ user: null }))).user;
  $('#nav').hidden = !me;
  $('#who').innerHTML = me ? `<span>${esc(me.email)}</span><button type="button" id="sign-out" class="button">Sign out</button>` : '';
  if (me) {
    $('#sign-out').onclick = async () => {
      await api('/api/logout', { method: 'POST' }).catch(() => {});
      sessionStorage.removeItem(TOKEN_KEY);
      await refreshMe();
      navigate('/login');
    };
  }
}

async function render() {
  const path = location.pathname;
  for (const a of document.querySelectorAll('#nav a')) a.toggleAttribute('aria-current', a.pathname === path || (a.pathname === '/inbox' && path === '/'));
  for (const [re, page] of routes) {
    const m = re.exec(path);
    if (m) {
      if (page !== loginPage && !me) return navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true });
      return page(...m.slice(1));
    }
  }
  main.innerHTML = '<section class="card"><h1>Not found</h1><p><a href="/inbox">Back to the inbox</a></p></section>';
}

// ── pages ────────────────────────────────────────────────────────────────

function loginPage() {
  document.title = 'Sign in · Mailbox';
  if (me) return navigate('/inbox', { replace: true });
  const next = new URLSearchParams(location.search).get('next') || '/inbox';
  main.innerHTML = `
    <section class="card narrow">
      <h1>Sign in</h1>
      <form id="login-form" class="stack" novalidate>
        <label class="field">Email <input name="email" type="email" class="input" autocomplete="username" /></label>
        <label class="field">Password <input name="password" type="password" class="input" autocomplete="current-password" /></label>
        <div id="login-error" class="alert" role="alert" hidden></div>
        <button type="submit" class="button button--primary">Sign in</button>
      </form>
      <p class="hint">Demo: anna@mail.test / anna-pass-1 and ben@mail.test / ben-pass-1 (with a 2FA code), carol@mail.test / carol-pass-1.</p>
    </section>`;
  const form = $('#login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const answer = await api('/api/login', { method: 'POST', body: { email: form.elements.email.value, password: form.elements.password.value } });
      if (answer.twoFactor) return codeStep(next, answer.pending);
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify(answer));
      await refreshMe();
      navigate(next);
    } catch (err) {
      $('#login-error').hidden = false;
      $('#login-error').textContent = err.message;
      form.elements.password.value = '';
    } finally {
      button.disabled = false;
    }
  });
}

/** The second step of signing in: the authenticator app's code. */
function codeStep(next, ticket) {
  main.innerHTML = `
    <section class="card narrow">
      <h1>Two-step sign-in</h1>
      <p class="hint">Enter the 6-digit code from your authenticator app.</p>
      <form id="code-form" class="stack" novalidate>
        <label class="field">Code <input name="code" class="input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" /></label>
        <div id="code-error" class="alert" role="alert" hidden></div>
        <button type="submit" class="button button--primary">Verify</button>
      </form>
    </section>`;
  const form = $('#code-form');
  form.elements.code.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const user = await api('/api/login/code', { method: 'POST', body: { code: form.elements.code.value, pending: ticket } });
      sessionStorage.setItem(TOKEN_KEY, JSON.stringify(user));
      await refreshMe();
      navigate(next);
    } catch (err) {
      $('#code-error').hidden = false;
      $('#code-error').textContent = err.message;
      form.elements.code.value = '';
    }
  });
}

async function listPage(box) {
  document.title = `${box === 'sent' ? 'Sent' : 'Inbox'} · Mailbox`;
  main.innerHTML = `<section class="card"><h1>${box === 'sent' ? 'Sent' : 'Inbox'}</h1><div id="list" class="empty">Loading…</div></section>`;
  let list = [];
  try {
    list = await api(`/api/messages?box=${box}`);
  } catch (err) {
    $('#list').innerHTML = `<div class="alert" role="alert">${esc(err.message)}</div>`;
    return;
  }
  $('#list').outerHTML = list.length
    ? `<ul class="list" aria-label="${box === 'sent' ? 'Sent messages' : 'Messages'}">${list
        .map(
          (m) => `<li><a href="/message/${m.id}" class="${box === 'inbox' && !m.read ? 'unread' : ''}"><span class="from">${esc(box === 'sent' ? `To: ${m.to}` : m.fromName)}</span><span class="subject">${esc(m.subject)}</span><span class="when">${when(m.at)}</span></a></li>`,
        )
        .join('')}</ul>`
    : `<p class="empty">${box === 'sent' ? 'Nothing sent yet.' : 'No messages.'}</p>`;
}

async function messagePage(id) {
  main.innerHTML = '<section class="card"><p class="empty">Loading…</p></section>';
  let m;
  try {
    m = await api(`/api/messages/${id}`);
  } catch (err) {
    main.innerHTML = `<section class="card"><div class="alert" role="alert">${esc(err.message)}</div><p><a href="/inbox">Back to the inbox</a></p></section>`;
    return;
  }
  document.title = `${m.subject} · Mailbox`;
  main.innerHTML = `
    <article class="card">
      <h1>${esc(m.subject)}</h1>
      <div class="meta">From ${esc(m.fromName)} &lt;${esc(m.from)}&gt; · to ${esc(m.to)} · ${when(m.at)}</div>
      <div class="body">${esc(m.body)}</div>
      <div class="row" style="margin-top:20px">
        <a class="button" href="/compose?to=${encodeURIComponent(m.from)}&subject=${encodeURIComponent(`Re: ${m.subject}`)}">Reply</a>
        <button type="button" id="delete" class="button">Delete</button>
      </div>
    </article>`;
  $('#delete').onclick = async () => {
    try {
      await api(`/api/messages/${id}`, { method: 'DELETE' });
      toast('Message deleted');
      navigate('/inbox');
    } catch (err) {
      toast(err.message);
    }
  };
}

function composePage() {
  document.title = 'Write · Mailbox';
  const params = new URLSearchParams(location.search);
  main.innerHTML = `
    <section class="card">
      <h1>New message</h1>
      <form id="compose-form" class="stack" novalidate>
        <label class="field">To <input name="to" type="email" class="input" autocomplete="off" value="${esc(params.get('to') ?? '')}" /></label>
        <label class="field">Subject <input name="subject" class="input" autocomplete="off" value="${esc(params.get('subject') ?? '')}" /></label>
        <label class="field">Message <textarea name="body" class="input"></textarea></label>
        <div id="compose-error" class="alert" role="alert" hidden></div>
        <div class="row"><button type="submit" class="button button--primary">Send</button><a href="/inbox" class="button">Cancel</a></div>
      </form>
    </section>`;
  const form = $('#compose-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    $('#compose-error').hidden = true;
    try {
      await api('/api/messages', { method: 'POST', body: { to: form.elements.to.value, subject: form.elements.subject.value, body: form.elements.body.value } });
      toast('Message sent');
      navigate('/sent');
    } catch (err) {
      $('#compose-error').hidden = false;
      $('#compose-error').textContent = `Couldn't send the message: ${err.message}`;
    } finally {
      button.disabled = false;
    }
  });
}

refreshMe().then(render);

// Trailhead demo shop: a small single-page app with history routing.
// Deliberately framework-free so the markup Playwright sees is easy to follow.

const app = document.getElementById('app');
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const money = (n) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(n);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const CATEGORIES = [['', 'All'], ['footwear', 'Footwear'], ['bags', 'Bags'], ['kitchen', 'Kitchen'], ['clothing', 'Clothing']];
const SORTS = [['featured', 'Featured'], ['price-asc', 'Price: low to high'], ['price-desc', 'Price: high to low']];
const COUNTRIES = ['Hungary', 'Austria', 'Germany', 'Czechia', 'Slovakia'];
/** Card fields live on another origin (the demo server's PORT + 1), like a payment provider's. */
const CARD_ORIGIN = `${location.protocol}//${location.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1'}:${Number(location.port || 80) + 1}`;

// ── API ──────────────────────────────────────────────────────────────────

class HttpError extends Error {
  constructor(status, body) {
    super(body?.error ?? `The shop is having trouble (HTTP ${status}). Please try again.`);
    this.status = status;
    this.body = body;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the shop. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, res.status >= 500 ? undefined : data);
  return data;
}

// ── shared state: signed-in user + cart badge ────────────────────────────

let me = null;

function setCartCount(n) {
  $('#cart-count').textContent = n;
  $('#cart-link').setAttribute('aria-label', `Cart, ${n} item${n === 1 ? '' : 's'}`);
}

async function refreshCart() {
  try {
    setCartCount((await api('/api/cart')).count);
  } catch {
    /* the badge is not critical */
  }
}

async function refreshMe() {
  try {
    me = (await api('/api/me')).user;
  } catch {
    me = null;
  }
  const link = $('#account-link');
  link.textContent = me ? 'Account' : 'Sign in';
  link.href = me ? '/account' : '/login';
}

// ── toasts ───────────────────────────────────────────────────────────────

function toast(message, { tone = 'ok', link } = {}) {
  const el = document.createElement('div');
  el.className = `toast toast--${tone}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span>${esc(message)}</span>${link ? `<a href="${link.href}">${esc(link.label)}</a>` : ''}`;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 4000);
}

// ── router ───────────────────────────────────────────────────────────────

const routes = [
  [/^\/$/, catalogView],
  [/^\/product\/(\d+)$/, productView],
  [/^\/cart$/, cartView],
  [/^\/checkout$/, checkoutView],
  [/^\/order\/([A-F0-9]+)$/, orderView],
  [/^\/login$/, loginView],
  [/^\/account$/, accountView],
  [/^\/packing$/, packingView],
  [/^\/gift-cards$/, giftCardsView],
  [/^\/help$/, helpView],
  [/^\/status$/, statusView],
  [/^\/stores$/, storesView],
];

let renderSeq = 0;

async function render() {
  const seq = ++renderSeq;
  // Each view gets a fresh root, so its event listeners disappear with it.
  const root = document.createElement('div');
  root.className = 'view';
  app.firstElementChild?.dispatchEvent(new Event('pwt:dispose'));
  app.replaceChildren(root);
  // Views check current() after awaiting, so a slow response never paints over a newer page.
  const ctx = { root, current: () => seq === renderSeq };
  closeMenu();
  for (const [re, view] of routes) {
    const m = re.exec(location.pathname);
    if (m) return view(ctx, ...m.slice(1));
  }
  notFoundView(ctx);
}

function navigate(to, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  window.scrollTo(0, 0);
  render();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || a.target || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
  const url = new URL(a.href);
  if (url.origin !== location.origin) return;
  e.preventDefault();
  navigate(url.pathname + url.search);
});
window.addEventListener('popstate', render);

// Mobile menu
const menuButton = $('.menu-toggle');
function closeMenu() {
  document.body.classList.remove('menu-open');
  menuButton.setAttribute('aria-expanded', 'false');
  // The category menu also opens on focus; let it close after a choice.
  if (document.activeElement?.closest('.nav-menu')) document.activeElement.blur();
}
menuButton.addEventListener('click', () => {
  const open = !document.body.classList.contains('menu-open');
  document.body.classList.toggle('menu-open', open);
  menuButton.setAttribute('aria-expanded', String(open));
});

// ── views ────────────────────────────────────────────────────────────────

function setTitle(title) {
  document.title = `${title} · Trailhead`;
}

function errorBox(message, retry = true) {
  return `<div class="alert" role="alert"><span>${esc(message)}</span>${
    retry ? '<button type="button" class="button button--small" data-retry>Retry</button>' : ''
  }</div>`;
}

async function catalogView(ctx) {
  setTitle('Shop');
  const params = new URLSearchParams(location.search);
  const state = {
    q: params.get('q') ?? '',
    category: params.get('category') ?? '',
    sort: params.get('sort') ?? 'featured',
  };

  ctx.root.innerHTML = `
    <section class="hero">
      <h1>Gear for the weekend</h1>
      <p>Everything you need for two days outside. <a href="/gift-cards">Gift cards →</a></p>
    </section>
    <div class="filters">
      <input type="search" id="search" class="input" placeholder="Search products" aria-label="Search products" value="${esc(state.q)}" />
      <div class="chips" role="group" aria-label="Category">
        ${CATEGORIES.map(([v, l]) => `<button type="button" class="chip" data-cat="${v}" aria-pressed="${v === state.category}">${l}</button>`).join('')}
      </div>
      <div class="sort">
        <label for="sort">Sort by</label>
        <select id="sort" class="input">
          ${SORTS.map(([v, l]) => `<option value="${v}" ${v === state.sort ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
    </div>
    <div id="status"></div>
    <p id="result-count" class="muted" aria-live="polite"></p>
    <ul id="products" class="grid" aria-label="Products"></ul>`;

  const load = async () => {
    const qs = new URLSearchParams();
    if (state.q) qs.set('q', state.q);
    if (state.category) qs.set('category', state.category);
    if (state.sort !== 'featured') qs.set('sort', state.sort);
    history.replaceState(null, '', `/${qs.size ? `?${qs}` : ''}`);
    $('#status').innerHTML = '';
    $('#result-count').textContent = '';
    $('#products').innerHTML = '<li class="card skeleton"></li>'.repeat(4);
    $('#products').setAttribute('aria-busy', 'true');
    try {
      const list = await api(`/api/products?${qs}`);
      if (!ctx.current()) return;
      $('#result-count').textContent = `${list.length} product${list.length === 1 ? '' : 's'}`;
      $('#products').innerHTML = list.length
        ? list.map(productCard).join('')
        : '<li class="empty">No products match your search.</li>';
    } catch (err) {
      if (!ctx.current()) return;
      $('#products').innerHTML = '';
      $('#status').innerHTML = errorBox(err.message);
    } finally {
      $('#products')?.removeAttribute('aria-busy');
    }
  };

  let debounce;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      // The user may have left the catalog meanwhile; a late search must not rewrite their URL.
      if (!ctx.current()) return;
      state.q = e.target.value.trim();
      load();
    }, 250);
  });
  $('.chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cat]');
    if (!chip) return;
    state.category = chip.dataset.cat;
    $$('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    load();
  });
  $('#sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    load();
  });
  ctx.root.addEventListener('click', onCatalogClick);
  ctx.root.addEventListener('click', (e) => e.target.closest('[data-retry]') && load());

  await load();
}

async function onCatalogClick(e) {
  const button = e.target.closest('[data-add]');
  if (!button || location.pathname !== '/') return;
  button.disabled = true;
  try {
    const cart = await api('/api/cart/items', { method: 'POST', body: { productId: Number(button.dataset.add), qty: 1 } });
    setCartCount(cart.count);
    toast(`${button.dataset.name} added to your cart`, { link: { href: '/cart', label: 'View cart' } });
  } catch (err) {
    toast(err.message, { tone: 'error' });
  } finally {
    button.disabled = false;
  }
}

function productCard(p) {
  const action = p.sizes
    ? `<a class="button" href="/product/${p.id}">Choose size</a>`
    : `<button type="button" class="button" data-add="${p.id}" data-name="${esc(p.name)}" aria-label="Add ${esc(p.name)} to cart">Add to cart</button>`;
  return `<li class="card">
    <a href="/product/${p.id}" class="thumb" style="background:${p.color}" tabindex="-1" aria-hidden="true"></a>
    <h2 class="card__title"><a href="/product/${p.id}">${esc(p.name)}</a></h2>
    <p class="price">${money(p.price)}</p>
    ${action}
  </li>`;
}

async function productView(ctx, id) {
  setTitle('Product');
  ctx.root.innerHTML = '<a href="/" class="back">← Back to shop</a><div class="detail skeleton-block"></div>';
  let p;
  try {
    p = await api(`/api/products/${id}`);
  } catch (err) {
    if (!ctx.current()) return;
    ctx.root.innerHTML = `<a href="/" class="back">← Back to shop</a>${
      err.status === 404 ? '<h1>Product not found</h1><p class="muted">It may have been removed.</p>' : errorBox(err.message, false)
    }`;
    return;
  }
  if (!ctx.current()) return;
  setTitle(p.name);

  ctx.root.innerHTML = `
    <a href="/" class="back">← Back to shop</a>
    <article class="detail">
      <div class="detail__image" style="background:${p.color}"></div>
      <div class="detail__body">
        <p class="eyebrow">${esc(p.category)}</p>
        <h1>${esc(p.name)}</h1>
        <p class="price price--large">${money(p.price)}</p>
        <p class="muted">${esc(p.description)}</p>
        <form id="add-form" class="stack" novalidate>
          ${
            p.sizes
              ? `<label class="field">Size
                  <select name="size" class="input" aria-describedby="size-error">
                    <option value="">Choose a size</option>
                    ${p.sizes.map((s) => `<option value="${s}">${s}</option>`).join('')}
                  </select>
                </label>
                <p class="field-error" id="size-error" hidden>Please choose a size.</p>`
              : ''
          }
          <div class="field">Quantity
            <div class="stepper">
              <button type="button" class="stepper__btn" data-step="-1" aria-label="Decrease quantity">−</button>
              <input name="qty" class="input" type="number" min="1" max="10" value="1" aria-label="Quantity" />
              <button type="button" class="stepper__btn" data-step="1" aria-label="Increase quantity">+</button>
            </div>
          </div>
          <button type="submit" class="button button--primary">Add to cart</button>
        </form>
        <p class="stock">✓ In stock · ships in 1–2 days</p>
      </div>
    </article>`;

  const form = $('#add-form');
  const qty = form.elements.qty;
  form.addEventListener('click', (e) => {
    const step = e.target.closest('[data-step]');
    if (step) qty.value = Math.max(1, Math.min(10, Number(qty.value || 1) + Number(step.dataset.step)));
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const size = form.elements.size?.value ?? null;
    if (p.sizes && !size) {
      $('#size-error').hidden = false;
      form.elements.size.setAttribute('aria-invalid', 'true');
      form.elements.size.focus();
      return;
    }
    $('#size-error')?.setAttribute('hidden', '');
    form.elements.size?.removeAttribute('aria-invalid');
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const n = Number(qty.value) || 1;
      const cart = await api('/api/cart/items', { method: 'POST', body: { productId: p.id, size, qty: n } });
      setCartCount(cart.count);
      toast(`Added ${n} × ${p.name} to your cart`, { link: { href: '/cart', label: 'View cart' } });
    } catch (err) {
      toast(err.message, { tone: 'error' });
    } finally {
      button.disabled = false;
    }
  });
}

async function cartView(ctx) {
  setTitle('Cart');
  ctx.root.innerHTML = '<h1>Your cart</h1><div id="cart" class="skeleton-block"></div>';
  let cart;
  try {
    cart = await api('/api/cart');
  } catch (err) {
    if (ctx.current()) $('#cart').outerHTML = errorBox(err.message, false);
    return;
  }
  if (!ctx.current()) return;

  const draw = () => {
    setCartCount(cart.count);
    if (cart.items.length === 0) {
      $('#cart').outerHTML = `<div id="cart" class="empty-state">
        <p>Your cart is empty.</p><a href="/" class="button button--primary">Continue shopping</a></div>`;
      return;
    }
    $('#cart').outerHTML = `<div id="cart" class="cart">
      <ul class="cart-lines" aria-label="Cart items">
        ${cart.items
          .map(
            (i) => `<li class="cart-line" data-line="${i.id}">
              <div class="swatch" style="background:${i.color}"></div>
              <div class="cart-line__info">
                <a href="/product/${i.productId}">${esc(i.name)}</a>
                <p class="muted">${i.size ? `Size ${esc(i.size)} · ` : ''}${money(i.price)}</p>
              </div>
              <div class="stepper">
                <button type="button" class="stepper__btn" data-qty="${i.qty - 1}" aria-label="Decrease quantity of ${esc(i.name)}" ${i.qty <= 1 ? 'disabled' : ''}>−</button>
                <input class="input" type="number" min="1" max="10" value="${i.qty}" aria-label="Quantity of ${esc(i.name)}" />
                <button type="button" class="stepper__btn" data-qty="${i.qty + 1}" aria-label="Increase quantity of ${esc(i.name)}" ${i.qty >= 10 ? 'disabled' : ''}>+</button>
              </div>
              <p class="line-total">${money(i.total)}</p>
              <button type="button" class="link-button" data-remove aria-label="Remove ${esc(i.name)}">Remove</button>
            </li>`,
          )
          .join('')}
      </ul>
      <aside class="summary" aria-label="Order summary">
        <form id="promo-form" class="promo">
          <div class="field"><label for="promo-code">Promo code</label>
            <div class="row"><input id="promo-code" name="code" class="input" placeholder="e.g. WEEKEND10" value="${esc(cart.promo ?? '')}" />
            <button type="submit" class="button">Apply</button></div>
          </div>
          <p id="promo-msg" class="field-msg" role="status"></p>
        </form>
        <dl class="totals">
          <dt>Subtotal</dt><dd>${money(cart.subtotal)}</dd>
          ${cart.discount ? `<dt>Discount (${esc(cart.promo)})</dt><dd>−${money(cart.discount)}</dd>` : ''}
          <dt class="totals__grand">Total</dt><dd class="totals__grand" data-testid="cart-total">${money(cart.total)}</dd>
        </dl>
        <a href="/checkout" class="button button--primary button--block">Checkout</a>
      </aside>
    </div>`;
  };

  const update = async (fn) => {
    try {
      cart = await fn();
      draw();
    } catch (err) {
      toast(err.message, { tone: 'error' });
    }
  };

  ctx.root.addEventListener('click', (e) => {
    if (location.pathname !== '/cart') return;
    const line = e.target.closest('[data-line]')?.dataset.line;
    if (!line) return;
    const qtyBtn = e.target.closest('[data-qty]');
    if (qtyBtn) update(() => api(`/api/cart/items/${line}`, { method: 'PATCH', body: { qty: Number(qtyBtn.dataset.qty) } }));
    if (e.target.closest('[data-remove]')) update(() => api(`/api/cart/items/${line}`, { method: 'DELETE' }));
  });
  ctx.root.addEventListener('change', (e) => {
    const line = e.target.closest('[data-line]')?.dataset.line;
    if (line && location.pathname === '/cart')
      update(() => api(`/api/cart/items/${line}`, { method: 'PATCH', body: { qty: Number(e.target.value) } }));
  });
  ctx.root.addEventListener('submit', async (e) => {
    if (e.target.id !== 'promo-form') return;
    e.preventDefault();
    const code = e.target.elements.code.value;
    try {
      cart = await api('/api/cart/promo', { method: 'POST', body: { code } });
      draw();
      $('#promo-msg').textContent = `${cart.promo} applied: 10% off.`;
      $('#promo-msg').className = 'field-msg field-msg--ok';
    } catch (err) {
      $('#promo-msg').textContent = err.message;
      $('#promo-msg').className = 'field-msg field-msg--error';
    }
  });

  draw();
}

async function checkoutView(ctx) {
  setTitle('Checkout');
  ctx.root.innerHTML = '<h1>Checkout</h1><div class="skeleton-block"></div>';
  let cart;
  try {
    cart = await api('/api/cart');
  } catch (err) {
    if (ctx.current()) ctx.root.innerHTML = `<h1>Checkout</h1>${errorBox(err.message, false)}`;
    return;
  }
  if (!ctx.current()) return;
  if (cart.items.length === 0) return navigate('/cart', { replace: true });

  const field = (name, label, attrs = '') => `
    <label class="field">${label}
      <input name="${name}" class="input" ${attrs} aria-describedby="err-${name}" />
      <span class="field-error" id="err-${name}" hidden></span>
    </label>`;

  ctx.root.innerHTML = `
    <h1>Checkout</h1>
    <div class="checkout">
      <form id="checkout-form" class="stack" novalidate>
        <fieldset><legend>Contact</legend>
          ${field('email', 'Email', `type="email" autocomplete="email" value="${esc(me?.email ?? '')}"`)}
        </fieldset>
        <fieldset><legend>Shipping address</legend>
          ${field('name', 'Full name', `autocomplete="name" value="${esc(me?.name ?? '')}"`)}
          ${field('address', 'Street address', 'autocomplete="street-address"')}
          <div class="row row--fields">
            ${field('postalCode', 'Postal code', 'inputmode="numeric" autocomplete="postal-code"')}
            ${field('city', 'City', 'autocomplete="address-level2"')}
          </div>
          <label class="field">Country
            <select name="country" class="input" aria-describedby="err-country">
              <option value="">Choose a country</option>
              ${COUNTRIES.map((c) => `<option>${c}</option>`).join('')}
            </select>
            <span class="field-error" id="err-country" hidden></span>
          </label>
        </fieldset>
        <fieldset><legend>Delivery</legend>
          <label class="option"><input type="radio" name="delivery" value="standard" checked />
            <span><strong>Standard</strong> · 3–5 days<br /><small class="muted">Free over €100, otherwise €4.90</small></span></label>
          <label class="option"><input type="radio" name="delivery" value="express" />
            <span><strong>Express</strong> · next day<br /><small class="muted">€12.90</small></span></label>
        </fieldset>
        <fieldset><legend>Payment</legend>
          <label class="option"><input type="radio" name="payment" value="card" checked /><span><strong>Card</strong></span></label>
          <label class="option"><input type="radio" name="payment" value="invoice" /><span><strong>Invoice</strong> · pay within 14 days</span></label>
          <div id="card-fields">
            <iframe class="card-frame" title="Card details" src="${CARD_ORIGIN}/card"></iframe>
            <span class="field-error" id="err-cardNumber" hidden></span>
          </div>
        </fieldset>
        <label class="check"><input type="checkbox" name="terms" aria-describedby="err-terms" /> I accept the terms and conditions</label>
        <span class="field-error" id="err-terms" hidden></span>
        <div id="form-error" class="alert" role="alert" hidden></div>
        <button type="submit" class="button button--primary button--block" id="place-order">Place order</button>
      </form>
      <aside class="summary" aria-label="Order summary">
        <h2>Summary</h2>
        <ul class="summary-lines">${cart.items
          .map((i) => `<li><span>${i.qty} × ${esc(i.name)}${i.size ? ` (${esc(i.size)})` : ''}</span><span>${money(i.total)}</span></li>`)
          .join('')}</ul>
        <dl class="totals">
          <dt>Subtotal</dt><dd>${money(cart.subtotal)}</dd>
          ${cart.discount ? `<dt>Discount (${esc(cart.promo)})</dt><dd>−${money(cart.discount)}</dd>` : ''}
          <dt>Shipping</dt><dd id="shipping"></dd>
          <dt class="totals__grand">Total</dt><dd class="totals__grand" id="grand-total" data-testid="order-total"></dd>
        </dl>
      </aside>
    </div>`;

  const form = $('#checkout-form');
  let card = { number: '' };
  const onCardMessage = (e) => {
    if (e.origin === CARD_ORIGIN && e.data?.type === 'trailpay:card') card = e.data;
  };
  window.addEventListener('message', onCardMessage);
  ctx.root.addEventListener('pwt:dispose', () => window.removeEventListener('message', onCardMessage));
  const refresh = () => {
    const delivery = form.elements.delivery.value;
    const shipping = delivery === 'express' ? 12.9 : cart.total >= 100 ? 0 : 4.9;
    const total = Math.round((cart.total + shipping) * 100) / 100;
    $('#shipping').textContent = shipping ? money(shipping) : 'Free';
    $('#grand-total').textContent = money(total);
    $('#place-order').textContent = `Place order · ${money(total)}`;
    $('#card-fields').hidden = form.elements.payment.value !== 'card';
  };
  form.addEventListener('change', refresh);
  refresh();

  const showErrors = (errors) => {
    for (const el of $$('.field-error', form)) {
      const name = el.id.slice(4);
      const message = errors[name];
      el.hidden = !message;
      el.textContent = message ?? '';
      if (form.elements[name]?.setAttribute) {
        if (message) form.elements[name].setAttribute('aria-invalid', 'true');
        else form.elements[name].removeAttribute('aria-invalid');
      }
    }
    const count = Object.keys(errors).length;
    $('#form-error').hidden = count === 0;
    $('#form-error').textContent = count ? `Please fix ${count} field${count === 1 ? '' : 's'} before placing the order.` : '';
    if (count) form.querySelector('[aria-invalid="true"]')?.focus();
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements;
    const data = {
      email: f.email.value.trim(),
      name: f.name.value.trim(),
      address: f.address.value.trim(),
      postalCode: f.postalCode.value.trim(),
      city: f.city.value.trim(),
      country: f.country.value,
      delivery: f.delivery.value,
      payment: f.payment.value,
      cardNumber: card.number,
      terms: f.terms.checked,
    };
    const errors = validate(data);
    showErrors(errors);
    if (Object.keys(errors).length) return;

    const button = $('#place-order');
    button.disabled = true;
    button.textContent = 'Placing order…';
    try {
      const order = await api('/api/orders', { method: 'POST', body: data });
      setCartCount(0);
      navigate(`/order/${order.id}`);
    } catch (err) {
      if (err.body?.errors) showErrors(err.body.errors);
      else {
        $('#form-error').hidden = false;
        $('#form-error').textContent = err.message;
      }
      button.disabled = false;
      refresh();
    }
  });
}

function validate(d) {
  const errors = {};
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) errors.email = 'Enter a valid email address.';
  if (!d.name) errors.name = 'Enter your full name.';
  if (!d.address) errors.address = 'Enter your street address.';
  if (!/^\d{4,5}$/.test(d.postalCode)) errors.postalCode = 'Postal code must be 4–5 digits.';
  if (!d.city) errors.city = 'Enter your city.';
  if (!d.country) errors.country = 'Choose a country.';
  if (d.payment === 'card' && !/^\d{16}$/.test(d.cardNumber.replace(/\s/g, ''))) errors.cardNumber = 'Card number must be 16 digits.';
  if (!d.terms) errors.terms = 'You must accept the terms.';
  return errors;
}

async function orderView(ctx, id) {
  setTitle('Order confirmed');
  ctx.root.innerHTML = '<div class="skeleton-block"></div>';
  let order;
  try {
    order = await api(`/api/orders/${id}`);
  } catch (err) {
    if (ctx.current()) ctx.root.innerHTML = err.status === 404 ? '<h1>Order not found</h1>' : errorBox(err.message, false);
    return;
  }
  if (!ctx.current()) return;
  ctx.root.innerHTML = `
    <section class="confirmation">
      <div class="confirmation__icon" aria-hidden="true">✓</div>
      <h1>Thank you, ${esc(order.name.split(' ')[0])}!</h1>
      <p>Order <strong data-testid="order-id">#${order.id}</strong> is confirmed. A receipt was sent to ${esc(order.email)}.</p>
      <ul class="summary-lines">${order.items
        .map((i) => `<li><span>${i.qty} × ${esc(i.name)}</span><span>${money(i.total)}</span></li>`)
        .join('')}</ul>
      <dl class="totals">
        ${order.discount ? `<dt>Discount</dt><dd>−${money(order.discount)}</dd>` : ''}
        <dt>Shipping (${order.delivery})</dt><dd>${order.shipping ? money(order.shipping) : 'Free'}</dd>
        <dt class="totals__grand">Paid</dt><dd class="totals__grand">${money(order.total)}</dd>
      </dl>
      <a href="/" class="button button--primary">Continue shopping</a>
    </section>`;
}

async function loginView(ctx) {
  setTitle('Sign in');
  const params = new URLSearchParams(location.search);
  // The Android app (examples/demo-android) signs in here and gets the user back;
  // only its own address, so this is no open redirect.
  const back = /^trailhead:\/\/[\w-]+$/.test(params.get('return') ?? '') ? params.get('return') : null;
  if (me) return back ? returnToApp(ctx, back, me) : navigate('/account', { replace: true });
  const next = params.get('next') ?? '/account';
  ctx.root.innerHTML = `
    <section class="narrow">
      <h1>Sign in</h1>
      <p class="hint">Demo account: <code>demo@shop.test</code> / <code>demo1234</code></p>
      <form id="login-form" class="stack" novalidate>
        <label class="field">Email <input name="email" type="email" class="input" autocomplete="username" /></label>
        <label class="field">Password <input name="password" type="password" class="input" autocomplete="current-password" /></label>
        <label class="check"><input type="checkbox" name="remember" /> Remember me</label>
        <div id="login-error" class="alert" role="alert" hidden></div>
        <button type="submit" class="button button--primary button--block">Sign in</button>
      </form>
    </section>`;
  const form = $('#login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const { user } = await api('/api/login', {
        method: 'POST',
        body: { email: form.elements.email.value, password: form.elements.password.value },
      });
      await refreshMe();
      if (back) return returnToApp(ctx, back, user);
      toast(`Welcome back, ${user.name}!`);
      navigate(next);
    } catch (err) {
      $('#login-error').hidden = false;
      $('#login-error').textContent = err.message;
      form.elements.password.value = '';
      form.elements.password.focus();
    } finally {
      button.disabled = false;
    }
  });
}

/** Back to the Android app, signed in (a link too, in case the browser asks first). */
function returnToApp(ctx, back, user) {
  const url = `${back}?name=${encodeURIComponent(user.name)}`;
  setTitle('Signed in');
  ctx.root.innerHTML = `
    <section class="narrow stack">
      <h1>Signed in</h1>
      <p>You're signed in as ${esc(user.name)}.</p>
      <a class="button button--primary button--block" href="${esc(url)}">Continue to the app</a>
    </section>`;
  location.href = url;
}

async function accountView(ctx) {
  setTitle('Account');
  if (!me) return navigate('/login?next=/account', { replace: true });
  ctx.root.innerHTML = '<div class="skeleton-block"></div>';
  let orders = [];
  try {
    orders = await api('/api/orders');
  } catch {
    /* shown as empty */
  }
  if (!ctx.current()) return;
  ctx.root.innerHTML = `
    <section class="narrow">
      <h1>Your account</h1>
      <p class="muted">Signed in as <strong>${esc(me.email)}</strong></p>
      <h2>Order history</h2>
      ${
        orders.length
          ? `<ul class="orders" aria-label="Orders">${orders
              .map((o) => `<li><a href="/order/${o.id}">#${o.id}</a><span>${new Date(o.createdAt).toLocaleDateString('en-GB')}</span><span>${money(o.total)}</span></li>`)
              .join('')}</ul>`
          : '<p class="muted">No orders yet.</p>'
      }
      <button type="button" id="sign-out" class="button">Sign out</button>
    </section>`;
  $('#sign-out').addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    await refreshMe();
    toast('You have been signed out.');
    navigate('/');
  });
}

// ── gift cards ───────────────────────────────────────────────────────────
// This page has deliberate responsive bugs (see style.css), so the Responsive
// page in PlaywriteTester has something to find.

function giftCardsView(ctx) {
  setTitle('Gift cards');
  ctx.root.innerHTML = `
    <div class="gc-banner">🎁 Gift cards never expire and are delivered instantly by email.</div>
    <h1>Gift cards</h1>
    <a href="#redeem" class="gc-redeem gc-redeem--mobile">Redeem a code</a>
    <form id="gift-form" class="gc-form" novalidate>
      <fieldset><legend>Amount</legend>
        <div class="gc-amounts" role="group" aria-label="Amount">
          ${[25, 50, 100].map((a) => `<button type="button" class="chip" data-amount="${a}" aria-pressed="${a === 50}">€${a}</button>`).join('')}
        </div>
      </fieldset>
      <label class="field">Recipient email <input name="email" type="email" class="input" autocomplete="off" /></label>
      <label class="field"><span class="gc-label">Personal message for the recipient</span><textarea name="message" class="input gc-message"></textarea></label>
      <div class="gc-card">
        <a href="#terms" class="gc-details">Card details</a>
        <button type="submit" class="button button--primary gc-buy">Buy gift card</button>
      </div>
      <p id="gift-result" class="field-msg" role="status"></p>
    </form>
    <div class="gc-cta">
      <span>Need help choosing? <a href="#chat">Chat with us</a></span>
      <a href="#redeem" class="gc-redeem gc-redeem--desktop">Redeem a code</a>
    </div>`;
  let amount = 50;
  const form = $('#gift-form', ctx.root);
  $('.gc-amounts', ctx.root).addEventListener('click', (e) => {
    const chip = e.target.closest('[data-amount]');
    if (!chip) return;
    amount = Number(chip.dataset.amount);
    $('[data-amount]', ctx.root).forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = form.elements.email.value.trim();
    const result = $('#gift-result', ctx.root);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      result.textContent = 'Enter the recipient’s email address.';
      result.className = 'field-msg field-msg--error';
      return;
    }
    result.textContent = `A €${amount} gift card is on its way to ${email}.`;
    result.className = 'field-msg field-msg--ok';
  });
}

// ── packing list: drag and drop, right-click menu, file import ───────────

const packing = {
  todo: ['Tent', 'Sleeping bag', 'Head torch', 'Water filter', 'Rain shell'],
  packed: [],
  essential: new Set(),
};

function packingView(ctx) {
  setTitle('Packing list');
  ctx.root.innerHTML = `
    <h1>Packing list</h1>
    <p class="muted">Drag items between the lists. Right-click an item for more options.</p>
    <div class="packing-tools">
      <label class="button" for="import-file">Import a list…</label>
      <input type="file" id="import-file" class="visually-hidden" accept=".txt,text/plain" />
      <span id="import-msg" class="muted" role="status"></span>
    </div>
    <div class="packing">
      <section class="pack-col">
        <h2>To pack <span class="badge" data-testid="todo-count"></span></h2>
        <ul class="pack-list" aria-label="To pack" data-zone="todo"></ul>
      </section>
      <section class="pack-col">
        <h2>Packed <span class="badge" data-testid="packed-count"></span></h2>
        <ul class="pack-list" aria-label="Packed" data-zone="packed"></ul>
      </section>
    </div>
    <div class="ctx-menu" role="menu" aria-label="Item actions" hidden>
      <button type="button" role="menuitem" data-act="essential">Mark as essential</button>
      <button type="button" role="menuitem" data-act="move">Move to the other list</button>
      <button type="button" role="menuitem" data-act="remove">Remove</button>
    </div>`;

  const menu = $('.ctx-menu', ctx.root);
  let menuItem = null;
  const zoneOf = (name) => (packing.todo.includes(name) ? 'todo' : 'packed');
  const move = (name, to) => {
    const from = zoneOf(name);
    if (from === to) return;
    packing[from] = packing[from].filter((n) => n !== name);
    packing[to].push(name);
  };
  const draw = () => {
    for (const zone of ['todo', 'packed']) {
      const list = $(`[data-zone="${zone}"]`, ctx.root);
      list.innerHTML = packing[zone].length
        ? packing[zone]
            .map((n) => `<li class="pack-item" draggable="true" data-item="${esc(n)}">${packing.essential.has(n) ? '<span class="star" aria-label="essential">★</span> ' : ''}${esc(n)}</li>`)
            .join('')
        : '<li class="pack-empty">Drop items here</li>';
    }
    $('[data-testid="todo-count"]', ctx.root).textContent = packing.todo.length;
    $('[data-testid="packed-count"]', ctx.root).textContent = packing.packed.length;
  };
  const closeCtx = () => {
    menu.hidden = true;
    menuItem = null;
  };

  // HTML5 drag and drop
  ctx.root.addEventListener('dragstart', (e) => {
    const item = e.target.closest?.('[data-item]');
    if (!item) return;
    e.dataTransfer.setData('text/plain', item.dataset.item);
    e.dataTransfer.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  ctx.root.addEventListener('dragend', (e) => e.target.classList?.remove('dragging'));
  ctx.root.addEventListener('dragover', (e) => {
    const zone = e.target.closest?.('[data-zone]');
    if (!zone) return;
    e.preventDefault();
    zone.classList.add('drop-target');
  });
  ctx.root.addEventListener('dragleave', (e) => e.target.closest?.('[data-zone]')?.classList.remove('drop-target'));
  ctx.root.addEventListener('drop', (e) => {
    const zone = e.target.closest?.('[data-zone]');
    if (!zone) return;
    e.preventDefault();
    zone.classList.remove('drop-target');
    const name = e.dataTransfer.getData('text/plain');
    if (!packing.todo.includes(name) && !packing.packed.includes(name)) return;
    move(name, zone.dataset.zone);
    draw();
    toast(`${name} moved to ${zone.dataset.zone === 'packed' ? 'Packed' : 'To pack'}`);
  });

  // Right-click menu
  ctx.root.addEventListener('contextmenu', (e) => {
    const item = e.target.closest('[data-item]');
    if (!item) return;
    e.preventDefault();
    menuItem = item.dataset.item;
    menu.hidden = false;
    $('[data-act="essential"]', menu).textContent = packing.essential.has(menuItem) ? 'Unmark essential' : 'Mark as essential';
    const x = Math.min(e.clientX, window.innerWidth - menu.offsetWidth - 8);
    const y = Math.min(e.clientY, window.innerHeight - menu.offsetHeight - 8);
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.querySelector('button').focus();
  });
  menu.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const name = menuItem;
    if (!act || !name) return;
    if (act === 'essential') packing.essential.has(name) ? packing.essential.delete(name) : packing.essential.add(name);
    if (act === 'move') move(name, zoneOf(name) === 'todo' ? 'packed' : 'todo');
    if (act === 'remove') {
      packing.todo = packing.todo.filter((n) => n !== name);
      packing.packed = packing.packed.filter((n) => n !== name);
      packing.essential.delete(name);
      toast(`${name} removed`);
    }
    closeCtx();
    draw();
  });
  const onDocClick = (e) => !menu.contains(e.target) && closeCtx();
  const onKey = (e) => e.key === 'Escape' && closeCtx();
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
  ctx.root.addEventListener('pwt:dispose', () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKey);
  });

  // Import a .txt list: one item per line
  $('#import-file', ctx.root).addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const lines = (await file.text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const added = lines.filter((n) => !packing.todo.includes(n) && !packing.packed.includes(n));
    packing.todo.push(...added);
    e.target.value = '';
    $('#import-msg', ctx.root).textContent = `Imported ${added.length} item${added.length === 1 ? '' : 's'} from ${file.name}`;
    draw();
  });

  draw();
}

// ── status (deliberate broken values, for content findings) ──────────
//
// Not linked from the menu; tests go to /status directly. Each value is one a
// tester spots at a glance:
//   1. a total that is NaN            4. a translation key instead of a text
//   2. a date that was never set      5. a rounding error
//   3. a template that wasn't filled  6. an image that doesn't load
function statusView(ctx) {
  setTitle('Service status');
  ctx.root.innerHTML = `
    <section class="narrow">
      <h1>Service status</h1>
      <p>All systems operational.</p>
      <dl class="status-list">
        <dt>Orders today</dt><dd>${Number('12 orders')}</dd>
        <dt>Last incident</dt><dd>1/1/0001 12:00:00 AM</dd>
        <dt>Region</dt><dd>{{region}}</dd>
        <dt>status.uptime.label</dt><dd>${0.1 + 0.2} %</dd>
      </dl>
      <img src="/status-map.png" alt="Status map" width="120" height="60">
      <pre>if (value === undefined) retry();</pre>
    </section>`;
}

// ── help (deliberate accessibility problems, for the Accessibility page) ──
//
// Not linked from the menu. Each problem is one a keyboard or screen reader
// user meets for real:
//   1. a field with tabindex="2": focus jumps here first, out of order
//   2. a link that is only moved off-screen: focus lands on something invisible
//   3. an icon button without a name: a screen reader says just "button"
//   4. a link with its focus outline removed: you can't see where you are
//   5. "Chat with us" is a clickable div: no keyboard user can reach it
//   6. an image without alt text, and grey-on-white text with too little contrast
//   7. a level-3 heading right after the level-1 one
//   8. a search field without a label
//   9. the message box swallows Tab: a keyboard trap

function helpView(ctx) {
  setTitle('Help and contact');
  ctx.root.innerHTML = `
    <section class="narrow help">
      <a href="#faq" class="help-skip">Skip to the questions</a>
      <h1>Help and contact</h1>
      <p class="help-faint">We answer within one working day.</p>
      <img src="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 120 60%27%3E%3Crect width=%27120%27 height=%2760%27 rx=%278%27 fill=%27%23d9e8e3%27/%3E%3C/svg%3E" width="120" height="60">
      <h3 id="faq">Questions</h3>
      <div class="help-row">
        <input class="input" type="search">
        <button class="help-icon" type="button"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" stroke-width="2"/></svg></button>
      </div>
      <p><a href="/packing" class="help-quiet">Packing tips</a></p>
      <div class="help-chat">Chat with us</div>
      <label class="field">Your email <input class="input" type="email" tabindex="2"></label>
      <label class="field">Message <textarea class="input" id="help-message" rows="3"></textarea></label>
      <button class="button button--primary" type="button">Send</button>
    </section>`;
  ctx.root.querySelector('.help-chat').addEventListener('click', () => alert('Chat is offline'));
  ctx.root.querySelector('#help-message').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') e.preventDefault();
  });
}

// ── stores: a layout chosen in code ──────────────────────────────────────
// Like many component libraries (Blazor's among them), the page asks for the
// window width and renders a different view for phones: cards below 1000 px,
// a wide table above. CSS alone can't tell the two apart.

const STORES = [
  { city: 'Budapest', address: 'Andrássy út 12', hours: '9–20', phone: '+36 1 555 0101' },
  { city: 'Vienna', address: 'Mariahilfer Straße 88', hours: '9–19', phone: '+43 1 555 0102' },
  { city: 'Prague', address: 'Na Příkopě 21', hours: '10–20', phone: '+420 2 555 0103' },
];

function storesView(ctx) {
  setTitle('Find a store');
  const draw = () => {
    const phone = window.innerWidth < 1000;
    ctx.root.innerHTML = `
      <section>
        <h1>Find a store</h1>
        <p class="muted" data-testid="stores-layout">${phone ? 'Phone view' : 'Desktop view'}</p>
        ${
          phone
            ? `<ul class="store-cards">${STORES.map((st) => `<li class="card"><strong>${esc(st.city)}</strong><br>${esc(st.address)}<br>Open ${esc(st.hours)} · ${esc(st.phone)}</li>`).join('')}</ul>`
            : `<table class="store-table"><thead><tr><th>City</th><th>Address</th><th>Opening hours</th><th>Phone</th></tr></thead>
               <tbody>${STORES.map((st) => `<tr><td>${esc(st.city)}</td><td>${esc(st.address)}</td><td>${esc(st.hours)}</td><td>${esc(st.phone)}</td></tr>`).join('')}</tbody></table>`
        }
      </section>`;
  };
  draw();
  let phone = window.innerWidth < 1000;
  const onResize = () => {
    if ((window.innerWidth < 1000) !== phone) {
      phone = !phone;
      draw();
    }
  };
  window.addEventListener('resize', onResize);
  ctx.root.addEventListener('pwt:dispose', () => window.removeEventListener('resize', onResize));
}

function notFoundView(ctx) {
  setTitle('Not found');
  ctx.root.innerHTML = `<section class="narrow"><h1>Page not found</h1>
    <p class="muted">We could not find <code>${esc(location.pathname)}</code>.</p>
    <a href="/" class="button button--primary">Back to the shop</a></section>`;
}

// ── start ────────────────────────────────────────────────────────────────

refreshCart();
refreshMe().then(render);

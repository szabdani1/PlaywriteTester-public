// The flow executor against a real Chromium: auto-reveal (menu buttons and
// hover-only menus), hover, drag and drop, uploads, secrets, right/double
// clicks, iframes, checks and optional steps.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { FlowStep } from '../src/config.ts';
import { auditPage } from '../src/instrument/audit.ts';
import { runFlowSteps, type FlowHooks } from '../src/instrument/flow.ts';

const PAGE = `<!doctype html>
<html><head><style>
  #nav { display: none; } .nav-open #nav { display: block; }
  .menu { position: relative; display: inline-block; }
  .menu .panel { display: none; position: absolute; top: 100%; left: 0; padding-top: 6px; }
  .menu:hover .panel { display: block; }
  ul[data-zone] { min-height: 60px; border: 1px dashed #999; margin: 8px 0; }
  #ctx { position: fixed; }
</style></head><body>
  <button aria-label="Menu" aria-expanded="false" aria-controls="nav" onclick="document.body.classList.toggle('nav-open'); this.setAttribute('aria-expanded', 'true')">☰</button>
  <nav id="nav" aria-label="Main"><a href="#signed-in" onclick="out('nav link')">Sign in</a></nav>

  <div class="menu"><a href="#shop">Shop</a>
    <div class="panel"><ul role="menu"><li role="none"><a role="menuitem" href="#kitchen" onclick="out('kitchen')">Kitchen</a></li></ul></div>
  </div>

  <ul data-zone="todo" aria-label="To pack"><li draggable="true" data-item="Tent">Tent</li></ul>
  <ul data-zone="packed" aria-label="Packed"></ul>

  <label>Import <input type="file" id="file" style="display:none" onchange="this.files[0].text().then((t) => out('file:' + t.trim()))"></label>
  <label>Password <input type="password" oninput="out('pw:' + this.value)"></label>
  <button oncontextmenu="event.preventDefault(); out('context')">Item</button>
  <button ondblclick="out('double')">Twice</button>
  <iframe title="Card" srcdoc="<label>Card number <input oninput=&quot;parent.out('card:' + this.value)&quot;></label>"></iframe>
  <output id="out"></output>
  <script>
    function out(text) { document.getElementById('out').textContent = text; }
    document.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', e.target.dataset.item));
    document.addEventListener('dragover', (e) => e.target.closest('[data-zone]') && e.preventDefault());
    document.addEventListener('drop', (e) => {
      const zone = e.target.closest('[data-zone]');
      if (!zone) return;
      e.preventDefault();
      zone.append(document.querySelector('[data-item="' + e.dataTransfer.getData('text/plain') + '"]'));
      out('dropped in ' + zone.dataset.zone);
    });
  </script>
</body></html>`;

let server: Server;
let base: string;
let browser: Browser;
let filesDir: string;

before(async () => {
  server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chromium' });
  filesDir = mkdtempSync(path.join(tmpdir(), 'pwt-flow-'));
  writeFileSync(path.join(filesDir, 'list.txt'), 'Camp stove\n');
});

after(async () => {
  await browser?.close();
  server?.close();
  rmSync(filesDir, { recursive: true, force: true });
});

async function run(steps: FlowStep[], hooks: Partial<FlowHooks> = {}, viewport = { width: 1200, height: 800 }) {
  const page = await browser.newPage({ viewport });
  const states: Record<number, string> = {};
  try {
    await runFlowSteps(page, [{ action: 'goto', url: '/' }, ...steps], {
      group: async (_name, body) => body(),
      baseURL: base,
      filesDir,
      onStep: (i, s) => void (states[i] = s),
      ...hooks,
    });
    return { page, states, out: await output(page) };
  } catch (err) {
    await page.close();
    throw err;
  }
}

const output = (page: Page) => page.locator('#out').textContent();

describe('runFlowSteps', () => {
  test('auto-reveal: opens the menu button that controls a hidden target', async () => {
    const { page, out } = await run([{ action: 'click', target: "getByRole('link', { name: 'Sign in' })" }]);
    assert.equal(out, 'nav link');
    assert.equal(await page.getByRole('button', { name: 'Menu' }).getAttribute('aria-expanded'), 'true');
    await page.close();
  });

  test('auto-reveal: hovers ancestors to open a hover-only menu', async () => {
    const { page, out } = await run([{ action: 'click', target: "getByRole('menuitem', { name: 'Kitchen' })" }]);
    assert.equal(out, 'kitchen');
    await page.close();
  });

  test('hover step, then the revealed item', async () => {
    const { page, out } = await run([
      { action: 'hover', target: "getByRole('link', { name: 'Shop' })" },
      { action: 'click', target: "getByRole('menuitem', { name: 'Kitchen' })" },
    ]);
    assert.equal(out, 'kitchen');
    await page.close();
  });

  test('drag and drop', async () => {
    const { page, out } = await run([{ action: 'drag', target: "getByText('Tent')", to: "getByRole('list', { name: 'Packed' })" }]);
    assert.equal(out, 'dropped in packed');
    assert.equal(await page.getByRole('list', { name: 'Packed' }).getByText('Tent').count(), 1);
    await page.close();
  });

  test('upload: relative paths resolve against filesDir, hidden inputs work', async () => {
    const { page } = await run([{ action: 'upload', target: "getByLabel('Import')", files: ['list.txt'] }]);
    // The page reads the file asynchronously.
    await page.locator('#out', { hasText: 'file:' }).waitFor();
    assert.equal(await output(page), 'file:Camp stove');
    await page.close();
  });

  test('fill with a secret', async () => {
    const { page, out } = await run([{ action: 'fill', target: "getByLabel('Password')", secret: 'pw' }], { secrets: { pw: 's3cret!' } });
    assert.equal(out, 'pw:s3cret!');
    await page.close();
  });

  test('a missing secret fails with a message that says where to set it', async () => {
    await assert.rejects(
      run([{ action: 'fill', target: "getByLabel('Password')", secret: 'demo-password' }], { secrets: {} }),
      /Secret "demo-password" has no value.*PWT_SECRET_DEMO_PASSWORD/,
    );
  });

  test('right click and double click', async () => {
    const right = await run([{ action: 'click', target: "getByRole('button', { name: 'Item' })", button: 'right' }]);
    assert.equal(right.out, 'context');
    await right.page.close();
    const double = await run([{ action: 'click', target: "getByRole('button', { name: 'Twice' })", double: true }]);
    assert.equal(double.out, 'double');
    await double.page.close();
  });

  test('inside an iframe', async () => {
    const { page, out } = await run([
      { action: 'fill', target: "locator('iframe[title=\"Card\"]').contentFrame().getByLabel('Card number')", value: '4242' },
    ]);
    assert.equal(out, 'card:4242');
    await page.close();
  });

  test('checks: a failing one says what was expected', async () => {
    await assert.rejects(
      run([{ action: 'expect', assert: 'text', target: "locator('#out')", value: 'never' }]),
      /Check failed: expected locator\('#out'\) to contain "never" within 7s/,
    );
  });

  test('optional steps are skipped instead of failing', async () => {
    const { page, states } = await run([
      { action: 'click', target: "getByRole('button', { name: 'Cookie banner' })", optional: true },
      { action: 'expect', assert: 'url', value: '/' },
    ]);
    assert.equal(states[1], 'skipped');
    assert.equal(states[2], 'passed');
    await page.close();
  });

  test('each screen (a checkpoint, once its steps passed) is handed over, and the audit finds what keyboard and screen reader users miss', async () => {
    const screens: [string, number][] = [];
    const { page } = await run(
      [
        { action: 'checkpoint', name: 'Menu' },
        { action: 'click', target: "getByRole('button', { name: 'Twice' })" },
        { action: 'checkpoint', name: 'Nothing here' },
        { action: 'checkpoint', name: 'Back' },
        { action: 'reload' },
      ],
      { screen: async (name, step) => void screens.push([name, step]) },
    );
    assert.deepEqual(screens, [
      ['Start', 0],
      ['Menu', 2],
      ['Back', 5],
    ]);
    await page.setContent('<main><h2>Cart</h2><img src="x.png"><div style="cursor:pointer;width:80px;height:20px" onclick="1">Pay</div></main>');
    const audit = await auditPage(page);
    const ids = audit.findings.map((f) => f.id);
    for (const id of ['image-alt', 'mouse-only', 'no-h1']) assert.ok(ids.includes(id), ids.join(', '));
    assert.ok(audit.findings.find((f) => f.id === 'image-alt')!.nodes[0]!.box, 'the element has its place on the page');
    await page.close();
  });
});

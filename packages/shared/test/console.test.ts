import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { attachPageLog } from '../src/instrument/console.ts';

const PAGE = `<!doctype html><script>
  window.go = async () => {
    await fetch('/api/promo', { method: 'POST' });
    await fetch('/api/products');
    await fetch('/api/cart').catch(() => {});
    const slow = new AbortController();
    const pending = fetch('/api/slow', { signal: slow.signal }).catch(() => {});
    slow.abort();
    await pending;
    console.error('something broke');
    console.warn('careful');
    setTimeout(() => { throw new Error('boom'); });
  };
</script>`;

let server: Server;
let base: string;
let browser: Browser;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/api/promo') return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"invalid"}');
    if (req.url === '/api/slow') return void setTimeout(() => res.end('{}'), 2000);
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chromium' });
});
after(async () => {
  await browser?.close();
  server?.close();
});

test('failed requests are warnings that name the request; real errors stay errors', async () => {
  const page = await browser.newPage();
  const logs: string[] = [];
  attachPageLog(page, (level, text) => logs.push(`${level} ${text}`));
  // Like network overrides: one route answers 500, one drops the connection.
  await page.route('**/api/products', (route) => route.fulfill({ status: 500, body: '{}' }));
  await page.route('**/api/cart', (route) => route.abort('internetdisconnected'));
  await page.goto(base);
  await page.evaluate(() => (window as unknown as { go: () => Promise<void> }).go());
  await page.waitForTimeout(500);
  await page.close();

  assert.deepEqual(logs, [
    'warn 400 Bad Request: POST /api/promo',
    'warn 500 Internal Server Error: GET /api/products',
    'warn net::ERR_INTERNET_DISCONNECTED: GET /api/cart',
    'error something broke',
    'warn careful',
    'error uncaught: boom',
  ]);
});

// The route enforcer in a real browser: an answer lost after the server got
// the request, and an answer that applies from a step on.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import type { CompiledOverrides, CompiledRule } from '../src/config.ts';
import { PlaywrightRouteEnforcer } from '../src/instrument/enforcer.ts';

const PAGE = `<!doctype html><script>
  window.send = () => fetch('/api/mail', { method: 'POST', body: 'hi' }).then((r) => r.status, () => 'failed');
  window.inbox = () => fetch('/api/inbox').then((r) => r.status, () => 'failed');
</script>`;

let server: Server;
let base: string;
let browser: Browser;
/** API requests the server got. */
let received: string[] = [];

before(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith('/api/')) {
      received.push(`${req.method} ${req.url}`);
      return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    }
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
beforeEach(() => {
  received = [];
});

const overrides = (rule: Omit<CompiledRule, 'label'>): CompiledOverrides => ({
  id: 'o',
  name: 'O',
  rules: [{ label: 'the rule', ...rule }],
});

test('an answer lost: the server gets the request and answers, the page never sees it', async () => {
  const context = await browser.newContext();
  try {
    const enforcer = new PlaywrightRouteEnforcer(context);
    await enforcer.apply(overrides({ match: { url: '**/api/mail', methods: ['POST'] }, action: { type: 'lost', ms: 0 } }));
    const page = await context.newPage();
    await page.goto(base);
    assert.equal(await page.evaluate('window.send()'), 'failed');
    assert.deepEqual(received, ['POST /api/mail'], 'the server did get it');
    assert.equal(await page.evaluate('window.inbox()'), 200, 'other requests go through');
  } finally {
    await context.close();
  }
});

test('an answer scoped to a step applies only while that step runs', async () => {
  const context = await browser.newContext();
  try {
    let steps: string[] = [];
    const enforcer = new PlaywrightRouteEnforcer(context, () => steps);
    await enforcer.apply(overrides({ match: { url: '**/api/mail', step: 'Send' }, action: { type: 'abort', error: 'connectionrefused' } }));
    const page = await context.newPage();
    await page.goto(base);
    assert.equal(await page.evaluate('window.send()'), 200, 'not in the step: the real answer');
    steps = ['Write a mail', 'Send'];
    assert.equal(await page.evaluate('window.send()'), 'failed');
    assert.equal(await page.evaluate('window.inbox()'), 200, 'only the matching request');
    await enforcer.apply(null);
    assert.equal(await page.evaluate('window.send()'), 200, 'no answer applied: the real one again');
  } finally {
    await context.close();
  }
});

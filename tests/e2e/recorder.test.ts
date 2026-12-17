// The recorder, driven the way the UI drives it: pointer and key events over
// the session's screen socket, prompts answered through the API. A second
// browser with the same viewport tells the test where things are on screen.
// Then: replay in the live browser, save as a flow, run it on a phone.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { FlowStep, RecorderPrompt, RecorderState, SessionInfo } from '@pwt/shared';
import type { Browser, Locator, Page } from 'playwright';
import { activateDemo, api, APP, BASE, describeRun, REPO, runRoutine, sleep, startDaemon, waitFor, SHOP, type Daemon } from './harness.ts';

const require = createRequire(path.join(REPO, 'packages/core/package.json'));
const { chromium } = require('playwright') as typeof import('playwright');

let daemon: Daemon;
let browser: Browser;
let ref: Page;
let session: SessionInfo;
let screen: WebSocket;
let events: WebSocket;
let prompt: RecorderPrompt | null = null;
/** The latest prompt (set by the event socket, so read it through a function). */
const lastPrompt = () => prompt;

before(async () => {
  daemon = await startDaemon();
  await activateDemo();
  browser = await chromium.launch({ channel: 'chromium' });
  ref = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  session = await api<SessionInfo>('POST', '/sessions', { deviceId: 'desktop-1440', url: `${APP}/` });
  await waitFor(async () => !!(await api<SessionInfo[]>('GET', '/sessions')).find((s) => s.id === session.id)?.url.startsWith(APP), 10_000, 'the page to load');
  events = new WebSocket(`${BASE.replace('http', 'ws')}/ws`);
  events.onmessage = (m) => {
    const e = JSON.parse(String(m.data));
    if (e.type === 'recorder.prompt' && e.sessionId === session.id) prompt = e.prompt;
  };
  screen = new WebSocket(`${BASE.replace('http', 'ws')}/ws/screen/${session.id}`);
  await new Promise((r) => (screen.onopen = r));
  await sleep(500);
});

after(async () => {
  screen?.close();
  events?.close();
  await browser?.close();
  await daemon?.stop();
});

// ── input helpers ──────────────────────────────────────────────────────

type Point = { x: number; y: number };
const send = (msg: object) => screen.send(JSON.stringify(msg));
const move = (p: Point) => send({ type: 'mouse', action: 'move', ...p });
async function click(p: Point, button: 'left' | 'right' = 'left', wait = 800) {
  move(p);
  send({ type: 'mouse', action: 'down', ...p, button });
  send({ type: 'mouse', action: 'up', ...p, button });
  await sleep(wait);
}
async function type(text: string) {
  for (const key of text) {
    send({ type: 'key', action: 'down', key });
    send({ type: 'key', action: 'up', key });
  }
  await sleep(900);
}
async function center(locator: Locator): Promise<Point> {
  const b = (await locator.boundingBox())!;
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}
const recorder = () => api<RecorderState>('GET', `/sessions/${session.id}/recorder`);
const navigate = async (url: string) => {
  await api('POST', `/sessions/${session.id}/navigate`, { url });
  await sleep(1200);
};
/** Steps recorded since `from`. */
/** The steps recorded from `from` on, without the requests they noted (the tester test checks those). */
const since = async (from: number) => (await recorder()).steps.slice(from).map(({ calls: _calls, ...s }) => s as FlowStep);

// ── the recording ──────────────────────────────────────────────────────

describe('recorder', () => {
  let mark = 0;

  test('starts with a goto of the current page', async () => {
    await api('POST', `/sessions/${session.id}/recorder/start`);
    assert.deepEqual((await recorder()).steps, [{ action: 'goto', url: '/' }]);
    mark = 1;
  });

  test('hover-only menu: records the hover that opens it, then the item', async () => {
    await ref.goto(`${APP}/`);
    const shop = await center(ref.getByRole('link', { name: 'Shop' }));
    await ref.getByRole('link', { name: 'Shop' }).hover();
    const kitchen = await center(ref.getByRole('menuitem', { name: 'Kitchen' }));
    move(shop);
    await sleep(300);
    move({ x: shop.x, y: kitchen.y - 30 });
    move(kitchen);
    await sleep(300);
    await click(kitchen, 'left', 1500);
    assert.deepEqual(await since(mark), [
      { action: 'hover', target: "getByRole('link', { name: 'Shop' })" },
      { action: 'click', target: "getByRole('menuitem', { name: 'Kitchen' })" },
    ]);
    mark += 2;
  });

  test('drag and drop', async () => {
    await navigate(`${APP}/packing`);
    await ref.goto(`${APP}/packing`);
    const tent = await center(ref.getByText('Tent', { exact: true }));
    const packed = await center(ref.getByRole('list', { name: 'Packed' }));
    move(tent);
    send({ type: 'mouse', action: 'down', ...tent, button: 'left' });
    for (let i = 1; i <= 10; i++) {
      move({ x: Math.round(tent.x + ((packed.x - tent.x) * i) / 10), y: Math.round(tent.y + ((packed.y - tent.y) * i) / 10) });
      await sleep(30);
    }
    send({ type: 'mouse', action: 'up', ...packed, button: 'left' });
    await sleep(1000);
    const steps = await since(mark);
    // The navigation above is a goto; then the drag.
    assert.deepEqual(steps.at(-1), { action: 'drag', target: "getByText('Tent')", to: "getByRole('list', { name: 'Packed' })" });
    mark += steps.length;
  });

  test('right-click menu', async () => {
    await ref.getByText('Tent', { exact: true }).dragTo(ref.getByRole('list', { name: 'Packed' }));
    const bag = await center(ref.getByText('Sleeping bag', { exact: true }));
    await ref.getByText('Sleeping bag', { exact: true }).click({ button: 'right' });
    const remove = await center(ref.getByRole('menuitem', { name: 'Remove' }));
    await click(bag, 'right');
    await click(remove);
    assert.deepEqual(await since(mark), [
      { action: 'click', target: "getByText('Sleeping bag')", button: 'right' },
      { action: 'click', target: "getByRole('menuitem', { name: 'Remove' })" },
    ]);
    mark += 2;
  });

  test('file upload: the chooser becomes a prompt; the file is stored with the flows', async () => {
    const label = await center(ref.getByText('Import a list…'));
    prompt = null;
    await click(label, 'left', 1500);
    const upload = lastPrompt();
    assert.equal(upload?.kind, 'upload');
    assert.equal(upload.accept, '.txt,text/plain');
    await api('POST', `/sessions/${session.id}/recorder/answer`, {
      kind: 'upload',
      files: [{ name: 'e2e-extras.txt', base64: Buffer.from('Camp stove\nMap\n').toString('base64') }],
    });
    await sleep(800);
    const steps = await since(mark);
    assert.equal(steps.length, 1, JSON.stringify(steps)); // the click that opened the chooser is not a step
    assert.equal(steps[0]!.action, 'upload');
    assert.deepEqual((steps[0] as Extract<FlowStep, { action: 'upload' }>).files, ['files/e2e-extras.txt']);
    assert.equal(readFileSync(path.join(SHOP, 'flows/files/e2e-extras.txt'), 'utf8'), 'Camp stove\nMap\n');
    mark += 1;
  });

  test('a typed password becomes a secret (existing value → existing name)', async () => {
    await navigate(`${APP}/login`);
    await ref.goto(`${APP}/login`);
    await click(await center(ref.getByLabel('Email')));
    await type('demo@shop.test');
    await click(await center(ref.getByLabel('Password')));
    await type('demo1234');
    await click(await center(ref.getByRole('button', { name: 'Sign in' })), 'left', 1500);
    assert.deepEqual(await since(mark), [
      { action: 'goto', url: '/login' },
      { action: 'fill', target: "getByRole('textbox', { name: 'Email' })", value: 'demo@shop.test' },
      { action: 'fill', target: "getByRole('textbox', { name: 'Password' })", secret: 'demo-password' },
      { action: 'click', target: "getByRole('button', { name: 'Sign in' })" },
    ]);
    mark += 4;
  });

  test('double click', async () => {
    await navigate(`${APP}/product/1`);
    await ref.goto(`${APP}/product/1`);
    const increase = await center(ref.getByRole('button', { name: 'Increase quantity' }));
    move(increase);
    for (let i = 0; i < 2; i++) {
      send({ type: 'mouse', action: 'down', ...increase, button: 'left' });
      send({ type: 'mouse', action: 'up', ...increase, button: 'left' });
      await sleep(120);
    }
    await sleep(800);
    assert.deepEqual((await since(mark)).at(-1), { action: 'click', target: "getByRole('button', { name: 'Increase quantity' })", double: true });
    mark = (await recorder()).steps.length;
  });

  test('typing inside a cross-origin iframe (card number → secret)', async () => {
    // Put something in the cart without recording it.
    await api('POST', `/sessions/${session.id}/recorder/mode`, { mode: 'paused' });
    await navigate(`${APP}/`);
    await ref.goto(`${APP}/`);
    await click(await center(ref.getByRole('button', { name: 'Add Camp Mug to cart' })), 'left', 1000);
    await navigate(`${APP}/checkout`);
    await api('POST', `/sessions/${session.id}/recorder/mode`, { mode: 'record' });
    mark = (await recorder()).steps.length;

    await ref.request.post(`${APP}/api/cart/items`, { data: { productId: 6, qty: 1 } });
    await ref.goto(`${APP}/checkout`);
    const field = ref.getByTitle('Card details').contentFrame().getByLabel('Card number');
    await field.waitFor();
    await ref.mouse.move(700, 500);
    await ref.mouse.wheel(0, 700);
    send({ type: 'wheel', x: 700, y: 500, deltaX: 0, deltaY: 700 });
    await sleep(800);
    await click(await center(field));
    await type('4242424242424242');
    await sleep(600);
    assert.deepEqual(await since(mark), [
      {
        action: 'fill',
        target: `locator('iframe[title="Card details"]').contentFrame().getByRole('textbox', { name: 'Card number' })`,
        secret: 'card-number',
      },
    ]);
    // Kept encrypted: the name in the file, never the number.
    const secrets = readFileSync(path.join(SHOP, 'secrets.local.yaml'), 'utf8');
    assert.match(secrets, /^card-number: pwt:v1:/m);
    assert.ok(!secrets.includes('4242424242424242'), secrets);
  });

  test('assert mode: clicking an element offers checks instead of clicking it', async () => {
    await navigate(`${APP}/`);
    await ref.goto(`${APP}/`);
    await api('POST', `/sessions/${session.id}/recorder/mode`, { mode: 'assert' });
    prompt = null;
    await click(await center(ref.getByRole('heading', { name: 'Gear for the weekend' })));
    assert.equal(lastPrompt()?.kind, 'assert');
    await api('POST', `/sessions/${session.id}/recorder/answer`, { kind: 'assert', assert: 'visible' });
    await api('POST', `/sessions/${session.id}/recorder/mode`, { mode: 'record' });
    assert.deepEqual((await recorder()).steps.at(-1), { action: 'expect', assert: 'visible', target: "getByRole('heading', { name: 'Gear for the weekend' })" });
  });
});

describe('the recording', () => {
  let steps: FlowStep[];

  test('replays in the live browser from a clean state', async () => {
    // The checkout part needs a cart; the replay starts without cookies, so drop it.
    steps = (await recorder()).steps.filter((s) => !(s.action === 'goto' && s.url === '/checkout') && !('target' in s && s.target?.includes('Card details')));
    await api('PUT', `/sessions/${session.id}/recorder/steps`, { steps });
    await api('POST', `/sessions/${session.id}/recorder/replay`);
    let state!: RecorderState;
    await waitFor(async () => !(state = await recorder()).replay?.running, 120_000, 'replay');
    assert.equal(state.replay?.error, undefined, state.replay?.error);
    assert.equal(Object.values(state.replay!.states).filter((s) => s === 'passed').length, steps.length);
  });

  test('saved as a flow, it runs on a phone (hover menu and all)', async () => {
    await api('PUT', '/flows/e2e-recorded', { id: 'e2e-recorded', name: 'E2E recorded', steps });
    const run = await runRoutine('flow/e2e-recorded', ['iphone-15', 'desktop-1440']);
    assert.equal(run.status, 'passed', describeRun(run));
    await api('DELETE', '/flows/e2e-recorded');
    const file = path.join(SHOP, 'flows/files/e2e-extras.txt');
    if (existsSync(file)) rmSync(file);
  });
});

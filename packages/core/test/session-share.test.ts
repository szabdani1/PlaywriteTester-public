import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SessionShare, type SharedSession } from '../src/runs/session-share.ts';

const session = (url: string): SharedSession => ({
  state: { cookies: [], origins: [] },
  sessionStorage: { origin: 'http://app', items: [{ name: 'oidc.user:app', value: '{"expires_at":1}' }] },
  url,
});

describe('sharing a sign-in in a test run', () => {
  test('the first run types the code; the others wait for its session', async () => {
    const share = new SessionShare();
    assert.equal(await share.claim('q|site|mouse', 'anna', 'r1'), undefined, 'r1 types the code');
    const waiting = share.claim('q|site|mouse', 'anna', 'r2');
    share.save('q|site|mouse', 'anna', 'r1', session('http://app/inbox'));
    assert.equal((await waiting)?.url, 'http://app/inbox');
    assert.equal((await share.claim('q|site|mouse', 'anna', 'r3'))?.url, 'http://app/inbox', 'later runs get it right away');
    assert.equal(await share.claim('q|site|keyboard', 'anna', 'r4'), undefined, 'another input: its own code');
  });

  test("shared only while its token holds (less a minute): then the next run signs in and shares a new one", async () => {
    let now = 1_000_000;
    const share = new SessionShare(() => now);
    await share.claim('q', 'anna', 'r1');
    share.save('q', 'anna', 'r1', session('/first'), now + 3 * 60_000);
    now += 90_000;
    assert.equal((await share.claim('q', 'anna', 'r2'))?.url, '/first');
    now += 31_000;
    assert.equal(await share.claim('q', 'anna', 'r3'), undefined, 'under a minute left: r3 signs in');
    share.save('q', 'anna', 'r3', session('/second'));
    assert.equal((await share.claim('q', 'anna', 'r4'))?.url, '/second');
  });

  test('a site that refuses the shared session: every later run signs in for real, waiting runs too', async () => {
    const share = new SessionShare();
    await share.claim('q', 'anna', 'r1');
    const waiting = share.claim('q', 'anna', 'r2');
    share.refuse('q', 'anna');
    assert.equal(await waiting, undefined);
    share.save('q', 'anna', 'r1', session('/x'));
    assert.equal(await share.claim('q', 'anna', 'r3'), undefined);
  });

  test('the signing-in run ends without a session: those waiting sign in themselves; the test run ending forgets it all', async () => {
    const share = new SessionShare();
    await share.claim('q1|a', 'anna', 'r1');
    const waiting = share.claim('q1|a', 'anna', 'r2');
    share.runEnded('r1');
    assert.equal(await waiting, undefined);
    assert.equal(await share.claim('q1|a', 'anna', 'r3'), undefined, 'the next one to ask types the code');
    share.save('q1|a', 'anna', 'r3', session('/y'));
    share.forget('q1|');
    assert.equal(await share.claim('q1|a', 'anna', 'r4'), undefined);
  });
});

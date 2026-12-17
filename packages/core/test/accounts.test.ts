import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { parseTotpKey, totp, type TotpKey } from '@pwt/shared/instrument';
import { removeAccount, removeSite, saveAccount, saveSite } from '../src/config/project-files.ts';
import { Workspace } from '../src/config/workspace.ts';
import type { SecretStore } from '../src/secrets.ts';
import { TwoFactorCodes } from '../src/two-factor.ts';

describe('2FA codes (RFC 6238)', () => {
  // RFC 6238, appendix B: the same moments with SHA-1, SHA-256 and SHA-512, 8 digits.
  const moments = [59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000];
  const vectors: [TotpKey['algorithm'], string, string[]][] = [
    ['SHA1', '12345678901234567890', ['94287082', '07081804', '14050471', '89005924', '69279037', '65353130']],
    ['SHA256', '12345678901234567890123456789012', ['46119246', '68084774', '67062674', '91819424', '90698825', '77737706']],
    ['SHA512', '1234567890123456789012345678901234567890123456789012345678901234', ['90693936', '25091201', '99943326', '93441116', '38618901', '47863826']],
  ];
  for (const [algorithm, secret, codes] of vectors) {
    test(`the RFC's own codes, ${algorithm}`, () => {
      const key: TotpKey = { secret: Buffer.from(secret), digits: 8, period: 30, algorithm };
      assert.deepEqual(
        moments.map((t) => totp(key, t * 1000).code),
        codes,
      );
    });
  }

  test('a setup key as authenticator apps take it: any case, spaces and dashes', () => {
    const plain = parseTotpKey('JBSWY3DPEHPK3PXP');
    assert.deepEqual(parseTotpKey(' jbsw y3dp-ehpk 3pxp ').secret, plain.secret);
    assert.equal(plain.secret.toString('latin1'), 'Hello!Þ­¾ï');
    assert.deepEqual([plain.digits, plain.period, plain.algorithm], [6, 30, 'SHA1']);
    // Six digits, padded, and how long the code still lasts.
    const now = totp(plain, 1_000_000_000_000);
    assert.match(now.code, /^\d{6}$/);
    assert.equal(now.remainingMs, 20_000);
  });

  test("the QR code's otpauth:// link, with its own digits, period and algorithm", () => {
    const key = parseTotpKey('otpauth://totp/Shop:anna@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Shop&digits=8&period=60&algorithm=SHA256');
    assert.deepEqual([key.digits, key.period, key.algorithm], [8, 60, 'SHA256']);
    assert.deepEqual(key.secret, parseTotpKey('JBSWY3DPEHPK3PXP').secret);
  });

  test('keys that cannot make codes say why', () => {
    assert.throws(() => parseTotpKey(''), /empty/);
    assert.throws(() => parseTotpKey('JBSWY3DPEHPK3PX1'), /"1" can't be in a 2FA key/);
    assert.throws(() => parseTotpKey('JBSW'), /too short/);
    assert.throws(() => parseTotpKey('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1'), /only time-based codes/);
    assert.throws(() => parseTotpKey('otpauth://totp/x?issuer=Shop'), /no secret/);
  });
});

describe('codes for signing in', () => {
  const secrets = (values: Record<string, string>) => ({ get: (name: string) => values[name] }) as unknown as SecretStore;
  const clock = (start: number) => {
    let now = start;
    const waits: number[] = [];
    return { now: () => now, sleep: async (ms: number) => void (waits.push(ms), (now += ms)), waits };
  };

  test('the current code, then (it was used) the next one, after waiting for it: a code is never handed out twice', async () => {
    const c = clock(1_000_000_000_000); // 20 s left in this step
    const codes = new TwoFactorCodes(secrets({ 'account.anna.totp': 'JBSWY3DPEHPK3PXP' }), c.now, c.sleep);
    const key = parseTotpKey('JBSWY3DPEHPK3PXP');
    // Looking at the code doesn't use it up.
    assert.equal(codes.current('anna')!.code, totp(key, c.now()).code);
    const [first, second] = await Promise.all([codes.fresh('anna'), codes.fresh('anna')]);
    assert.equal(first, totp(key, 1_000_000_000_000).code);
    assert.equal(second, totp(key, 1_000_000_030_000).code);
    assert.deepEqual(c.waits, [20_050]);
  });

  test('a code about to expire is skipped: it would be stale by the time it is sent', async () => {
    const c = clock(1_000_000_019_000); // 1 s left
    const codes = new TwoFactorCodes(secrets({ 'account.anna.totp': 'JBSWY3DPEHPK3PXP' }), c.now, c.sleep);
    assert.equal(await codes.fresh('anna'), totp(parseTotpKey('JBSWY3DPEHPK3PXP'), 1_000_000_020_000).code);
    assert.deepEqual(c.waits, [1_050]);
  });

  test('accounts have their own codes; one without a key says where to set it', async () => {
    const c = clock(1_000_000_000_000);
    const codes = new TwoFactorCodes(secrets({ 'account.anna.totp': 'JBSWY3DPEHPK3PXP', 'account.bob.totp': 'GEZDGNBVGY3TQOJQ' }), c.now, c.sleep);
    await codes.fresh('anna');
    await codes.fresh('bob');
    assert.deepEqual(c.waits, []);
    assert.equal(codes.current('carol'), undefined);
    await assert.rejects(codes.fresh('carol'), /has no 2FA key \(set it on the Project page\)/);
  });
});

describe('the Project page’s files', () => {
  let root: string;
  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'pwt-project-'));
    mkdirSync(path.join(root, 'environments'));
    writeFileSync(path.join(root, 'environments', 'local.yaml'), 'id: local\nname: Local\nentryUrl: http://localhost:5180\nprojects: { shop: "@working" }\n');
    writeFileSync(path.join(root, 'environments', 'stage-file.yaml'), '# our staging\nid: staging\nname: Staging\nentryUrl: https://old.example.com\nreadOnly: true\n');
  });
  after(() => rmSync(root, { recursive: true, force: true }));
  const load = () => Workspace.load(root, path.join(root, '.data'));

  test('accounts: added, changed in place, removed; the file has no passwords', () => {
    saveAccount(load(), { id: 'anna', name: 'Anna', username: 'anna@example.com' });
    saveAccount(load(), { id: 'bob', name: 'Bob', username: 'bob@example.com' });
    saveAccount(load(), { id: 'anna', name: 'Anna (sender)', username: 'anna@example.com' });
    assert.deepEqual(
      [...load().accounts.values()].map((a) => [a.id, a.name]),
      [
        ['anna', 'Anna (sender)'],
        ['bob', 'Bob'],
      ],
    );
    assert.match(readFileSync(path.join(root, 'accounts.yaml'), 'utf8'), /^# The accounts routines sign in as/);
    removeAccount(load(), 'bob');
    assert.deepEqual([...load().accounts.keys()], ['anna']);
    assert.throws(() => saveAccount(load(), { id: 'Anna!', name: 'x', username: 'y' }), /ids must be lowercase/);
  });

  test('sites: a URL only; an existing file keeps its comments and settings; environments of this PC are left alone', () => {
    saveSite(load(), { id: 'staging', name: 'Staging', url: 'https://staging.example.com' });
    const text = readFileSync(path.join(root, 'environments', 'stage-file.yaml'), 'utf8');
    assert.match(text, /# our staging/);
    assert.match(text, /readOnly: true/);
    assert.equal(load().environments.get('staging')?.entryUrl, 'https://staging.example.com/');
    saveSite(load(), { id: 'test', name: 'Test', url: 'http://test.example.com:8080/app' });
    assert.equal(load().environments.get('test')?.entryUrl, 'http://test.example.com:8080/app');
    assert.throws(() => saveSite(load(), { id: 'x', name: 'X', url: 'test.example.com' }), /isn't a web address/);
    assert.throws(() => saveSite(load(), { id: 'x', name: 'X', url: 'ftp://test.example.com' }), /starts with https:\/\//);
    assert.throws(() => saveSite(load(), { id: 'local', name: 'Local', url: 'http://localhost:1' }), /starts projects on this PC/);
    assert.throws(() => removeSite(load(), 'local', false), /starts projects on this PC/);
    assert.throws(() => removeSite(load(), 'test', true), /is in use/);
    removeSite(load(), 'test', false);
    assert.equal(load().environments.has('test'), false);
  });

  test("a routine's sizes and variables: unknown sizes and placeholders that mean nothing are issues", () => {
    mkdirSync(path.join(root, 'flows'), { recursive: true });
    writeFileSync(
      path.join(root, 'flows', 'login.yaml'),
      'id: login\nname: Login\nsizes: [desktop-1440, gone]\ninputs: [{ name: Who, value: "{anna.username} {nobody.password}" }]\nsteps:\n  - { action: fill, target: "getByLabel(\'Code\')", value: "{anna.code} {typo}" }\n',
    );
    const messages = load().issues.filter((i) => i.file.endsWith('login.yaml')).map((i) => i.message);
    assert.ok(messages.some((m) => /sizes: unknown size "gone"/.test(m)), messages.join('\n'));
    assert.ok(messages.some((m) => /the variable "Who" has \{nobody\.password\}/.test(m)), messages.join('\n'));
    assert.ok(messages.some((m) => /a step has \{typo\}/.test(m)), messages.join('\n'));
    assert.ok(!messages.some((m) => /anna\./.test(m)), 'an account’s variables mean something');
  });
});

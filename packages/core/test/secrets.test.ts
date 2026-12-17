import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { strToU8, unzipSync, strFromU8, zipSync } from 'fflate';
import { EventBus } from '../src/events.ts';
import { LogHub } from '../src/logs.ts';
import { redactTraceFile } from '../src/runs/redact.ts';
import { SecretCipher } from '@pwt/shared/instrument';
import { SecretStore } from '../src/secrets.ts';

let dir: string;
let file: string;
/** One key for the tests (made once: asking Windows for it takes a moment). */
let cipher: SecretCipher;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pwt-secrets-'));
  cipher = new SecretCipher(path.join(dir, 'secrets.key'));
});
after(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  delete process.env.PWT_SECRET_DEMO_PASSWORD;
  delete process.env.PWT_SECRET_DEMO_PASSWORD__STAGING;
  rmSync(path.join(dir, 'secrets.local.yaml'), { force: true });
});

const store = (env: () => string | null = () => null, warn: (text: string) => void = () => {}) => {
  file = path.join(dir, 'secrets.local.yaml');
  return new SecretStore(file, env, warn, cipher);
};

describe('SecretStore', () => {
  test('an empty store when the file does not exist', () => {
    assert.deepEqual(store().all(), {});
  });

  test('set writes the file (with a header) and get reads it back', () => {
    const s = store();
    s.set('demo-password', 'demo1234');
    s.set('pin', '0042');
    assert.equal(s.get('demo-password'), 'demo1234');
    assert.equal(s.get('pin'), '0042'); // stays a string
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^# Values for secrets/);
    assert.deepEqual(s.list().map((x) => x.name), ['demo-password', 'pin']);
  });

  test('PWT_SECRET_<NAME> overrides the file', () => {
    const s = store();
    s.set('demo-password', 'from-file');
    process.env.PWT_SECRET_DEMO_PASSWORD = 'from-env';
    assert.equal(s.get('demo-password'), 'from-env');
  });

  test('a broken file reads as empty instead of crashing', () => {
    writeFileSync(path.join(dir, 'secrets.local.yaml'), 'a: [unclosed');
    assert.deepEqual(store().all(), {});
  });

  test('nameFor reuses a secret holding the same value, else picks a free name', () => {
    const s = store();
    assert.equal(s.nameFor('Password', 'x'), 'password');
    s.set('password', 'one');
    assert.equal(s.nameFor('password', 'one'), 'password');
    assert.equal(s.nameFor('password', 'two'), 'password-2');
    s.set('demo-password', 'three');
    assert.equal(s.nameFor('password', 'three'), 'demo-password');
    assert.equal(s.nameFor('Card number!', 'x'), 'card-number');
    assert.equal(s.nameFor('***', 'y'), 'secret');
  });

  test('redact replaces plain, JSON-escaped and URL-encoded values', () => {
    const s = store();
    s.set('pw', 'p@ss "w0rd"');
    s.set('short', 'ab'); // too short to redact safely
    const text = `fill p@ss "w0rd" | {"password":"p@ss \\"w0rd\\""} | password=${encodeURIComponent('p@ss "w0rd"')} | ab`;
    const out = s.redact(text);
    assert.ok(!out.includes('w0rd'), out);
    assert.equal(out.split('•••').length - 1, 3);
    assert.ok(out.endsWith('| ab'));
  });
});

describe('encrypted values', () => {
  test('the file holds no value in plain text; each value is bound to its name', () => {
    const s = store();
    s.set('demo-password', 'demo1234');
    s.set('pin', '0042');
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes('demo1234') && !text.includes('0042'), text);
    assert.match(text, /^demo-password: pwt:v1:\S+$/m);
    // Values swapped between names don't decrypt.
    const a = /^demo-password: (\S+)$/m.exec(text)![1]!;
    const b = /^pin: (\S+)$/m.exec(text)![1]!;
    writeFileSync(file, `demo-password: ${b}\npin: ${a}\n`);
    assert.deepEqual(store().all(), {});
  });

  test('a value written into the file by hand is encrypted when the app reads it', () => {
    writeFileSync(path.join(dir, 'secrets.local.yaml'), 'api-token: abc-123-xyz\n');
    const notes: string[] = [];
    const s = store(() => null, (t) => notes.push(t));
    assert.equal(s.get('api-token'), 'abc-123-xyz');
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes('abc-123-xyz'), text);
    assert.match(text, /^api-token: pwt:v1:/m);
    assert.match(notes.join('\n'), /encrypted 1 secret value/);
    assert.equal(store().get('api-token'), 'abc-123-xyz');
  });

  test("a value saved by another user or PC counts as missing, says so, and keeps its name", () => {
    const s = store();
    s.set('demo-password', 'demo1234');
    const notes: string[] = [];
    const elsewhere = new SecretStore(file, () => null, (t) => notes.push(t), new SecretCipher(path.join(dir, 'other.key')));
    assert.deepEqual(elsewhere.all(), {});
    assert.deepEqual(elsewhere.list(), [{ name: 'demo-password', source: 'file', unreadable: true }]);
    assert.match(notes.join('\n'), /can't be read on this computer.*demo-password/);
    assert.equal(elsewhere.nameFor('Demo password', 'new'), 'demo-password-2');
    // Entering it again makes it readable there.
    elsewhere.set('demo-password', 'new');
    assert.equal(elsewhere.get('demo-password'), 'new');
  });

  test('the key is kept outside the workspace; on Windows, Windows protects it (DPAPI)', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
    store().set('demo-password', 'demo1234');
    const key = JSON.parse(readFileSync(path.join(dir, 'secrets.key'), 'utf8')) as { protection: string };
    assert.equal(key.protection, 'dpapi');
  });

  test('log lines never show a secret value', () => {
    const s = store();
    s.set('demo-password', 'demo1234');
    const logs = new LogHub(new EventBus());
    logs.redactWith((t) => s.redact(t));
    logs.write('backend', 'info', 'POST /login {"email":"a@b.c","password":"demo1234"}');
    assert.equal(logs.recent().at(-1)!.text, 'POST /login {"email":"a@b.c","password":"•••"}');
  });
});

describe('values per environment', () => {
  test('"name@env" replaces the value while that environment runs; redaction covers every environment', () => {
    let env: string | null = null;
    const s = store(() => env);
    s.set('demo-password', 'local-pw');
    s.set('demo-password@staging', 'staging-pw');
    s.set('api-token@staging', 'tok-staging');
    assert.deepEqual(s.all(), { 'demo-password': 'local-pw' });
    env = 'staging';
    assert.deepEqual(s.all(), { 'demo-password': 'staging-pw', 'api-token': 'tok-staging' });
    env = 'other';
    assert.deepEqual(s.all(), { 'demo-password': 'local-pw' });
    assert.deepEqual(s.list().map((x) => x.name), ['api-token@staging', 'demo-password', 'demo-password@staging']);
    assert.equal(s.redact('local-pw staging-pw tok-staging'), '••• ••• •••');
  });

  test('as environment variables: PWT_SECRET_<NAME>__<ENV>', () => {
    process.env.PWT_SECRET_DEMO_PASSWORD__STAGING = 'from-env';
    const s = store(() => 'staging');
    assert.equal(s.all()['demo-password'], 'from-env');
    assert.deepEqual(s.list().find((x) => x.name === 'demo-password@staging'), { name: 'demo-password@staging', source: 'env' });
  });
});

describe('redactTraceFile', () => {
  test('scrubs text entries, leaves binary ones, keeps the zip readable', () => {
    const zip = path.join(dir, 'trace.zip');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
    writeFileSync(
      zip,
      zipSync({
        'test.trace': strToU8('{"type":"action","params":{"value":"hunter22"}}\n'),
        'resources/abc.json': strToU8('{"email":"a@b.c","password":"hunter22"}'),
        'resources/shot.png': png,
        'other.txt': strToU8('nothing secret'),
      }),
    );
    const changed = redactTraceFile(zip, (t) => t.split('hunter22').join('•••'));
    assert.equal(changed, 2);
    const entries = unzipSync(readFileSync(zip));
    assert.equal(strFromU8(entries['test.trace']!), '{"type":"action","params":{"value":"•••"}}\n');
    assert.ok(!strFromU8(entries['resources/abc.json']!).includes('hunter22'));
    assert.deepEqual(entries['resources/shot.png'], png);
    assert.equal(strFromU8(entries['other.txt']!), 'nothing secret');
  });

  test('untouched when there is nothing to redact', () => {
    const zip = path.join(dir, 'clean.zip');
    const bytes = zipSync({ 'test.trace': strToU8('{}') });
    writeFileSync(zip, bytes);
    assert.equal(redactTraceFile(zip, (t) => t), 0);
    assert.deepEqual(new Uint8Array(readFileSync(zip)), bytes);
  });
});

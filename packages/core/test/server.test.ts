// Who may use the API: this computer's own programs and PlaywriteTester's own
// pages; not another website open in the browser, nor a name rebound to 127.0.0.1.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refusal } from '../src/api/server.ts';

test("the app's own pages and programs on this computer are answered", () => {
  assert.equal(refusal('localhost:4317', 'http://localhost:4317', 4317), undefined);
  assert.equal(refusal('127.0.0.1:4317', 'http://127.0.0.1:4317', 4317), undefined);
  // The CLI and test workers send no Origin.
  assert.equal(refusal('127.0.0.1:4317', undefined, 4317), undefined);
});

test('another website, a sandboxed page, or a host name rebound to this computer is refused', () => {
  assert.match(refusal('localhost:4317', 'https://example.com', 4317) ?? '', /isn't PlaywriteTester's own page/);
  assert.match(refusal('localhost:4317', 'http://localhost:5173', 4317) ?? '', /isn't PlaywriteTester's own page/);
  assert.match(refusal('localhost:4317', 'null', 4317) ?? '', /isn't PlaywriteTester's own page/);
  assert.match(refusal('rebound.example:4317', undefined, 4317) ?? '', /isn't this computer/);
  assert.match(refusal(undefined, undefined, 4317) ?? '', /isn't this computer/);
});

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkLocatorCode, parseLocatorCode } from '../src/instrument/locator.ts';

describe('parseLocatorCode', () => {
  test('codegen-style chains', () => {
    assert.deepEqual(parseLocatorCode("getByRole('button', { name: 'Add to cart' })"), [
      { name: 'getByRole', args: ['button', { name: 'Add to cart' }] },
    ]);
    const chain = parseLocatorCode("getByRole('listitem').filter({ hasText: 'Camp Mug' }).getByRole('button').first()");
    assert.deepEqual(
      chain.map((c) => c.name),
      ['getByRole', 'filter', 'getByRole', 'first'],
    );
    assert.deepEqual(chain[1]!.args, [{ hasText: 'Camp Mug' }]);
  });

  test('iframes', () => {
    const calls = parseLocatorCode(`locator('iframe[title="Card details"]').contentFrame().getByRole('textbox', { name: 'Card number' })`);
    assert.deepEqual(
      calls.map((c) => c.name),
      ['locator', 'contentFrame', 'getByRole'],
    );
    assert.equal(calls[0]!.args[0], 'iframe[title="Card details"]');
  });

  test('literals: escapes, double quotes, numbers, booleans, regexes', () => {
    const [call] = parseLocatorCode(`getByText("It's \\"here\\"", { exact: true })`);
    assert.deepEqual(call!.args, [`It's "here"`, { exact: true }]);
    assert.deepEqual(parseLocatorCode('nth(2)')[0]!.args, [2]);
    const re = parseLocatorCode('getByText(/^Imported \\d+ items?/i)')[0]!.args[0];
    assert.ok(re instanceof RegExp);
    assert.equal((re as RegExp).flags, 'i');
    assert.ok((re as RegExp).test('imported 3 items'));
  });

  test('a leading "page." is accepted', () => {
    assert.equal(parseLocatorCode("page.getByTestId('cart-link')")[0]!.name, 'getByTestId');
  });

  test('anything that is not a whitelisted locator method is refused', () => {
    assert.throws(() => parseLocatorCode("evaluate('alert(1)')"), /not a locator method/);
    assert.throws(() => parseLocatorCode("getByRole('button').click()"), /not a locator method/);
    assert.throws(() => parseLocatorCode("getByRole('button'); process.exit()"), /unexpected/);
    assert.throws(() => parseLocatorCode(''), Error);
  });
});

describe('checkLocatorCode', () => {
  test('null when valid, a message when not', () => {
    assert.equal(checkLocatorCode("getByLabel('Email')"), null);
    assert.match(checkLocatorCode("getByLabel('Email'") ?? '', /./);
    assert.match(checkLocatorCode('fetch()') ?? '', /not a locator method/);
  });
});

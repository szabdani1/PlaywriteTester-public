// The full purchase: product options, quick-add, cart edits, promo codes,
// checkout form validation, and the order confirmation.
import { expect, test } from '@pwt/routine';
import { expectCartCount } from './helpers.ts';

test('buy products end to end', async ({ page }) => {
  await test.step('open a product page', async () => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Trail Runner' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Trail Runner' })).toBeVisible();
  });

  await test.step('size is required', async () => {
    await page.getByRole('button', { name: 'Add to cart' }).click();
    await expect(page.getByText('Please choose a size.')).toBeVisible();
  });

  await test.step('add size 42, quantity 2', async () => {
    await page.getByLabel('Size').selectOption('42');
    await page.getByRole('button', { name: 'Increase quantity' }).click();
    await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('2');
    await page.getByRole('button', { name: 'Add to cart' }).click();
    await expect(page.getByText('Added 2 × Trail Runner to your cart')).toBeVisible();
    await expectCartCount(page, 2);
  });

  await test.step('quick-add a mug from the catalog', async () => {
    await page.getByRole('link', { name: '← Back to shop' }).click();
    await page.getByRole('button', { name: 'Add Camp Mug to cart' }).click();
    await expectCartCount(page, 3);
  });

  await test.step('edit the cart', async () => {
    await page.getByTestId('cart-link').click();
    await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Cart items' }).getByRole('listitem')).toHaveCount(2);
    await page.getByRole('button', { name: 'Increase quantity of Camp Mug' }).click();
    await expect(page.getByLabel('Quantity of Camp Mug', { exact: true })).toHaveValue('2');
    await expectCartCount(page, 4);
  });

  await test.step('apply a promo code', async () => {
    const code = page.getByLabel('Promo code');
    await code.fill('FREESTUFF');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByText('is not a valid promo code')).toBeVisible();
    await code.fill('weekend10');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByText('Discount (WEEKEND10)')).toBeVisible();
    // 2 × €129 + 2 × €18 = €294, minus 10 %
    await expect(page.getByTestId('cart-total')).toHaveText('€264.60');
  });

  await test.step('checkout validates the form', async () => {
    await page.getByRole('link', { name: 'Checkout' }).click();
    await page.getByRole('button', { name: /Place order/ }).click();
    await expect(page.getByText(/Please fix \d+ fields/)).toBeVisible();
    await expect(page.getByText('Enter a valid email address.')).toBeVisible();
  });

  await test.step('fill in shipping and payment', async () => {
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByLabel('Full name').fill('Ada Lovelace');
    await page.getByLabel('Street address').fill('Andrássy út 1');
    await page.getByLabel('Postal code').fill('1061');
    await page.getByLabel('City').fill('Budapest');
    await page.getByLabel('Country').selectOption('Hungary');
    await page.getByLabel(/Express/).check();
    // Card fields are in a cross-origin iframe (like a payment provider's).
    const card = page.getByTitle('Card details').contentFrame();
    await card.getByLabel('Card number').fill('4242 4242 4242 4242');
    await card.getByLabel('Expiry').fill('12/30');
    await card.getByLabel('CVC').fill('123');
    await page.getByLabel('I accept the terms and conditions').check();
    // €264.60 + €12.90 express shipping
    await expect(page.getByTestId('order-total')).toHaveText('€277.50');
  });

  await test.step('place the order', async () => {
    await page.getByRole('button', { name: /Place order/ }).click();
    await expect(page.getByRole('heading', { name: 'Thank you, Ada!' })).toBeVisible();
    await expect(page.getByTestId('order-id')).toHaveText(/^#[A-F0-9]{6}$/);
    await expectCartCount(page, 0);
  });
});

// Browse the catalog: search, empty results, category filter, sorting, product page.
import { expect, test } from '@pwt/routine';
import { productList } from './helpers.ts';

test('browse the catalog', async ({ page }) => {
  const products = productList(page);
  const search = page.getByLabel('Search products');

  await test.step('open the shop', async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Gear for the weekend' })).toBeVisible();
    await expect(products).toHaveCount(8);
  });

  await test.step('search for "bottle"', async () => {
    await search.fill('bottle');
    await expect(products).toHaveCount(1);
    await expect(products.first()).toContainText('Thermo Bottle');
  });

  await test.step('search with no results', async () => {
    await search.fill('kayak');
    await expect(page.getByText('No products match your search.')).toBeVisible();
    await search.clear();
    await expect(products).toHaveCount(8);
  });

  await test.step('filter by category', async () => {
    await page.getByRole('button', { name: 'Bags', exact: true }).click();
    await expect(products).toHaveCount(2);
    await expect(page).toHaveURL(/category=bags/);
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await expect(products).toHaveCount(8);
  });

  await test.step('sort by price, high to low', async () => {
    await page.getByLabel('Sort by').selectOption('price-desc');
    await expect(products.first()).toContainText('Rain Shell');
    await expect(products.last()).toContainText('Camp Mug');
  });

  await test.step('open a product page', async () => {
    await page.getByRole('link', { name: 'Approach Shoe' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Approach Shoe' })).toBeVisible();
    await expect(page).toHaveURL(/\/product\/8$/);
  });

  await test.step('back to the shop', async () => {
    await page.getByRole('link', { name: '← Back to shop' }).click();
    await expect(products).toHaveCount(8);
  });
});

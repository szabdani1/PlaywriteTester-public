// Shared bits for the Trailhead routines. Not a routine itself (no .spec in the name).
import { expect, type Page } from '@pwt/routine';

/** On phones the main navigation sits behind the "Menu" button; on desktop this is a no-op. */
export async function openNav(page: Page) {
  const menu = page.getByRole('button', { name: 'Menu' });
  if ((await menu.isVisible()) && (await menu.getAttribute('aria-expanded')) !== 'true') await menu.click();
}

export const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

export const productList = (page: Page) => page.getByRole('list', { name: 'Products' }).getByRole('listitem');

export async function expectCartCount(page: Page, count: number) {
  await expect(page.getByTestId('cart-link')).toHaveAccessibleName(`Cart, ${count} item${count === 1 ? '' : 's'}`);
}

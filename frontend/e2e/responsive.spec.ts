import { expect, test } from '@playwright/test';
import { signIn } from './auth';

test('mobile layout uses the drawer navigation and has no horizontal page scroll', async ({ page }) => {
  await signIn(page);
  for (const path of ['/', '/customers', '/customers/duplicates', '/orders', '/products', '/segments', '/segments/seasonal', '/lists', '/campaigns', '/reports', '/import-export', '/users', '/users/audit', '/settings', '/account']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow on ${path}`).toBeLessThanOrEqual(1);
  }
  await page.getByRole('button', { name: /open menu|menu/i }).first().click();
  await expect(page.getByRole('link', { name: 'Customers' }).first()).toBeVisible();
});

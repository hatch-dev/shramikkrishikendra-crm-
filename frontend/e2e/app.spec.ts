import { expect, test } from '@playwright/test';
import { EMAIL, signIn } from './auth';

test('protected pages redirect to sign-in', async ({ page }) => {
  await page.goto('/customers');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible();
});

test('wrong password shows the generic error', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(EMAIL || 'someone@example.com');
  await page.getByLabel('Password').fill('definitely-not-the-password');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Email or password is incorrect.')).toBeVisible();
});

test('empty sign-in shows field validation', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
});

test('signed-in admin can open every module and the session survives a reload', async ({ page }) => {
  await signIn(page);
  const modules: [string, string | RegExp][] = [
    ['Customers', 'Customers'],
    ['Orders', 'Orders'],
    ['Products', 'Products'],
    ['Segments', 'Segment builder'],
    ['Lists', 'Lists'],
    ['WhatsApp Campaigns', 'WhatsApp campaigns'],
    ['Reports', 'Reports'],
    ['Import / Export', 'Import / Export'],
    ['Users', 'Users'],
    ['Settings & Integrations', /Settings and integrations/i],
  ];
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const [link, heading] of modules) {
    await nav.getByRole('link', { name: link, exact: false }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: false })).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  }
  // Refresh-token cookie restores the session after a full reload.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: /Settings and integrations/i })).toBeVisible();
});

test('sign out ends the session', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: /sign out/i }).first().click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/customers');
  await expect(page).toHaveURL(/\/login/);
});

test('dashboard loads real figures and draws the trend chart', async ({ page }) => {
  await signIn(page);
  await expect(page.getByText('Total customers')).toBeVisible();
  const chart = page.getByRole('img', { name: 'Sales and orders by month' });
  await expect(chart).toBeVisible();
  await expect(chart.locator('canvas')).toHaveCount(1, { timeout: 10_000 });
});

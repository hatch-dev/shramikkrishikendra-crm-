import { defineConfig, devices } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// Browser tests against a running API (default http://localhost:3000, proxied by Vite).
// Credentials: E2E_EMAIL / E2E_PASSWORD, falling back to BOOTSTRAP_ADMIN_* in backend/.env for local runs.
if (!process.env.E2E_EMAIL && existsSync('../backend/.env')) {
  const env = parseEnv(readFileSync('../backend/.env', 'utf8'));
  process.env.E2E_EMAIL = env.BOOTSTRAP_ADMIN_EMAIL;
  process.env.E2E_PASSWORD = env.BOOTSTRAP_ADMIN_PASSWORD;
}

// Uses the installed Google Chrome by default; set PW_CHANNEL=chromium after `npx playwright install chromium`.
const browserChannel = process.env.PW_CHANNEL ?? 'chrome';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: browserChannel, viewport: { width: 1440, height: 900 } }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'], channel: browserChannel }, testMatch: /responsive\.spec\.ts/ },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : { command: 'npx vite --port 5173 --strictPort --bypass-lock', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
});

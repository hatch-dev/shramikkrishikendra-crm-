import 'dotenv/config';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// API end-to-end tests against the test database (TEST_DATABASE_URL), run in one process.
// The test database is wiped by global-setup: never point TEST_DATABASE_URL at real data.
const testDb = process.env.TEST_DATABASE_URL ?? '';

export default defineConfig({
  test: {
    include: ['test/e2e/**/*.e2e.spec.ts'],
    environment: 'node',
    globalSetup: ['test/e2e/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 120000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDb,
      REDIS_URL: '',
      QUEUE_DRIVER: 'inline',
      SMTP_HOST: '',
      STORAGE_DIR: './storage-test',
      COOKIE_SECURE: 'false',
    },
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});

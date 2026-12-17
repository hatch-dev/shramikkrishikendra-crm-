import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Unit tests: pure logic, no database. SWC keeps decorator metadata for Nest classes.
export default defineConfig({
  test: { include: ['test/unit/**/*.spec.ts'], environment: 'node', globals: false },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});

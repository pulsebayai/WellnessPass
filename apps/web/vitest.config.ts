import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests for apps/web server-side libraries (node env). Playwright e2e lives in e2e/ and is not collected here.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('.', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['lib/**/*.test.ts'],
    passWithNoTests: true,
  },
});

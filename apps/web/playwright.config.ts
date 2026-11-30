import { defineConfig, devices } from '@playwright/test';
import { STORAGE } from './e2e/global-setup';

const baseURL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const local = baseURL.startsWith('http://localhost');

export default defineConfig({
  testDir: './e2e',
  outputDir: '../../test-results/playwright-output',
  globalSetup: './e2e/global-setup.ts',
  // Hosted runs include cold starts and India↔region latency; assertions get more headroom than locally.
  expect: { timeout: local ? 5_000 : 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: '../../test-results/junit-web-e2e.xml' }],
    ['json', { outputFile: '../../test-results/web-e2e.json' }],
    ['html', { outputFolder: '../../test-results/playwright-report', open: 'never' }],
  ],
  use: {
    baseURL,
    // Hosted runs: no traces (they would record the fixture PIN and session tokens — review S2).
    trace: local ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    // Vercel protection bypass cookie for our origin only (see e2e/global-setup.ts).
    storageState: STORAGE,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: local
    ? { command: 'pnpm start', url: baseURL, reuseExistingServer: true, timeout: 120_000 }
    : undefined,
});

import { defineConfig, devices } from '@playwright/test';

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
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Vercel protection bypass cookie for our origin only (see e2e/global-setup.ts).
    storageState: '../../test-results/.auth/bypass.json',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: local
    ? { command: 'pnpm start', url: baseURL, reuseExistingServer: true, timeout: 120_000 }
    : undefined,
});

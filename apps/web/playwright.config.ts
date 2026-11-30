import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const local = baseURL.startsWith('http://localhost');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: '../../test-results/junit-web-e2e.xml' }],
    ['json', { outputFile: '../../test-results/web-e2e.json' }],
    ['html', { outputFolder: '../../test-results/playwright-report', open: 'never' }],
  ],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: local
    ? { command: 'pnpm start', url: baseURL, reuseExistingServer: true, timeout: 120_000 }
    : undefined,
});

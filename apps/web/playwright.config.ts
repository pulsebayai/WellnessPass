import { defineConfig, devices } from '@playwright/test';
import { STORAGE } from './e2e/global-setup';

const baseURL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const local = baseURL.startsWith('http://localhost');
// One id per `playwright test` run (02 plan step 12): names throwaway centers e2e-tmp-<runId>-<n> and the ledger files
// that global-teardown reads. Set here in the main process, so every worker inherits the same value.
process.env.WP_E2E_RUN_ID ||= `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

export default defineConfig({
  testDir: './e2e',
  outputDir: '../../test-results/playwright-output',
  globalSetup: './e2e/global-setup.ts',
  // Deletes this run's throwaway +91 90000 5xxxx users and deactivates its e2e-tmp centers (service key only).
  globalTeardown: './e2e/global-teardown.ts',
  // Hosted runs include cold starts and India↔region latency; assertions get more headroom than locally.
  expect: { timeout: local ? 5_000 : 15_000 },
  // Test timeout: local (PR CI, the ephemeral stack) keeps Playwright's default 30 s exactly; hosted gets 60 s
  // (maint nightly-green decision 4, owner 11 Dec 2026; assertions above stay 15 s; API latency stays gated by T6/T8/T12/T14).
  timeout: local ? 30_000 : 60_000,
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
  projects: [
    // Signs in the fixture center admin and platform admin once (storageState files outside test-results/; T-2).
    { name: 'setup', testMatch: /auth\.setup\.ts$/, use: { ...devices['Desktop Chrome'] } },
    // 14 S8 (approved L-1 #3): the web app's specs live in e2e/web-app/** under their own config and CI job.
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, dependencies: ['setup'], testIgnore: /\/web-app\// },
  ],
  webServer: local
    ? { command: 'pnpm start', url: baseURL, reuseExistingServer: true, timeout: 120_000 }
    : undefined,
});

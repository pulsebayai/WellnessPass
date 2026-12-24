// 14 pw-web: Playwright on the web app (Expo web export served by scripts/web-app-serve.ts), spec T1/T2/T5; plan S8.
// CI job `web-app e2e` runs `pnpm --filter @wp/web exec playwright test -c e2e/web-app/playwright.config.ts` after
// `pnpm build:web-app`; the console config (apps/web/playwright.config.ts) ignores this folder (approved L-1 #3).
// One origin (C-3): http://127.0.0.1:8081 for the serve bind, this baseURL and webServer url, and the console job's
// NEXT_PUBLIC_WP_WEB_APP_URL (pinned by scripts/tests/web-app-wiring.test.sh); no second host name for it.
import { defineConfig, devices } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

const LOCAL_ORIGIN = 'http://127.0.0.1:8081';
const baseURL = process.env.WP_WEB_APP_URL ?? LOCAL_ORIGIN;
const local = baseURL.startsWith('http://127.0.0.1');
const REPO_ROOT = path.resolve(__dirname, '../../../..');
// Same run id rule as the console config: global-teardown deletes this run's 5xxxx users and deactivates its centres.
process.env.WP_E2E_RUN_ID ||= `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
// Hosted only: the web-app-setup project writes the Vercel bypass cookie here (outside test-results/, never uploaded).
process.env.WP_WEB_APP_BYPASS_STORAGE ||= path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), 'wp-web-app-bypass.json');
// S13: only dev/staging (Vercel protection) get VERCEL_WEB_APP_BYPASS. Prod's web app is public and its smoke step
// runs `--grep @smoke --no-deps`, so without a bypass there is no setup project and no storageState file to read.
const bypass = !local && Boolean(process.env.VERCEL_WEB_APP_BYPASS);
const hosted = bypass ? { storageState: process.env.WP_WEB_APP_BYPASS_STORAGE } : {};
const deps = bypass ? ['web-app-setup'] : [];

export default defineConfig({
  testDir: '.',
  outputDir: '../../../../test-results/playwright-output-web-app',
  globalTeardown: '../global-teardown.ts',
  expect: { timeout: local ? 5_000 : 15_000 },
  timeout: local ? 30_000 : 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: '../../../../test-results/junit-web-app-e2e.xml' }],
    ['json', { outputFile: '../../../../test-results/web-app-e2e.json' }],
    ['html', { outputFolder: '../../../../test-results/playwright-report-web-app', open: 'never' }],
  ],
  use: {
    baseURL,
    // Hosted runs: no traces (they would record the fixture PIN and session tokens; spec T1, T9).
    trace: local ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Hosted dev/staging only (Vercel protection, VERCEL_WEB_APP_BYPASS set): gets the bypass cookie for the web-app origin.
    ...(bypass ? [{ name: 'web-app-setup', testMatch: /bypass\.setup\.ts$/ }] : []),
    { name: 'web-app-chromium', use: { ...devices['Pixel 7'], ...hosted }, dependencies: deps },
    // build-output.spec.ts reads files, not a browser: it runs once, in web-app-chromium.
    { name: 'web-app-webkit', use: { ...devices['iPad (gen 7)'], ...hosted }, dependencies: deps, testIgnore: /build-output\.spec\.ts$/ },
    { name: 'web-app-desktop', use: { ...devices['Desktop Chrome'], ...hosted }, dependencies: deps, grep: /@desktop|@smoke/, testIgnore: /build-output\.spec\.ts$/ },
  ],
  webServer: local
    ? { command: 'pnpm serve:web-app', cwd: REPO_ROOT, url: LOCAL_ORIGIN, reuseExistingServer: true, timeout: 60_000 }
    : undefined,
});

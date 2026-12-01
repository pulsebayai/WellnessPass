// 02 step 12 — `setup` project (playwright.config.ts): the fixture center admin (…0003) and platform admin (…0004)
// sign in once; their storageState (session cookies merged with the Vercel bypass cookie from global-setup) is
// reused by later specs via storageFor('ca' | 'pa'). Spec Test strategy §6 (b), plan T-2: 2 paced pin-login calls.
// Files live under RUNNER_TEMP / os.tmpdir(), never under test-results/ (never uploaded as evidence).
import { expect, test as setup } from '@playwright/test';
import { PHONES, signInPaced, storageFor } from './helpers';
import { pinLoginBudget } from './test-utils/admin-db';

const baseURL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const local = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(baseURL);

// Dependency projects ignore --grep, so `playwright test --grep @smoke` (prod) would still run this file.
// Hosted runs with fixtures always pass FIXTURE_PIN (dev/staging regression); prod has none: never sign in there.
setup.skip(!local && !process.env.FIXTURE_PIN, 'hosted target without FIXTURE_PIN (prod smoke): no fixture sign-in');

setup.beforeAll(async () => {
  await pinLoginBudget.prepare(2);
});

const PERSONAS = [
  { who: 'ca', phone: PHONES.admin },
  { who: 'pa', phone: PHONES.platformAdmin },
] as const;

for (const { who, phone } of PERSONAS) {
  setup(`sign in ${who} (…${phone.slice(-4)}) once and save its storage state`, async ({ page }) => {
    await signInPaced(page, phone, pinLoginBudget);
    await expect(page).toHaveURL(/\/console$/);
    await page.context().storageState({ path: storageFor(who) });
  });
}

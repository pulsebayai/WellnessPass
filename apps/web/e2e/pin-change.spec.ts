// 02 step 29 — web forced PIN change (AC-27, UX-AC-7 web, UX-AC-8, UX-AC-26 second half; spec UX §1, §4b, §10).
// A correct temporary PIN at /login leads to "Set a new PIN" on the same card (no URL change, PINs in React state
// only), then pin-change, then admission, and only then the sb- / wp_active_center cookies. A user who is not admitted
// keeps the new PIN and sees "Your new PIN is saved. This console is for center admins. Use the Wellness Pass app."
// Data (docs/test-data.md): throwaway +91 90000 5xxxx accounts named `E2E Tmp …` and e2e-tmp-<runId>-<n> centers via
// test-utils/admin-db; temporary PINs come from the real `admin_reset_pin` (actor: fixture platform admin …0004).
// Users are deleted and centers deactivated in afterAll and by global-teardown. Every case needs the service key
// (local stack and hosted dev only), so all skip on staging. Fixture users, roles and PINs are never changed.
// Per-IP budget (T-2): 7 paced pin-login calls; 7 paced pin-change submits (pinChangeBudget, bucket pin-change:*).
// The mismatch / weak / same-as-temporary submits are expected to be stopped client-side (spec UX §1), so about 4
// of the 7 reach pin-change; they are paced anyway in case the server check answers instead.
// Not @smoke: writes data.
import { expect, test, type BrowserContext, type Page, type Response } from '@playwright/test';
import { isValidPin } from '@wp/domain';
import { FIXTURE_PIN, formAlert, RATE_LIMITED_TEXT, signIn, signInPaced, storageFor } from './helpers';
import { STORAGE } from './global-setup';
import {
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureCenterId,
  hasServiceKey,
  mustChangePin,
  pinChangeBudget,
  pinLoginBudget,
  resetPin,
  type ThrowawayUser,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for throwaway users with temporary PINs (local and dev only)';

// Copy: spec UX §1 and §10.
const TITLE = 'Set a new PIN';
const BODY = 'Welcome, this is your first sign-in. Choose a 6-digit PIN only you know.';
const RULES = '6 digits. No repeated or sequential digits (like 111111 or 123456). Not your temporary PIN.';
const SAVE = 'Save PIN and sign in';
const BACK = 'Back to sign in';
const MISMATCH = "PINs don't match.";
const WEAK = 'Choose a less obvious PIN.';
const SAME = 'Choose a PIN different from your temporary PIN.';
const SAVED_NOT_ADMITTED = 'Your new PIN is saved. This console is for center admins. Use the Wellness Pass app.';
const REJECTED = 'This console is for center admins.';
const INCORRECT = 'Phone or PIN is incorrect.';

// ---------- data ----------

/** Resets the user's PIN through admin_reset_pin until the temporary PIN itself passes isValidPin (keeps the
 * "same as temporary" case from tripping the weak-PIN check first). Returns the temporary PIN. */
async function giveTemporaryPin(user: ThrowawayUser, centerId: string): Promise<string> {
  for (let i = 0; i < 6; i++) {
    const pin = await resetPin({ centerId, userId: user.id, reason: 'E2E temporary PIN' });
    if (isValidPin(pin)) return pin;
  }
  throw new Error('could not get a valid-looking temporary PIN in 6 resets');
}

/** A random PIN that passes isValidPin and differs from every PIN given. */
function freshPin(...not: string[]): string {
  for (;;) {
    const p = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
    if (isValidPin(p) && !not.includes(p) && p !== FIXTURE_PIN) return p;
  }
}

// ---------- locators ----------

const title = (page: Page) => page.getByRole('heading', { name: TITLE });
const newPinField = (page: Page) => page.getByLabel('New PIN', { exact: true });
const confirmField = (page: Page) => page.getByLabel('Confirm new PIN', { exact: true });
const saveButton = (page: Page) => page.getByRole('button', { name: SAVE });

// ---------- cookies ----------

const isSessionCookie = (name: string) => /^sb-/.test(name) || name === 'wp_active_center';

async function sessionCookies(context: BrowserContext): Promise<string[]> {
  return (await context.cookies()).filter((c) => isSessionCookie(c.name)).map((c) => c.name);
}

/** Records every Set-Cookie that writes (not expires) an sb- or wp_active_center cookie, in arrival order. */
function watchCookieWrites(page: Page) {
  const writes: string[] = [];
  const onResponse = async (r: Response) => {
    const headers = await r.headersArray().catch(() => []);
    for (const h of headers) {
      if (h.name.toLowerCase() !== 'set-cookie') continue;
      const name = h.value.split('=')[0]!.trim();
      const expiring = /max-age=0(?!\d)/i.test(h.value) || /expires=thu, 01 jan 1970/i.test(h.value);
      if (isSessionCookie(name) && !expiring) writes.push(`${name} ← ${r.request().method()} ${new URL(r.url()).pathname}`);
    }
  };
  page.on('response', onResponse);
  return { writes, stop: () => page.off('response', onResponse) };
}

// ---------- steps ----------

/**
 * One paced pin-login call with a temporary PIN; expects the "Set a new PIN" step on the same /login card.
 * Today (before step 29) pin-login's 403 pin_change_required surfaces as a form alert instead.
 */
async function signInToSetPin(page: Page, local: string, tempPin: string): Promise<void> {
  await pinLoginBudget.take();
  await signIn(page, local, tempPin);
  await expect(title(page).or(formAlert(page)).first()).toBeVisible({ timeout: 30_000 });
  if (await formAlert(page).isVisible()) {
    const text = (await formAlert(page).textContent())?.trim() ?? '';
    if (text === RATE_LIMITED_TEXT) throw pinLoginBudget.rateLimited(`sign-in as …${local.slice(-4)}`);
    expect(text, `"${TITLE}" expected after a correct temporary PIN, got a form alert`).toBe('');
  }
  await expect(title(page)).toBeVisible();
}

/** Fills both fields and presses "Save PIN and sign in" (one paced pin-change slot). */
async function submitNewPin(page: Page, newPin: string, confirm: string): Promise<void> {
  await newPinField(page).fill(newPin);
  await confirmField(page).fill(confirm);
  await pinChangeBudget.take();
  await saveButton(page).click();
}

/** Fails naming the bucket when the rate-limit copy shows anywhere on the page after a pin-change submit. */
async function failIfRateLimited(page: Page, context: string): Promise<void> {
  if (await page.getByText(RATE_LIMITED_TEXT).isVisible()) throw pinChangeBudget.rateLimited(context);
}

/** A valid new PIN, saved: waits for /console or a form alert (not admitted). */
async function saveValidPin(page: Page, newPin: string): Promise<'console' | 'alert'> {
  await submitNewPin(page, newPin, newPin);
  const outcome = await Promise.race([
    page
      .waitForURL((u) => u.pathname === '/console' || u.pathname.startsWith('/console/'), { timeout: 30_000, waitUntil: 'commit' })
      .then(() => 'console' as const, () => 'timeout' as const),
    formAlert(page).waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'alert' as const, () => 'timeout' as const),
  ]);
  await failIfRateLimited(page, 'save a valid new PIN');
  expect(outcome, 'saving a valid PIN ends on /console or with a form alert').not.toBe('timeout');
  return outcome as 'console' | 'alert';
}

test.describe('web forced PIN change (AC-27, UX-AC-7/8, UX-AC-26)', () => {
  test.beforeAll(async () => {
    // pin-login: CA 1 + staff 2 + URL/cookie case 3 + Staff-row case 1. pin-change: 4 + 1 + 1 + 1 submits.
    await pinLoginBudget.prepare(7);
    await pinChangeBudget.prepare(7);
  });

  test.afterAll(async () => {
    if (!hasServiceKey()) return;
    await deleteThrowawayUsers();
    await deactivateThrowawayCenters();
  });

  test('UX-AC-7: temp-PIN center admin → "Set a new PIN" with rules; mismatch, 123456 and the temporary PIN are refused; a valid PIN → /console, cookies only after admission', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    const user = await createThrowawayUser();
    await assignRole(user.id, 'center_admin', center.id);
    const temp = await giveTemporaryPin(user, center.id);
    const watch = watchCookieWrites(page);

    await signInToSetPin(page, user.local, temp);
    // Same card, no URL change; no session until a valid PIN is saved.
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText(BODY, { exact: true })).toBeVisible();
    await expect(page.getByText(RULES, { exact: true })).toBeVisible();
    for (const field of [newPinField(page), confirmField(page)]) {
      await expect(field).toHaveAttribute('type', 'password');
      await expect(field).toHaveAttribute('inputmode', 'numeric');
      await expect(field).toHaveAttribute('autocomplete', 'new-password');
      await expect(field).toHaveAttribute('maxlength', '6');
    }
    await expect(saveButton(page), 'primary disabled until both fields have 6 digits').toBeDisabled();
    await expect(page.getByRole('button', { name: BACK })).toBeVisible();
    expect(await sessionCookies(context), 'no session cookie at the Set a new PIN step').toEqual([]);

    const valid = freshPin(temp);

    // Mismatch → copy under Confirm; Confirm cleared and focused.
    await submitNewPin(page, valid, freshPin(temp, valid));
    await failIfRateLimited(page, 'mismatch');
    await expect(page.getByText(MISMATCH)).toBeVisible();
    await expect(confirmField(page)).toHaveValue('');
    await expect(confirmField(page)).toBeFocused();

    // Weak → copy under New PIN; both cleared, New PIN focused.
    await submitNewPin(page, '123456', '123456');
    await failIfRateLimited(page, 'weak PIN');
    await expect(page.getByText(WEAK)).toBeVisible();
    await expect(newPinField(page)).toHaveValue('');
    await expect(confirmField(page)).toHaveValue('');
    await expect(newPinField(page)).toBeFocused();

    // Same as the temporary PIN → copy under New PIN; both cleared, New PIN focused.
    await submitNewPin(page, temp, temp);
    await failIfRateLimited(page, 'same as temporary');
    await expect(page.getByText(SAME)).toBeVisible();
    await expect(newPinField(page)).toHaveValue('');
    await expect(confirmField(page)).toHaveValue('');
    await expect(newPinField(page)).toBeFocused();

    await expect(page, 'still on /login, no URL change').toHaveURL(/\/login$/);
    expect(await mustChangePin(user.id), 'nothing saved by the refused PINs').toBe(true);
    expect(await sessionCookies(context), 'no session cookie before a valid PIN').toEqual([]);
    expect(watch.writes, 'no sb- / wp_active_center Set-Cookie before a valid PIN').toEqual([]);

    // Valid → pin-change, admission, then the cookies.
    expect(await saveValidPin(page, valid), `admitted center admin lands on /console (alert: ${(await formAlert(page).allTextContents()).join(' ')})`).toBe('console');
    await expect(page).toHaveURL(/\/console$/);
    expect((await sessionCookies(context)).some((n) => /^sb-/.test(n)), 'sb- session cookie written').toBe(true);
    const active = (await context.cookies()).filter((c) => c.name === 'wp_active_center').map((c) => c.value);
    expect(active, 'wp_active_center = the only eligible center').toEqual([center.id]);
    expect(await mustChangePin(user.id), 'new PIN saved').toBe(false);
    watch.stop();
  });

  test('UX-AC-8: temp-PIN staff saves a valid PIN → "Your new PIN is saved. This console is for center admins…", no cookie; the new PIN is kept', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const user = await createThrowawayUser();
    await assignRole(user.id, 'staff', centerId);
    const temp = await giveTemporaryPin(user, centerId);
    const watch = watchCookieWrites(page);

    await signInToSetPin(page, user.local, temp);
    const valid = freshPin(temp);
    expect(await saveValidPin(page, valid), 'staff is not admitted').toBe('alert');
    await expect(formAlert(page)).toHaveText(SAVED_NOT_ADMITTED);
    await expect(page).toHaveURL(/\/login$/);
    await expect(title(page), 'back on the sign-in step').toHaveCount(0);
    expect(await sessionCookies(context), 'no sb- / wp_active_center cookie').toEqual([]);
    expect(watch.writes, 'no sb- / wp_active_center Set-Cookie at any point').toEqual([]);
    expect(await mustChangePin(user.id), 'the new PIN is saved although not admitted (AC-27)').toBe(false);
    watch.stop();

    // The new PIN is kept: it signs in to the ordinary rejection, not another PIN change.
    expect(await signInPaced(page, user.local, pinLoginBudget, valid)).toBe('alert');
    await expect(formAlert(page)).toHaveText(REJECTED);
    await expect(title(page)).toHaveCount(0);
    expect(await sessionCookies(context), 'still no cookie').toEqual([]);
  });

  test('AC-27: neither the temporary nor the new PIN appears in a page URL, a cookie, any request URL or the browser console', async ({ page, context, browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    const user = await createThrowawayUser();
    await assignRole(user.id, 'center_admin', center.id);
    const temp = await giveTemporaryPin(user, center.id);
    const valid = freshPin(temp);

    const pageUrls: string[] = [];
    const requestUrls: string[] = [];
    const consoleLines: string[] = [];
    page.on('framenavigated', (f) => pageUrls.push(f.url()));
    page.on('request', (r) => requestUrls.push(r.url()));
    page.on('console', (m) => consoleLines.push(m.text()));

    await signInToSetPin(page, user.local, temp);
    pageUrls.push(page.url());
    expect(await saveValidPin(page, valid), 'admitted center admin lands on /console').toBe('console');
    await page.goto('/console');
    await expect(page).toHaveURL(/\/console(\/|$)/);
    pageUrls.push(page.url());

    const cookies = await context.cookies();
    const cookieText = cookies.map((c) => {
      const decoded = c.value.startsWith('base64-') ? Buffer.from(c.value.slice(7), 'base64url').toString('utf8') : '';
      return `${c.name}=${c.value} ${decodeURIComponent(c.value)} ${decoded}`;
    });
    for (const [label, pin] of [['temporary PIN', temp], ['new PIN', valid]] as const) {
      expect(pageUrls.filter((u) => u.includes(pin)), `${label} in a page URL`).toEqual([]);
      expect(requestUrls.filter((u) => u.includes(pin)), `${label} in a request URL`).toEqual([]);
      expect(cookieText.filter((t) => t.includes(pin)).length, `${label} in a cookie`).toBe(0);
      expect(consoleLines.filter((l) => l.includes(pin)), `${label} in the browser console`).toEqual([]);
    }
    expect(requestUrls.length, 'requests were observed').toBeGreaterThan(0);

    // The temporary PIN no longer works; the new one signs in (fresh browser, bypass cookie only).
    const other = await browser.newContext({ storageState: STORAGE });
    try {
      const p = await other.newPage();
      expect(await signInPaced(p, user.local, pinLoginBudget, temp)).toBe('alert');
      await expect(formAlert(p)).toHaveText(INCORRECT);
      expect(await signInPaced(p, user.local, pinLoginBudget, valid)).toBe('console');
      await expect(title(p)).toHaveCount(0);
    } finally {
      await other.close();
    }
  });

  test('UX-AC-26: after the staff member sets a new PIN, the center admin\'s Staff row changes from "! Must set PIN" to "● Active"', async ({ page, browser }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const user = await createThrowawayUser();
    await assignRole(user.id, 'staff', centerId);
    const temp = await giveTemporaryPin(user, centerId);

    // Center admin …0003 (auth.setup storageState) watches the Staff list of E2E Center.
    const caContext = await browser.newContext({ storageState: storageFor('ca') });
    try {
      const ca = await caContext.newPage();
      await ca.goto('/console/staff');
      await expect(ca.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
      const row = ca.getByRole('main').getByRole('row').filter({ hasText: user.name });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(/!\s*Must set PIN/);

      // The staff member changes their PIN on the web console (not admitted afterwards).
      await signInToSetPin(page, user.local, temp);
      expect(await saveValidPin(page, freshPin(temp))).toBe('alert');
      await expect(formAlert(page)).toHaveText(SAVED_NOT_ADMITTED);

      await ca.reload();
      await expect(ca.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(/●\s*Active/);
      await expect(row).not.toContainText('Must set PIN');
    } finally {
      await caContext.close();
    }
  });
});

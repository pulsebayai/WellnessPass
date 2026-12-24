// 14 pw-web S9 (single: PIN/auth/session): browser states of ux §3 (UX-AC-W12, AC-14, spec T6).
// - Storage blocked: localStorage methods throw (blocked site data) → the storage screen (`storage-blocked` h1,
//   body, "Reload" focused, `storage-reload-button`), no sign-in form, 0 page errors and 0 CSP violations (guard).
// - JavaScript off: the <noscript> line.
// - Unsupported: (a) the entry bundle never arrives → `unsupported-browser` 20 s after window `load` (fake clock),
//   not before; (b) `crypto.randomUUID` missing → `unsupported-browser`. Both under the CSP with 0 violations.
// The JS-off and unsupported cases are served by /wp-watchdog.js and index.html from S7/S8 (green on arrival).
// Signed out, read-only; no account, no network write.
import { test, expect } from './test-utils/guard';
import { phoneInput } from './test-utils/signin';

// ux §3 (NEW copy, verbatim).
const STORAGE_H1 = 'This browser is blocking site storage';
const STORAGE_BODY =
  'Wellness Pass needs site storage to keep you signed in. Allow site data for this site or leave private browsing, then reload.';
const RELOAD = 'Reload';
const NOSCRIPT = 'Turn on JavaScript to use Wellness Pass.';
const UNSUPPORTED_H1 = "This browser can't run Wellness Pass";
const UNSUPPORTED_BODY =
  'Open this page in Chrome on Android, Safari on iPhone or iPad (iOS 17 or later), or Chrome or Edge on a computer.';

test.describe('storage blocked (UX-AC-W12; spec §3.1, T6)', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      const blocked = () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      };
      for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear'] as const) {
        Object.defineProperty(Storage.prototype, name, { value: blocked, configurable: true, writable: true });
      }
    });
  });

  for (const route of ['/', '/checkin/e2e-center']) {
    test(`${route}: storage screen with "Reload" focused; no sign-in form; 0 page errors`, async ({ page }) => {
      await page.goto(route);
      const h1 = page.getByTestId('storage-blocked');
      await expect(h1).toBeVisible({ timeout: 15_000 });
      await expect(h1).toHaveText(STORAGE_H1);
      await expect(page.getByRole('heading', { name: STORAGE_H1 })).toBeVisible();
      await expect(page.getByText(STORAGE_BODY, { exact: true })).toBeVisible();
      const reload = page.getByTestId('storage-reload-button');
      await expect(reload).toHaveText(RELOAD);
      await expect(page.getByRole('button', { name: RELOAD })).toBeVisible();
      await expect(reload, 'primary "Reload" has focus').toBeFocused();
      await expect(phoneInput(page)).toHaveCount(0);
      await expect(page.getByTestId('pin-input')).toHaveCount(0);
      await expect(page.getByTestId('signin-button')).toHaveCount(0);
      await expect(page.getByTestId('unsupported-browser')).toHaveCount(0);
      expect(new URL(page.url()).pathname, 'no redirect').toBe(route);
    });
  }

  test('"Reload" reloads the page (window.location.reload) and the storage screen shows again', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('storage-blocked')).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => {
      (window as unknown as { __wpBeforeReload?: boolean }).__wpBeforeReload = true;
    });
    const loaded = page.waitForEvent('load');
    await page.getByTestId('storage-reload-button').click();
    await loaded;
    expect(await page.evaluate(() => (window as unknown as { __wpBeforeReload?: boolean }).__wpBeforeReload ?? false)).toBe(false);
    await expect(page.getByTestId('storage-blocked')).toBeVisible({ timeout: 15_000 });
    await expect(phoneInput(page)).toHaveCount(0);
  });
});

test.describe('JavaScript off (UX-AC-W12, AC-14)', () => {
  test.use({ javaScriptEnabled: false });

  test('the <noscript> line shows; no app UI', async ({ page }) => {
    const res = await page.goto('/');
    expect(res?.status()).toBe(200);
    // getByText skips <noscript> content, so the element itself is checked.
    const line = page.locator('body > noscript');
    await expect(line).toHaveCount(1);
    await expect(line).toBeVisible();
    expect((await line.textContent())?.trim()).toBe(NOSCRIPT);
    expect(await line.boundingBox(), 'rendered with a size').not.toBeNull();
    await expect(phoneInput(page)).toHaveCount(0);
  });
});

test.describe('unsupported browser (UX-AC-W12, AC-14; spec §4.2a)', () => {
  test('(a) the entry bundle never arrives → fallback 20 s after load, not before; root hidden', async ({ page }) => {
    await page.clock.install();
    let aborted = 0;
    await page.route(/\/_expo\/static\/js\/web\/entry-[^/]*\.js$/, (route) => {
      aborted += 1;
      return route.abort();
    });
    await page.goto('/', { waitUntil: 'load' });
    expect(aborted, 'the entry bundle was requested and aborted (non-vacuity)').toBeGreaterThanOrEqual(1);
    await page.clock.runFor(19_000);
    await expect(page.getByTestId('unsupported-browser')).toHaveCount(0);
    await page.clock.runFor(1_500);
    const fallback = page.getByTestId('unsupported-browser');
    await expect(fallback).toBeVisible();
    await expect(fallback.getByRole('heading', { name: UNSUPPORTED_H1 })).toBeVisible();
    await expect(fallback.getByText(UNSUPPORTED_BODY, { exact: true })).toBeVisible();
    await expect(page.locator('#root')).toBeHidden();
    await expect(phoneInput(page)).toHaveCount(0);
  });

  test('(b) crypto.randomUUID missing → fallback', async ({ page, context }) => {
    await context.addInitScript(() => {
      // A browser without crypto.randomUUID (below the support floor, ux §3).
      delete (Crypto.prototype as unknown as { randomUUID?: unknown }).randomUUID;
      delete (window.crypto as unknown as { randomUUID?: unknown }).randomUUID;
    });
    await page.goto('/');
    expect(await page.evaluate(() => typeof (window.crypto as unknown as { randomUUID?: unknown }).randomUUID)).toBe('undefined');
    const fallback = page.getByTestId('unsupported-browser');
    await expect(fallback).toBeVisible({ timeout: 10_000 });
    await expect(fallback.getByRole('heading', { name: UNSUPPORTED_H1 })).toBeVisible();
    await expect(fallback.getByText(UNSUPPORTED_BODY, { exact: true })).toBeVisible();
  });
});

// 14 pw-web S11 helpers: member read screens on the web app (wallet, visit status, not found, /scan).
// Copy is typed from ux.md (§0.4, §0.9, §3, §5) and the built screens, never imported from the app.
// Data (spec T9): the fixture member (…0001) only signs in and reads; anything that needs an active visit or a wallet
// change uses a pool member (+91 90000 6xxxx–9xxxx) at a throwaway centre e2e-tmp-<runId>-<n> (service key: local
// stack and hosted dev only), which global-teardown deactivates. pin-login is paced per IP (pinLoginBudget).
import type { Locator, Page, Request } from '@playwright/test';
import { expect } from './guard';
import { FIXTURE_PIN, MEMBER_HELLO, PHONES, phoneInput, submitSignIn } from './signin';

export { MEMBER_HELLO };

/** ux §0.9 page titles (NEW). Never a name, phone, token or balance. */
export const TITLES = {
  signIn: 'Sign in · Wellness Pass',
  home: 'Wellness Pass',
  checkIn: 'Check in · Wellness Pass',
  visit: 'Your visit · Wellness Pass',
  notFound: 'Not found · Wellness Pass',
} as const;

/** ux §5 (NEW): the web hint card that replaces the wallet's "Check in" button. */
export const HINT = "To check in, scan the QR code at your center's counter with your phone camera.";
/** ux §0.4 (NEW): visible text of the web Refresh button; its accessible name is the screen's refresh label. */
export const REFRESH_TEXT = 'Refresh';
export const WALLET_REFRESH_LABEL = 'Refresh credits';
export const VISIT_REFRESH_LABEL = 'Refresh order status';

/** ux §3 `/scan` on web (NEW copy, as built in S6). */
export const SCAN_TITLE = 'No camera in the browser';
export const SCAN_BODY = "Scan the QR code at your center's counter with your phone's camera app.";
/** Existing NotFoundScreen copy (D-51, #69). */
export const NOT_FOUND_TITLE = "This link doesn't open anything in Wellness Pass";

/** The wallet hero (accessible, labelled "<n> shakes left at <centre>"; MemberWallet). */
export const hero = (page: Page, label: string): Locator => page.locator(`[aria-label="${label}"]`);
export const hint = (page: Page) => page.getByTestId('web-checkin-hint');
export const refreshButton = (page: Page) => page.getByTestId('web-refresh-button');

/** Signs in on `/` (already open) with the fixture PIN and waits for the greeting. One paced pin-login call. */
export async function signIn(page: Page, local: string, hello: string): Promise<void> {
  await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
  const r = await submitSignIn(page, local, FIXTURE_PIN, 'click');
  expect(r.status(), 'pin-login 200').toBe(200);
  await expect(page.getByText(hello, { exact: true })).toBeVisible({ timeout: 20_000 });
}

/**
 * Signs in on `/` (already open) a member who has an active visit: the home route opens its status screen by itself
 * (04 UX §9), so the wallet greeting may never be visible; waits for `/visit?centerId=<centerId>` instead.
 */
export async function signInToVisit(page: Page, local: string, centerId: string): Promise<void> {
  await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
  const r = await submitSignIn(page, local, FIXTURE_PIN, 'click');
  expect(r.status(), 'pin-login 200').toBe(200);
  await expect(page).toHaveURL(/\/visit\?/, { timeout: 20_000 });
  expect(new URL(page.url()).searchParams.get('centerId'), 'the status screen of the visit\'s centre').toBe(centerId);
}

/** The fixture member on `/`: wallet at E2E Center (10 shakes, fixture wallet: read only). */
export async function signInFixtureMember(page: Page): Promise<void> {
  await page.goto('/');
  await signIn(page, PHONES.member, MEMBER_HELLO);
  await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 20_000 });
}

/**
 * Sets `document.visibilityState` / `document.hidden` and fires `visibilitychange` on the document (react-native-web
 * AppState reads both; the same shape as idle.spec.ts). Playwright cannot hide a real tab.
 */
export async function setVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

const path = (r: Request) => {
  try {
    return new URL(r.url()).pathname;
  } catch {
    return '';
  }
};
/** Any PostgREST call (reads go through `/rest/v1/`). */
export const isRest = (r: Request) => path(r).includes('/rest/v1/');
/**
 * A visit-status read of `useVisitStatus` (`lib/visits.ts`): `my_visits` filtered by `visit_id` (every read after the
 * first) or by `center_id` (the first). The home route's `fetchActiveVisits` (no such filter) is not one.
 */
export function isStatusRead(r: Request): boolean {
  if (r.method() !== 'GET' || !path(r).endsWith('/rest/v1/my_visits')) return false;
  const q = new URL(r.url()).searchParams;
  return q.has('visit_id') || q.has('center_id');
}

/** Records matching requests of a page from now on. */
export function record(page: Page, match: (r: Request) => boolean): { readonly list: { t: number; path: string }[] } {
  const box = { list: [] as { t: number; path: string }[] };
  page.on('request', (r) => {
    if (match(r)) box.list.push({ t: Date.now(), path: path(r) });
  });
  return box;
}

/** Visible `h1` elements (react-native-web renders `accessibilityRole="header"` as `h1`). */
export async function visibleH1Count(page: Page): Promise<number> {
  return page.locator('h1:visible').count();
}

/**
 * Every visible pressable/link/radio/input smaller than 48 × 48 CSS px (ux §0.2, AC-13), described by tag, name and
 * size (no values of inputs). Sub-pixel layout is allowed 0.5 px.
 */
export async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel = 'button, a[href], input, textarea, select, [role="button"], [role="link"], [role="radio"], [role="tab"], [role="checkbox"]';
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || st.visibility === 'hidden' || st.display === 'none') continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      if (r.width < 47.5 || r.height < 47.5) {
        const name = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40);
        out.push(`${el.tagName.toLowerCase()}[${el.getAttribute('role') ?? ''}] "${name}" ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
    }
    return out;
  });
}

/**
 * Reflow (UX-AC-W6): the page needs no horizontal scrolling and no visible element ends right of the viewport.
 * Returns the offenders (tag + first 40 characters of text), empty when the page reflows.
 */
export async function reflowProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (sw > vw + 1) out.push(`page scrollWidth ${sw} > viewport ${vw}`);
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      const own = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
      if (!own) continue;
      if (r.right > vw + 1 || r.left < -1) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" spans ${Math.round(r.left)}–${Math.round(r.right)}`);
      if (st.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" truncated`);
    }
    return out;
  });
}

/** Decorative glyphs used by the S11 screens (StatusBadge, OrderStatePill, ErrorLine, OfflineBanner, notices, row chevron). */
export const GLYPHS = ['●', '○', '◐', '✓', '✕', '‖', '!', 'i', '›'] as const;

/**
 * R12 (spec §3.12, ux W4): every visible leaf element whose whole text is one decorative glyph must sit under
 * `aria-hidden="true"` (itself or an ancestor). Returns the exposed ones (glyph + nearest text around it) and how many
 * hidden ones were seen (non-vacuity).
 */
export async function glyphProbe(page: Page): Promise<{ exposed: string[]; hidden: string[] }> {
  return page.evaluate((glyphs: string[]) => {
    const exposed: string[] = [];
    const hidden: string[] = [];
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      if (el.children.length > 0) continue;
      const t = (el.textContent ?? '').trim();
      if (!glyphs.includes(t)) continue;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
      const context = (el.parentElement?.textContent ?? '').trim().slice(0, 40);
      (el.closest('[aria-hidden="true"]') ? hidden : exposed).push(`${t} in "${context}"`);
    }
    return { exposed, hidden };
  }, [...GLYPHS]);
}

/** True when the element (by test id) sits under `aria-hidden="true"` and is visible. */
export async function hiddenFromAt(page: Page, testId: string): Promise<boolean> {
  const el = page.getByTestId(testId);
  await expect(el).toBeVisible();
  return el.evaluate((n) => !!n.closest('[aria-hidden="true"]'));
}

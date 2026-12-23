// 14 pw-web S9 helpers: sign-in on the web app (Expo web, react-native-web), session key, flash probe.
// The web app calls pin-login / pin-change straight from the browser (runner IP), so every submit is paced by the
// shared per-IP pacers of test-utils/admin-db (one process, workers: 1) and a 429 fails the test naming the bucket.
// Data (docs/test-data.md, spec T9): the fixture member only signs in and reads; wrong PINs, lockouts and PIN changes
// use throwaway +91 90000 5xxxx accounts with no membership (createThrowawayUser, deleted in afterAll / teardown).
import type { BrowserContext, Page, Response } from '@playwright/test';
import { pinChangeBudget, pinLoginBudget } from '../../test-utils/admin-db';

export { FIXTURE_PIN, PHONES } from '../../helpers';

/** ux §0.9 (NEW): Sign in and Set a new PIN share this title. */
export const SIGN_IN_TITLE = 'Sign in · Wellness Pass';
/** ux §1 (NEW): info line on the signed-out /checkin/<slug>. */
export const CHECKIN_INFO = 'Sign in to check in.';
export const INCORRECT = 'Phone or PIN is incorrect.';
export const LOCKED_RE = /^Too many attempts\. Try again in \d+ min or ask your center admin\.$/;
export const RATE_LIMITED = 'Too many attempts. Please wait a minute and try again.';
export const MEMBER_HELLO = 'Hello, E2E Member';

/** supabase-js default storage key `sb-<ref>-auth-token` (spec §3.1, AC-5); `safe()` leaves it unchanged. */
export const AUTH_KEY_RE = /^sb-[a-z0-9]+-auth-token$/;

export const phoneInput = (page: Page) => page.getByTestId('phone-input');
export const pinInput = (page: Page) => page.getByTestId('pin-input');
export const signInButton = (page: Page) => page.getByTestId('signin-button');
export const signInInfo = (page: Page) => page.getByTestId('signin-info');
export const signOutButton = (page: Page) => page.getByTestId('signout-button');

const isPost = (r: Response, fn: 'pin-login' | 'pin-change') =>
  r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith(`/functions/v1/${fn}`);
export const isPinLogin = (r: Response) => isPost(r, 'pin-login');
export const isPinChange = (r: Response) => isPost(r, 'pin-change');

/** Counts POSTs to a function from this page (requests, so an unanswered one counts too). */
export function countPosts(page: Page, fn: 'pin-login' | 'pin-change'): { readonly n: number } {
  const box = { n: 0 };
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith(`/functions/v1/${fn}`)) box.n += 1;
  });
  return box;
}

export type Submit = 'click' | 'enter-pin' | 'enter-phone';

/**
 * Fills phone + PIN on the Sign in screen and submits once (button, or Enter in the PIN / phone field: ux §0.3).
 * Resolves with pin-login's response; a 429 throws naming the bucket. Never logs the PIN.
 */
export async function submitSignIn(page: Page, local: string, pin: string, how: Submit = 'click'): Promise<Response> {
  await phoneInput(page).fill(local);
  await pinInput(page).fill(pin);
  await pinLoginBudget.take();
  const answer = page.waitForResponse(isPinLogin, { timeout: 15_000 });
  if (how === 'click') await signInButton(page).click();
  else if (how === 'enter-pin') await pinInput(page).press('Enter');
  else await phoneInput(page).press('Enter');
  const r = await answer.catch(() => {
    throw new Error(`no pin-login request after submitting by ${how} (expected exactly one)`);
  });
  if (r.status() === 429) throw pinLoginBudget.rateLimited(`web sign-in as …${local.slice(-4)}`);
  return r;
}

/** Fills both Set a new PIN fields and submits once (button, or Enter in Confirm). Resolves with pin-change's answer. */
export async function submitNewPin(page: Page, newPin: string, how: 'click' | 'enter-confirm' = 'click'): Promise<Response> {
  await page.getByTestId('new-pin-input').fill(newPin);
  await page.getByTestId('confirm-pin-input').fill(newPin);
  await pinChangeBudget.take();
  const answer = page.waitForResponse(isPinChange, { timeout: 15_000 });
  if (how === 'click') await page.getByTestId('save-pin-button').click();
  else await page.getByTestId('confirm-pin-input').press('Enter');
  const r = await answer.catch(() => {
    throw new Error(`no pin-change request after submitting by ${how} (expected exactly one)`);
  });
  if (r.status() === 429) throw pinChangeBudget.rateLimited('web set a new PIN');
  return r;
}

/** localStorage keys of the page's origin that look like the supabase-js session key (names only, never values). */
export async function authKeys(page: Page): Promise<string[]> {
  const keys = await page.evaluate(() => Object.keys(window.localStorage));
  return keys.filter((k) => AUTH_KEY_RE.test(k));
}

/** True when the stored session parses and carries both tokens (values never leave the page). */
export async function storedSessionLooksValid(page: Page): Promise<boolean> {
  return page.evaluate((src) => {
    const re = new RegExp(src);
    const key = Object.keys(window.localStorage).find((k) => re.test(k));
    if (!key) return false;
    try {
      const v = JSON.parse(window.localStorage.getItem(key) ?? 'null') as { access_token?: unknown; refresh_token?: unknown } | null;
      return !!v && typeof v.access_token === 'string' && typeof v.refresh_token === 'string';
    } catch {
      return false;
    }
  }, AUTH_KEY_RE.source);
}

/** Cookie names the web-app origin holds that look like a Supabase session (spec §6.2: the web app sets none). */
export async function sessionCookieNames(context: BrowserContext): Promise<string[]> {
  return (await context.cookies()).map((c) => c.name).filter((n) => /^sb-/.test(n) || /auth-token/.test(n));
}

/**
 * Flash probe (UX-AC-W9): from document start, every page of the context records each watched text the moment it is
 * in the DOM (mutations, DOMContentLoaded, load, and a back/forward-cache `pageshow`), with a timestamp. Read with
 * `seenSince`, so a screen that was correct before a sign-out does not count.
 */
export async function installFlashProbe(context: BrowserContext, texts: readonly string[]): Promise<void> {
  await context.addInitScript((watch: string[]) => {
    const w = window as unknown as { __wpSeen?: { t: number; text: string }[] };
    w.__wpSeen = [];
    const check = () => {
      const body = document.body ? document.body.textContent ?? '' : '';
      for (const text of watch) if (body.includes(text)) w.__wpSeen!.push({ t: Date.now(), text });
    };
    const start = () => {
      check();
      new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    };
    if (document.documentElement) start();
    else document.addEventListener('readystatechange', start, { once: true });
    document.addEventListener('DOMContentLoaded', check);
    window.addEventListener('load', check);
    window.addEventListener('pageshow', check);
  }, [...texts]);
}

export async function seenSince(page: Page, since: number): Promise<string[]> {
  const seen = await page.evaluate(() => (window as unknown as { __wpSeen?: { t: number; text: string }[] }).__wpSeen ?? []);
  return [...new Set(seen.filter((s) => s.t >= since).map((s) => s.text))];
}

/** Computed outline of the focused element (ux §0.3: 2 px solid #245c48, offset 2 px on :focus-visible). */
export async function focusRing(page: Page): Promise<{ style: string; width: string; color: string; offset: string }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { style: 'none', width: '0px', color: '', offset: '' };
    const s = getComputedStyle(el);
    return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset };
  });
}
export const RING = { style: 'solid', width: '2px', color: 'rgb(36, 92, 72)', offset: '2px' };

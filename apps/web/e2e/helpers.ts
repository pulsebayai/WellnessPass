import type { Page } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
export const FIXTURE_PIN = process.env.FIXTURE_PIN ?? '482915';
export const PHONES = {
  member: '9000000001',
  staff: '9000000002',
  admin: '9000000003',
  platformAdmin: '9000000004',
  staffB: '9000000005',
} as const;

export async function signIn(page: Page, phone: string, pin = FIXTURE_PIN) {
  await page.goto('/login');
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('PIN').fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

// Next.js renders an empty route announcer with role="alert"; the form error is the non-empty one.
export const formAlert = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/ });

/**
 * storageState written by auth.setup.ts for the fixture center admin ('ca', …0003) or platform admin ('pa', …0004),
 * merged with the Vercel bypass cookie. Outside test-results/ so session cookies are never uploaded (review S1).
 */
export function storageFor(who: 'ca' | 'pa'): string {
  return path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), `wp-${who}.json`);
}

export const RATE_LIMITED_TEXT = 'Too many attempts. Please wait a minute and try again.';

/** The pacer surface signInPaced needs (IpBudget in test-utils/ip-budget.ts). */
export type PinBudget = { take(): Promise<void>; rateLimited(context?: string): Error };

/**
 * One paced pin-login call through the console form (plan T-2). Resolves once the browser is on a /console URL or a
 * form alert is visible (or after 30 s); the caller asserts which. A rate-limit alert throws naming the bucket.
 */
export async function signInPaced(page: Page, phone: string, budget: PinBudget, pin = FIXTURE_PIN): Promise<'console' | 'alert' | 'timeout'> {
  await budget.take();
  await signIn(page, phone, pin);
  const timeout = 30_000;
  const outcome = await Promise.race([
    page
      .waitForURL((u) => u.pathname === '/console' || u.pathname.startsWith('/console/'), { timeout, waitUntil: 'commit' })
      .then(() => 'console' as const, () => 'timeout' as const),
    formAlert(page).waitFor({ state: 'visible', timeout }).then(() => 'alert' as const, () => 'timeout' as const),
  ]);
  if (outcome === 'alert' && (await formAlert(page).textContent())?.trim() === RATE_LIMITED_TEXT) {
    throw budget.rateLimited(`sign-in as …${phone.slice(-4)}`);
  }
  return outcome;
}

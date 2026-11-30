import type { Page } from '@playwright/test';
export const FIXTURE_PIN = process.env.FIXTURE_PIN ?? '482915';
export const PHONES = { member: '9000000001', staff: '9000000002', admin: '9000000003' } as const;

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

// 02 step 11 (AC-25, P-3 signatures, owner R5): active-center cookie `wp_active_center`.
// A UI preference only: a tampered or stale value falls back to the first eligible center and grants nothing.
// `centers` are passed already sorted by name, as consoleAccess() returns them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleCenter } from '@wp/domain';

const cookieStore = {
  get: vi.fn(() => undefined),
  getAll: vi.fn(() => []),
  has: vi.fn(() => false),
  set: vi.fn(),
  delete: vi.fn(),
};

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => cookieStore),
  headers: vi.fn(async () => new Headers()),
}));

import { ACTIVE_CENTER_COOKIE, activeCenterCookieOptions, resolveActiveCenter, writeActiveCenter } from './active-center';

const CENTER: ConsoleCenter = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const CENTER_B: ConsoleCenter = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };
const ELIGIBLE = [CENTER, CENTER_B];
const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe('resolveActiveCenter (AC-25)', () => {
  it('valid cookie id → that center, stale=false', () => {
    expect(resolveActiveCenter(ELIGIBLE, CENTER_B.id)).toEqual({ center: CENTER_B, stale: false });
    expect(resolveActiveCenter(ELIGIBLE, CENTER.id)).toEqual({ center: CENTER, stale: false });
  });

  it('tampered or stale id → first eligible, stale=true', () => {
    // Stale: a real center id the user is no longer eligible for (deactivated or role removed).
    expect(resolveActiveCenter(ELIGIBLE, '10000000-0000-4000-8000-00000000000c')).toEqual({ center: CENTER, stale: true });
    // Tampered: not an id at all, or a slug/name instead of the id.
    expect(resolveActiveCenter(ELIGIBLE, "x' or 1=1 --")).toEqual({ center: CENTER, stale: true });
    expect(resolveActiveCenter(ELIGIBLE, 'e2e-center-b')).toEqual({ center: CENTER, stale: true });
    expect(resolveActiveCenter([CENTER_B], CENTER.id)).toEqual({ center: CENTER_B, stale: true });
  });

  it('no cookie → first eligible, stale=false', () => {
    expect(resolveActiveCenter(ELIGIBLE, undefined)).toEqual({ center: CENTER, stale: false });
    expect(resolveActiveCenter([CENTER_B], undefined)).toEqual({ center: CENTER_B, stale: false });
  });

  it('PA with no centers → null', () => {
    expect(resolveActiveCenter([], undefined)).toEqual({ center: null, stale: false });
    expect(resolveActiveCenter([], CENTER.id).center).toBeNull();
  });
});

describe('cookie (AC-25, spec Existing code: httpOnly, SameSite=Lax, Secure in production, path /console, 30 days)', () => {
  it('cookie options: httpOnly, SameSite=Lax, Secure only in production, path /console, maxAge 30 days', async () => {
    expect(ACTIVE_CENTER_COOKIE).toBe('wp_active_center');

    vi.stubEnv('NODE_ENV', 'production');
    expect(activeCenterCookieOptions()).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/console',
      maxAge: THIRTY_DAYS_S,
    });

    vi.stubEnv('NODE_ENV', 'test');
    expect(activeCenterCookieOptions()).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/console',
      maxAge: THIRTY_DAYS_S,
    });

    // writeActiveCenter sets exactly this cookie with exactly these options.
    vi.stubEnv('NODE_ENV', 'production');
    await writeActiveCenter(CENTER_B.id);
    expect(cookieStore.set).toHaveBeenCalledTimes(1);
    const args = cookieStore.set.mock.calls[0] as unknown[];
    const written =
      typeof args[0] === 'string'
        ? { name: args[0], value: args[1], ...(args[2] as object) }
        : (args[0] as Record<string, unknown>);
    expect(written).toMatchObject({
      name: 'wp_active_center',
      value: CENTER_B.id,
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/console',
      maxAge: THIRTY_DAYS_S,
    });
  });
});

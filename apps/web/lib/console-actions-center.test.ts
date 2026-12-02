// 02 step 32b (A-43, T5) — addPerson (staff) and resetPin take an explicit `centerId` (the center the dialog was
// opened for), validated as a UUID and passed to console-admin unchanged. No fallback to the server-side active center
// (it silently falls back to centers[0] when the cookie's center is gone, so a dialog opened for X wrote at another
// center). SQL (admin_check_assign / admin_reset_pin) stays the only authZ: these tests only check what is forwarded.
// consoleAdmin and requireConsoleAccess are mocked; no network. Fixture-style ids and +91 90000 5xxxx phones only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./access')>()),
  requireConsoleAccess: vi.fn(),
}));

import * as access from '@/lib/access';
import { consoleAdmin } from '@/lib/supabase-server';
import { addPerson, resetPin } from '../app/console/actions';

const ACTIVE = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const OTHER = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };
const TARGET = '00000000-0000-4000-8000-0000000000aa';
const KEY = '20000000-0000-4000-8000-000000000001';
const PHONE = '+919000050001';
const PIN = '482915';

function admitAs(role: 'center_admin' | 'platform_admin') {
  vi.mocked(access.requireConsoleAccess).mockResolvedValue({
    userId: role === 'center_admin' ? '00000000-0000-4000-8000-000000000003' : '00000000-0000-4000-8000-000000000004',
    displayName: role === 'center_admin' ? 'E2E Admin' : 'E2E Platform Admin',
    role,
    centers: [ACTIVE, OTHER],
    activeCenter: ACTIVE,
    staleCenter: false,
  });
}

const staffInput = (centerId: unknown) =>
  ({ idempotencyKey: KEY, role: 'staff', centerId, displayName: 'E2E Tmp staff', phone: PHONE, tempPin: PIN }) as never;
const resetInput = (centerId: unknown) =>
  ({ idempotencyKey: KEY, userId: TARGET, centerId, tempPin: PIN, reason: 'E2E forgot PIN' }) as never;

/** The centerId console-admin received on its only call. */
function forwardedCenter(action: string): unknown {
  const calls = vi.mocked(consoleAdmin).mock.calls;
  expect(calls.map((c) => c[0]), 'exactly one console-admin call').toEqual([action]);
  return (calls[0]![1] as Record<string, unknown>).centerId;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, existingAccount: false, userId: TARGET });
});

describe('addPerson (staff): explicit centerId (A-43)', () => {
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`${role}: centerId of the dialog (not the active center) is forwarded unchanged`, async () => {
      admitAs(role);
      const r = await addPerson(staffInput(OTHER.id));
      expect(r.ok).toBe(true);
      expect(forwardedCenter('account.create_or_attach')).toBe(OTHER.id);
    });
  }

  it('centerId equal to the active center is forwarded [guard]', async () => {
    admitAs('center_admin');
    await addPerson(staffInput(ACTIVE.id));
    expect(forwardedCenter('account.create_or_attach')).toBe(ACTIVE.id);
  });

  for (const [label, value] of [
    ['missing', undefined],
    ['empty', ''],
    ['not a uuid', 'e2e-center'],
    ['a number', 42],
  ] as const) {
    it(`centerId ${label} → invalid_request, console-admin not called (no active-center fallback)`, async () => {
      admitAs('center_admin');
      await expect(addPerson(staffInput(value))).resolves.toEqual({ ok: false, code: 'invalid_request' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('center_admin role by a center admin → forbidden, not called [guard]', async () => {
    admitAs('center_admin');
    const input = { ...(staffInput(OTHER.id) as object), role: 'center_admin' } as never;
    await expect(addPerson(input)).resolves.toEqual({ ok: false, code: 'forbidden' });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });

  it('center_admin role by a platform admin: centerId forwarded [guard]', async () => {
    admitAs('platform_admin');
    const input = { ...(staffInput(OTHER.id) as object), role: 'center_admin' } as never;
    await addPerson(input);
    expect(forwardedCenter('account.create_or_attach')).toBe(OTHER.id);
  });
});

describe('resetPin: explicit centerId (A-43)', () => {
  it('center_admin: centerId of the dialog (not the active center) is forwarded unchanged', async () => {
    admitAs('center_admin');
    const r = await resetPin(resetInput(OTHER.id));
    expect(r.ok).toBe(true);
    expect(forwardedCenter('account.reset_pin')).toBe(OTHER.id);
  });

  it('platform_admin: centerId forwarded unchanged [guard]', async () => {
    admitAs('platform_admin');
    await resetPin(resetInput(OTHER.id));
    expect(forwardedCenter('account.reset_pin')).toBe(OTHER.id);
  });

  for (const role of ['center_admin', 'platform_admin'] as const) {
    for (const [label, value] of [
      ['missing', undefined],
      ['empty', ''],
      ['not a uuid', 'e2e-center'],
    ] as const) {
      it(`${role}: centerId ${label} → invalid_request, console-admin not called (no active-center fallback)`, async () => {
        admitAs(role);
        await expect(resetPin(resetInput(value))).resolves.toEqual({ ok: false, code: 'invalid_request' });
        expect(consoleAdmin).not.toHaveBeenCalled();
      });
    }
  }
});

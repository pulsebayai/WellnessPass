// 02 step 34 follow-up (reviewer step 34 nit #3, owner 3 Dec; spec UX §2 and §10 row `unauthorized` /
// `pin_change_required` → "/console/access-changed"). Every console server action that calls console-admin redirects
// to /console/access-changed when console-admin answers `unauthorized` or `pin_change_required` after admission
// passed (session revoked or PIN reset between the page load and the write). Any other failure code is returned to
// the dialog, never a redirect. consoleAdmin and requireConsoleAccess are mocked; no network. Fixture-style ids only.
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

import { redirect } from 'next/navigation';
import * as access from '@/lib/access';
import { consoleAdmin } from '@/lib/supabase-server';
import { addPerson, createCenter, deactivateCenter, reactivateCenter, removeRole, resetPin } from '../app/console/actions';

const CENTER = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const TARGET = '00000000-0000-4000-8000-0000000000aa';
const ASSIGNMENT = '30000000-0000-4000-8000-0000000000aa';
const KEY = '20000000-0000-4000-8000-000000000001';
const ACCESS_CHANGED = '/console/access-changed';

beforeEach(() => {
  vi.clearAllMocks();
  // Platform admin: may call every action (center.* are platform-admin only; center_admin role needs PA).
  vi.mocked(access.requireConsoleAccess).mockResolvedValue({
    userId: '00000000-0000-4000-8000-000000000004',
    displayName: 'E2E Platform Admin',
    role: 'platform_admin',
    centers: [CENTER],
    activeCenter: CENTER,
    staleCenter: false,
  });
});

/** Each action with a valid input, so it reaches console-admin exactly once. */
const ACTIONS: [string, string, () => Promise<unknown>][] = [
  ['createCenter', 'center.create', () =>
    createCenter({ idempotencyKey: KEY, name: 'E2E Tmp Center', slug: 'e2e-tmp-center', location: '', timezone: 'Asia/Kolkata' })],
  ['deactivateCenter', 'center.deactivate', () => deactivateCenter({ idempotencyKey: KEY, centerId: CENTER.id, reason: 'E2E pilot ended' })],
  ['reactivateCenter', 'center.reactivate', () => reactivateCenter({ idempotencyKey: KEY, centerId: CENTER.id, reason: 'E2E pilot resumed' })],
  ['addPerson', 'account.create_or_attach', () =>
    addPerson({ idempotencyKey: KEY, role: 'staff', centerId: CENTER.id, displayName: 'E2E Tmp staff', phone: '+919000050002', tempPin: '482915' })],
  ['removeRole', 'role.remove', () => removeRole({ idempotencyKey: KEY, assignmentId: ASSIGNMENT, reason: 'E2E left the center' })],
  ['resetPin', 'account.reset_pin', () =>
    resetPin({ idempotencyKey: KEY, userId: TARGET, centerId: CENTER.id, tempPin: '482915', reason: 'E2E forgot PIN' })],
];

describe('console actions: console-admin unauthorized / pin_change_required → /console/access-changed (spec §10)', () => {
  for (const [name, action, run] of ACTIONS) {
    for (const code of ['unauthorized', 'pin_change_required'] as const) {
      it(`${name}: console-admin ${code} → redirect to ${ACCESS_CHANGED} (rejects with NEXT_REDIRECT, no result returned)`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code });
        await expect(run()).rejects.toMatchObject({ digest: expect.stringContaining(`;${ACCESS_CHANGED};`) });
        expect(vi.mocked(consoleAdmin).mock.calls.map((c) => c[0])).toEqual([action]);
        expect(redirect).toHaveBeenCalledTimes(1);
        expect(redirect).toHaveBeenCalledWith(ACCESS_CHANGED);
      });
    }

    it(`${name}: console-admin forbidden → returned to the dialog, no redirect [guard]`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'forbidden' });
      await expect(run()).resolves.toEqual({ ok: false, code: 'forbidden' });
      expect(redirect).not.toHaveBeenCalled();
    });

    it(`${name}: console-admin error (transient, A-30) → returned, no redirect [guard]`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'error' });
      await expect(run()).resolves.toEqual({ ok: false, code: 'error' });
      expect(redirect).not.toHaveBeenCalled();
    });
  }
});

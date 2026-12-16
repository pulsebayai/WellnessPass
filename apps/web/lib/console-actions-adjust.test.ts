// 07-A step A10 (plan A10 "tests first"; AC-9 console write path; spec API `ledger.adjust`, "Adjust dialog: code →
// copy"; D-30 explicit center, D-41, D-22). The `adjustCredits` server action: admission first; `isUuid` on the key,
// `centerId`, `membershipId` and `visitId` (null or a UUID) else `invalid_request`; `isValidAdjustment(quantity,
// visitId !== null)` else `invalid_quantity`; reason trimmed, 3–200 else `reason_required`; exactly one console-admin
// call `ledger.adjust` with the exact body `{idempotencyKey, centerId, membershipId, quantity, reason, visitId}` (always
// `visitId`, null when unlinked, so a retry hashes identically); `centerId` comes from the argument only, never the
// `wp_active_center` cookie or the admission's active center (the cookie is set to another center in these tests);
// `unauthorized` / `pin_change_required` → /console/access-changed; refusals returned as is; nothing logged.
// consoleAdmin, requireConsoleAccess and next/headers are mocked; no network.
// Red before A10's code: `adjustCredits` is not exported yet, so every test fails on the guard
// "07 adjustCredits not built" (the action is reached through the module namespace with a local type, 03 A10 / 06 W1
// pattern: a missing named export must not break `typecheck` or `next build`).
// Test data: fixture-style UUIDs, names "E2E …", reasons with the "E2E adjust" marker; no phone, no real data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ACTIVE = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const OTHER = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };

const cookieGet = vi.fn((name: string) => (name === 'wp_active_center' ? { name, value: ACTIVE.id } : undefined));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: cookieGet,
    getAll: vi.fn(() => [{ name: 'wp_active_center', value: ACTIVE.id }]),
    has: vi.fn((name: string) => name === 'wp_active_center'),
    set: vi.fn(),
    delete: vi.fn(),
  })),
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
import { ConsoleUnavailableError } from '@/lib/access';
import { consoleAdmin } from '@/lib/supabase-server';
import * as actionsModule from '../app/console/actions';

type Result = { ok: boolean } & Record<string, unknown>;
type Action = (input: never) => Promise<Result>;
const actions = actionsModule as unknown as { adjustCredits?: Action };

/** Plan A10 guard: the first assertion of every test. */
function guard(): Action {
  expect(typeof actions.adjustCredits, '07 adjustCredits not built').toBe('function');
  return actions.adjustCredits!;
}
const adjust = (i: never) => guard()(i);

const MEMBERSHIP = '40000000-0000-4000-8000-0000000000aa';
const VISIT = '60000000-0000-4000-8000-0000000000aa';
const ENTRY = '50000000-0000-4000-8000-0000000000aa';
const KEY = '20000000-0000-4000-8000-000000000001';
const REASON = 'E2E adjust paper card showed 3 fewer';
const ACCESS_CHANGED = '/console/access-changed';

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

type In = Record<string, unknown>;
/** The dialog's input for a center OTHER than the cookie's / admission's active center (D-30). */
const input = (o: In = {}) =>
  ({ idempotencyKey: KEY, centerId: OTHER.id, membershipId: MEMBERSHIP, quantity: -3, reason: REASON, visitId: null, ...o }) as never;

/** The body console-admin received on its only call. */
function forwarded(): Record<string, unknown> {
  const calls = vi.mocked(consoleAdmin).mock.calls;
  expect(calls.map((c) => c[0] as string), 'exactly one console-admin call, action ledger.adjust').toEqual(['ledger.adjust']);
  return calls[0]![1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  admitAs('center_admin');
  vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, entryId: ENTRY, balance: 7, visitId: null } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('adjustCredits: exact body and explicit centerId (AC-9, D-30)', () => {
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`adjustCredits forwards the exact ledger.adjust body with the argument's centerId, never the cookie (${role})`, async () => {
      admitAs(role);
      const r = await adjust(input());
      expect(r).toMatchObject({ ok: true, entryId: ENTRY, balance: 7 });
      expect(forwarded()).toEqual({
        idempotencyKey: KEY,
        centerId: OTHER.id,
        membershipId: MEMBERSHIP,
        quantity: -3,
        reason: REASON,
        visitId: null,
      });
    });
  }

  it('adjustCredits: centerId is the argument even though wp_active_center and the active center name another center', async () => {
    const run = guard();
    await run(input({ centerId: OTHER.id }));
    const body = forwarded();
    expect(body.centerId).toBe(OTHER.id);
    expect(body.centerId, 'never the cookie / active center').not.toBe(ACTIVE.id);
    expect(cookieGet.mock.calls.filter((c) => c[0] === 'wp_active_center'), 'the action never reads wp_active_center').toEqual([]);
  });

  it('adjustCredits: unlinked → visitId sent as null (key present, so a retry hashes identically)', async () => {
    await adjust(input({ quantity: 2 }));
    const body = forwarded();
    expect(Object.prototype.hasOwnProperty.call(body, 'visitId'), 'visitId key always sent').toBe(true);
    expect(body.visitId).toBeNull();
    expect(Object.keys(body).sort()).toEqual(['centerId', 'idempotencyKey', 'membershipId', 'quantity', 'reason', 'visitId']);
  });

  it('adjustCredits: linked +1 → visitId forwarded and returned with the result', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, entryId: ENTRY, balance: 4, visitId: VISIT } as never);
    const r = await adjust(input({ quantity: 1, visitId: VISIT }));
    expect(r).toMatchObject({ ok: true, entryId: ENTRY, balance: 4, visitId: VISIT });
    expect(forwarded()).toEqual({ idempotencyKey: KEY, centerId: OTHER.id, membershipId: MEMBERSHIP, quantity: 1, reason: REASON, visitId: VISIT });
  });

  it('adjustCredits: reason is trimmed before it is sent', async () => {
    await adjust(input({ reason: `  ${REASON} \n` }));
    expect(forwarded().reason).toBe(REASON);
  });

  for (const q of [1, -1, 100, -100]) {
    it(`adjustCredits: quantity ${q} (limit) is sent unchanged`, async () => {
      await adjust(input({ quantity: q }));
      expect(forwarded().quantity).toBe(q);
    });
  }
});

describe('adjustCredits: client checks send nothing', () => {
  it('admission first: requireConsoleAccess runs before console-admin', async () => {
    await adjust(input());
    expect(access.requireConsoleAccess).toHaveBeenCalledTimes(1);
    forwarded();
    expect(vi.mocked(access.requireConsoleAccess).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!);
  });

  it('admission error (A-30) → error before any input check, console-admin not called', async () => {
    vi.mocked(access.requireConsoleAccess).mockRejectedValue(new ConsoleUnavailableError());
    await expect(adjust(input({ quantity: 0 }))).resolves.toEqual({ ok: false, code: 'error' });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });

  for (const [field, label, value] of [
    ['centerId', 'missing', undefined],
    ['centerId', 'empty', ''],
    ['centerId', 'a slug', 'e2e-center'],
    ['centerId', 'a number', 42],
    ['membershipId', 'not a uuid', 'e2e-not-a-uuid'],
    ['membershipId', 'missing', undefined],
    ['idempotencyKey', 'not a uuid', 'k'],
    ['visitId', 'not a uuid', 'e2e-visit'],
    ['visitId', 'a number', 12],
  ] as const) {
    it(`non-UUID ${field} (${label}) → invalid_request, console-admin not called (no active-center fallback)`, async () => {
      const o: In = { [field]: value };
      if (field === 'visitId') o.quantity = 1;
      await expect(adjust(input(o))).resolves.toEqual({ ok: false, code: 'invalid_request' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  for (const [label, quantity, visitId] of [
    ['0', 0, null],
    ['101', 101, null],
    ['−101', -101, null],
    ['2.5', 2.5, null],
    ['"3"', '3', null],
    ['NaN', Number.NaN, null],
    ['missing', undefined, null],
    ['linked 2 (a visit link is exactly +1)', 2, VISIT],
    ['linked −1', -1, VISIT],
  ] as const) {
    it(`quantity ${label} → invalid_quantity, console-admin not called`, async () => {
      await expect(adjust(input({ quantity, visitId }))).resolves.toEqual({ ok: false, code: 'invalid_quantity' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  for (const [label, reason] of [
    ['empty', ''],
    ['2 characters after trim', '  ab  '],
    ['201 characters', 'E'.repeat(201)],
    ['missing', undefined],
    ['not a string', 42],
  ] as const) {
    it(`reason ${label} → reason_required, console-admin not called`, async () => {
      await expect(adjust(input({ reason }))).resolves.toEqual({ ok: false, code: 'reason_required' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }
});

describe('adjustCredits: server answers', () => {
  for (const code of ['unauthorized', 'pin_change_required'] as const) {
    it(`${code} → redirect /console/access-changed`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
      const run = guard();
      await expect(run(input())).rejects.toMatchObject({ digest: expect.stringContaining(`;${ACCESS_CHANGED};`) });
      expect(redirect).toHaveBeenCalledTimes(1);
      expect(redirect).toHaveBeenCalledWith(ACCESS_CHANGED);
    });
  }

  it('would_go_negative + balance passed through (the dialog names the refreshed balance)', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'would_go_negative', balance: 2 } as never);
    await expect(adjust(input())).resolves.toMatchObject({ ok: false, code: 'would_go_negative', balance: 2 });
    expect(redirect).not.toHaveBeenCalled();
  });

  for (const code of ['forbidden', 'center_inactive', 'not_found', 'already_refunded', 'not_refundable', 'invalid_visit', 'rate_limited', 'idempotency_conflict'] as const) {
    it(`${code} → returned to the dialog as is, no redirect`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
      const r = await adjust(input(code === 'already_refunded' || code === 'not_refundable' || code === 'invalid_visit' ? { quantity: 1, visitId: VISIT } : {}));
      expect(r).toMatchObject({ ok: false, code });
      expect(r.ok).toBe(false);
      expect(redirect).not.toHaveBeenCalled();
    });
  }

  it('nothing logged: no console output on success, client refusal, server refusal or redirect', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const run = guard();
    await run(input());
    await run(input({ quantity: 0 }));
    await run(input({ reason: '' }));
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'would_go_negative', balance: 1 } as never);
    await run(input());
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'unauthorized' } as never);
    await run(input()).catch(() => undefined);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

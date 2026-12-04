// 03 step A10 (plan A10 "Tests first"; spec API → Web server actions, Error codes; D-30, D-41; UX §4–§8, §11; N4).
// The 7 member/ledger server actions: admission first, explicit centerId on addMember (never the active-center cookie),
// client checks that send nothing, the access-changed redirect, failure extras passed through, nothing logged, and
// renameMember treating `no_change` as success. A2 verifier carry-over: recordGrant sends the `normalizeOrderId`
// output, not the raw input. consoleAdmin and requireConsoleAccess are mocked; no network.
// Test data: fixture-style UUIDs, member pool phones (+91 90000 6xxxx), fixture names "E2E …".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { normalizeOrderId } from '@wp/domain';
import * as access from '@/lib/access';
import { ConsoleUnavailableError } from '@/lib/access';
import { consoleAdmin } from '@/lib/supabase-server';
import * as actionsModule from '../app/console/actions';

// The 7 actions are reached through the module namespace with a local type (spec API → Web server actions), so this
// file type-checks before they exist: `next build` type-checks test files too, and a missing named export would stop
// the build and with it the red Playwright run of the same batch (W1, D-44). At runtime a missing action is
// `undefined` → "<action> is not a function". Inputs are passed as `never` (malformed inputs on purpose).
type Result = { ok: boolean } & Record<string, unknown>;
type Action = (input: never) => Promise<Result>;
type MemberActions = {
  addMember: Action;
  renameMember: Action;
  pauseMember: Action;
  resumeMember: Action;
  recordGrant: Action;
  recordOpeningBalance: Action;
  voidEntry: Action;
};
const actions = actionsModule as unknown as MemberActions;
const addMember: Action = (i) => actions.addMember(i);
const renameMember: Action = (i) => actions.renameMember(i);
const pauseMember: Action = (i) => actions.pauseMember(i);
const resumeMember: Action = (i) => actions.resumeMember(i);
const recordGrant: Action = (i) => actions.recordGrant(i);
const recordOpeningBalance: Action = (i) => actions.recordOpeningBalance(i);
const voidEntry: Action = (i) => actions.voidEntry(i);

/** A console-admin failure with 03 extras (membershipId / orderId / balance), typed loosely for the same reason. */
const failure = (body: { code: string } & Record<string, unknown>) => ({ ok: false, ...body }) as never;

const ACTIVE = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const OTHER = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };
const MEMBERSHIP = '40000000-0000-4000-8000-0000000000aa';
const ENTRY = '50000000-0000-4000-8000-0000000000aa';
const KEY = '20000000-0000-4000-8000-000000000001';
const PHONE_IN = '90000 60001';
const PHONE = '+919000060001';
const PIN = '482915';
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
const addIn = (o: In = {}) =>
  ({ idempotencyKey: KEY, centerId: OTHER.id, displayName: 'E2E Tmp Member', phone: PHONE_IN, tempPin: PIN, consent: true, ...o }) as never;
const renameIn = (o: In = {}) => ({ idempotencyKey: KEY, membershipId: MEMBERSHIP, displayName: 'E2E Tmp Member Renamed', ...o }) as never;
const statusIn = (o: In = {}) => ({ idempotencyKey: KEY, membershipId: MEMBERSHIP, reason: 'E2E on holiday', ...o }) as never;
const grantIn = (o: In = {}) => ({ idempotencyKey: KEY, membershipId: MEMBERSHIP, credits: 30, orderId: 'E2E-ORDER-0001', ...o }) as never;
const obIn = (o: In = {}) => ({ idempotencyKey: KEY, membershipId: MEMBERSHIP, credits: 12, reason: 'E2E paper register page 12', ...o }) as never;
const voidIn = (o: In = {}) => ({ idempotencyKey: KEY, entryId: ENTRY, reason: 'E2E wrong amount', ...o }) as never;

/** [server action name, console-admin action, run with a valid input]. */
const ACTIONS: [string, string, () => Promise<unknown>][] = [
  ['addMember', 'member.create_or_attach', () => addMember(addIn())],
  ['renameMember', 'member.update_name', () => renameMember(renameIn())],
  ['pauseMember', 'member.pause', () => pauseMember(statusIn())],
  ['resumeMember', 'member.resume', () => resumeMember(statusIn())],
  ['recordGrant', 'ledger.grant', () => recordGrant(grantIn())],
  ['recordOpeningBalance', 'ledger.opening_balance', () => recordOpeningBalance(obIn())],
  ['voidEntry', 'ledger.void', () => voidEntry(voidIn())],
];

/** The body console-admin received on its only call. */
function forwarded(action: string): Record<string, unknown> {
  const calls = vi.mocked(consoleAdmin).mock.calls;
  expect(calls.map((c) => c[0]), 'exactly one console-admin call').toEqual([action]);
  return calls[0]![1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  admitAs('center_admin');
  vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, membershipId: MEMBERSHIP, existingAccount: false, entryId: ENTRY, balance: 30 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('admission first (requireConsoleAccess)', () => {
  for (const [name, action, run] of ACTIONS) {
    it(`${name} calls requireConsoleAccess first`, async () => {
      await run();
      expect(access.requireConsoleAccess).toHaveBeenCalledTimes(1);
      expect(forwarded(action)).toBeDefined();
      const admitted = vi.mocked(access.requireConsoleAccess).mock.invocationCallOrder[0]!;
      const called = vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!;
      expect(admitted).toBeLessThan(called);
    });
  }

  const INVALID: [string, () => Promise<unknown>][] = [
    ['addMember', () => addMember(addIn({ consent: false }))],
    ['renameMember', () => renameMember(renameIn({ membershipId: 'nope' }))],
    ['pauseMember', () => pauseMember(statusIn({ reason: '' }))],
    ['resumeMember', () => resumeMember(statusIn({ reason: '' }))],
    ['recordGrant', () => recordGrant(grantIn({ credits: 2.5 }))],
    ['recordOpeningBalance', () => recordOpeningBalance(obIn({ credits: 2.5 }))],
    ['voidEntry', () => voidEntry(voidIn({ reason: '' }))],
  ];
  for (const [name, run] of INVALID) {
    it(`${name} calls requireConsoleAccess first: admission error (A-30) → error before any input check, not called`, async () => {
      vi.mocked(access.requireConsoleAccess).mockRejectedValue(new ConsoleUnavailableError());
      await expect(run()).resolves.toEqual({ ok: false, code: 'error' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }
});

describe('addMember: explicit centerId (D-30)', () => {
  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`addMember passes centerId unchanged, never the cookie (D-30) — ${role}`, async () => {
      admitAs(role);
      const r = await addMember(addIn({ centerId: OTHER.id }));
      expect(r).toMatchObject({ ok: true, existingAccount: false, membershipId: MEMBERSHIP });
      expect(forwarded('member.create_or_attach')).toEqual({
        idempotencyKey: KEY,
        centerId: OTHER.id,
        displayName: 'E2E Tmp Member',
        phone: PHONE,
        tempPin: PIN,
        consent: true,
      });
    });
  }

  it('addMember passes centerId unchanged: the active center is forwarded only when it is the dialog center [guard]', async () => {
    await addMember(addIn({ centerId: ACTIVE.id }));
    expect(forwarded('member.create_or_attach').centerId).toBe(ACTIVE.id);
  });

  it('addMember: existing account → existingAccount true passed back', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, existingAccount: true, membershipId: MEMBERSHIP });
    await expect(addMember(addIn())).resolves.toMatchObject({ ok: true, existingAccount: true, membershipId: MEMBERSHIP });
  });

  for (const [label, value] of [
    ['missing', undefined],
    ['empty', ''],
    ['a slug', 'e2e-center'],
    ['a number', 42],
  ] as const) {
    it(`non-UUID centerId (${label}) → invalid_request, no call`, async () => {
      await expect(addMember(addIn({ centerId: value }))).resolves.toEqual({ ok: false, code: 'invalid_request' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('non-UUID idempotencyKey → invalid_request, no call [guard]', async () => {
    await expect(addMember(addIn({ idempotencyKey: 'k' }))).resolves.toEqual({ ok: false, code: 'invalid_request' });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });
});

describe('client checks send nothing (consent_required, invalid_quantity, reason_required)', () => {
  for (const [label, consent] of [
    ['false', false],
    ['"true"', 'true'],
    ['1', 1],
    ['null', null],
    ['missing', undefined],
  ] as const) {
    it(`client checks send nothing: addMember consent ${label} → consent_required`, async () => {
      await expect(addMember(addIn({ consent }))).resolves.toEqual({ ok: false, code: 'consent_required' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  for (const [label, credits] of [
    ['2.5', 2.5],
    ['"30"', '30'],
    ['NaN', Number.NaN],
    ['null', null],
    ['missing', undefined],
  ] as const) {
    it(`client checks send nothing: recordGrant credits ${label} → invalid_quantity`, async () => {
      await expect(recordGrant(grantIn({ credits }))).resolves.toEqual({ ok: false, code: 'invalid_quantity' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
    it(`client checks send nothing: recordOpeningBalance credits ${label} → invalid_quantity`, async () => {
      await expect(recordOpeningBalance(obIn({ credits }))).resolves.toEqual({ ok: false, code: 'invalid_quantity' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  const REASONED: [string, (o: In) => Promise<unknown>][] = [
    ['pauseMember', (o) => pauseMember(statusIn(o))],
    ['resumeMember', (o) => resumeMember(statusIn(o))],
    ['recordOpeningBalance', (o) => recordOpeningBalance(obIn(o))],
    ['voidEntry', (o) => voidEntry(voidIn(o))],
  ];
  for (const [name, run] of REASONED) {
    for (const [label, reason] of [
      ['empty', ''],
      ['2 characters after trim', '  ab  '],
      ['missing', undefined],
    ] as const) {
      it(`client checks send nothing: ${name} reason ${label} → reason_required`, async () => {
        await expect(run({ reason })).resolves.toEqual({ ok: false, code: 'reason_required' });
        expect(consoleAdmin).not.toHaveBeenCalled();
      });
    }
  }

  const ADDRESSED: [string, (o: In) => Promise<unknown>, string][] = [
    ['renameMember', (o) => renameMember(renameIn(o)), 'membershipId'],
    ['pauseMember', (o) => pauseMember(statusIn(o)), 'membershipId'],
    ['resumeMember', (o) => resumeMember(statusIn(o)), 'membershipId'],
    ['recordGrant', (o) => recordGrant(grantIn(o)), 'membershipId'],
    ['recordOpeningBalance', (o) => recordOpeningBalance(obIn(o)), 'membershipId'],
    ['voidEntry', (o) => voidEntry(voidIn(o)), 'entryId'],
  ];
  for (const [name, run, field] of ADDRESSED) {
    it(`client checks send nothing: ${name} non-UUID ${field} / idempotencyKey → invalid_request`, async () => {
      await expect(run({ [field]: 'e2e-not-a-uuid' })).resolves.toEqual({ ok: false, code: 'invalid_request' });
      await expect(run({ idempotencyKey: 'k' })).resolves.toEqual({ ok: false, code: 'invalid_request' });
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('client checks send nothing: recordGrant order ID that normalizes to null → invalid_order_id', async () => {
    for (const orderId of ['', '   ', 'x'.repeat(65), 'E2E\u0007ORDER', undefined]) {
      await expect(recordGrant(grantIn({ orderId })), JSON.stringify(orderId)).resolves.toEqual({ ok: false, code: 'invalid_order_id' });
    }
    expect(consoleAdmin).not.toHaveBeenCalled();
  });
});

describe('forwarded bodies (object-addressed: SQL derives the center, no centerId sent)', () => {
  it('renameMember forwards {idempotencyKey, membershipId, displayName trimmed}', async () => {
    await renameMember(renameIn({ displayName: '  E2E Tmp Member Renamed  ' }));
    expect(forwarded('member.update_name')).toEqual({ idempotencyKey: KEY, membershipId: MEMBERSHIP, displayName: 'E2E Tmp Member Renamed' });
  });

  for (const [name, action, run] of [
    ['pauseMember', 'member.pause', (o: In) => pauseMember(statusIn(o))],
    ['resumeMember', 'member.resume', (o: In) => resumeMember(statusIn(o))],
  ] as const) {
    it(`${name} forwards {idempotencyKey, membershipId, reason trimmed}`, async () => {
      await run({ reason: '  E2E on holiday  ' });
      expect(forwarded(action)).toEqual({ idempotencyKey: KEY, membershipId: MEMBERSHIP, reason: 'E2E on holiday' });
    });
  }

  it('recordGrant sends the normalizeOrderId output, not the raw input (A2 verifier carry-over)', async () => {
    const raw = '  E2E-Order-0001 \t';
    const r = await recordGrant(grantIn({ orderId: raw }));
    expect(r).toMatchObject({ ok: true });
    const body = forwarded('ledger.grant');
    expect(body).toEqual({ idempotencyKey: KEY, membershipId: MEMBERSHIP, credits: 30, orderId: normalizeOrderId(raw) });
    expect(body.orderId).toBe('E2E-Order-0001');
  });

  it('recordOpeningBalance forwards {idempotencyKey, membershipId, credits, reason trimmed}', async () => {
    await recordOpeningBalance(obIn({ reason: ' E2E paper register page 12 ' }));
    expect(forwarded('ledger.opening_balance')).toEqual({
      idempotencyKey: KEY,
      membershipId: MEMBERSHIP,
      credits: 12,
      reason: 'E2E paper register page 12',
    });
  });

  it('voidEntry forwards {idempotencyKey, entryId, reason trimmed}', async () => {
    await voidEntry(voidIn({ reason: ' E2E wrong amount ' }));
    expect(forwarded('ledger.void')).toEqual({ idempotencyKey: KEY, entryId: ENTRY, reason: 'E2E wrong amount' });
  });
});

describe('access changed (spec UX §0, 02 R9)', () => {
  for (const [name, action, run] of ACTIONS) {
    for (const code of ['unauthorized', 'pin_change_required'] as const) {
      it(`unauthorized / pin_change_required → redirect /console/access-changed: ${name} ${code}`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code });
        await expect(run()).rejects.toMatchObject({ digest: expect.stringContaining(`;${ACCESS_CHANGED};`) });
        expect(vi.mocked(consoleAdmin).mock.calls.map((c) => c[0])).toEqual([action]);
        expect(redirect).toHaveBeenCalledTimes(1);
        expect(redirect).toHaveBeenCalledWith(ACCESS_CHANGED);
      });
    }

    it(`${name}: forbidden → returned to the dialog, no redirect [guard]`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'forbidden' });
      await expect(run()).resolves.toEqual({ ok: false, code: 'forbidden' });
      expect(redirect).not.toHaveBeenCalled();
    });
  }
});

describe('failure extras membershipId/orderId/balance passed through', () => {
  it('failure extras membershipId/orderId/balance passed through: addMember already_member + membershipId', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue(failure({ code: 'already_member', membershipId: MEMBERSHIP }));
    await expect(addMember(addIn())).resolves.toEqual({ ok: false, code: 'already_member', membershipId: MEMBERSHIP });
  });

  it('failure extras membershipId/orderId/balance passed through: recordGrant order_id_taken + orderId', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue(failure({ code: 'order_id_taken', orderId: 'E2E-ORDER-0001' }));
    await expect(recordGrant(grantIn())).resolves.toEqual({ ok: false, code: 'order_id_taken', orderId: 'E2E-ORDER-0001' });
  });

  it('failure extras membershipId/orderId/balance passed through: voidEntry would_go_negative + balance', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue(failure({ code: 'would_go_negative', balance: 4 }));
    await expect(voidEntry(voidIn())).resolves.toEqual({ ok: false, code: 'would_go_negative', balance: 4 });
  });

  for (const code of ['opening_balance_exists', 'already_voided', 'not_voidable', 'not_found', 'center_inactive'] as const) {
    it(`failure code ${code} returned as is [guard]`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code });
      const run = code === 'opening_balance_exists' ? () => recordOpeningBalance(obIn()) : () => voidEntry(voidIn());
      await expect(run()).resolves.toEqual({ ok: false, code });
    });
  }
});

describe('renameMember no_change (N4)', () => {
  it('renameMember: SQL no_change → success result (N4, same as ok)', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'no_change' });
    const r = (await renameMember(renameIn())) as { ok: boolean };
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty('code');
    expect(redirect).not.toHaveBeenCalled();
  });

  for (const [name, run] of [
    ['pauseMember', () => pauseMember(statusIn())],
    ['resumeMember', () => resumeMember(statusIn())],
  ] as const) {
    it(`${name}: no_change stays a failure (info toast §11) [guard]`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'no_change' });
      await expect(run()).resolves.toEqual({ ok: false, code: 'no_change' });
    });
  }
});

describe('nothing logged', () => {
  it('nothing logged: no console output on success, client refusal, server refusal or redirect', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    for (const [, , run] of ACTIONS) await run();
    await addMember(addIn({ consent: false }));
    await recordGrant(grantIn({ credits: 2.5 }));
    vi.mocked(consoleAdmin).mockResolvedValue(failure({ code: 'already_member', membershipId: MEMBERSHIP }));
    for (const [, , run] of ACTIONS) await run();
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'unauthorized' });
    for (const [, , run] of ACTIONS) await run().catch(() => undefined);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

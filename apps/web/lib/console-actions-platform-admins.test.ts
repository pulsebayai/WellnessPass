// 12 step S6 (plan.md S6 "tests first"; spec.md API §2, AC-19, FR-4, Test strategy §6; D-22, D-30 inverse, D-27).
// The three platform admin server actions in `app/console/actions.ts`:
//   addPlatformAdmin({idempotencyKey, displayName, phone, tempPin, reason}) → {ok:true, existingAccount, displayName}
//   removePlatformAdmin({idempotencyKey, assignmentId, reason})               → {ok:true}
//   resetPlatformAdminPin({idempotencyKey, userId, tempPin, reason})          → {ok:true}
// Rules pinned here: `admit()` (requireConsoleAccess) first; an admission error → `error`, 0 calls; a viewer whose
// role is not `platform_admin` → `forbidden` with no console-admin call and no read, before any input check; UUID
// (key, assignmentId, userId) → `invalid_request`, reason trimmed 3–200 (`validReason`) → `reason_required`,
// `isValidPin` (reset) → `weak_pin`, each with 0 calls; exactly one console-admin call `platform_admin.*` with the
// exact body (no `centerId`, nothing from the `wp_active_center` cookie or the admission's active center: D-30
// inverse, no center is involved); `unauthorized` / `pin_change_required` → redirect `/console/access-changed`; the
// four web-local codes (`PLATFORM_ADMIN_LOCAL_CODES`) and every other refusal are returned as is; add's success name
// is read from `profiles` under the viewer's RLS (the server client), falling back to the typed (trimmed) name on a
// failed or empty read; no reply holds the phone or the PIN; nothing logged. FR-4 (`call()` rule): the four local
// codes become `error` for every non-`platform_admin.*` action (the existing 02/03/07/08-B actions).
// consoleAdmin, supabaseServer, requireConsoleAccess and next/headers are mocked; no network.
// Red before S6's code: the three actions are not exported, so their tests fail on the guard "12 <name> not built"
// (module namespace with a local type, the console-actions-menu.test.ts pattern: a missing named export must not break
// `typecheck` or `next build`); the FR-4 cases fail because `call()` returns the local codes unchanged today.
// Test data: fixture-style UUIDs, names "E2E …", the +91 90000 5xxxx test range and test PINs only.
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
import { consoleAdmin, supabaseServer, supabaseWithToken } from '@/lib/supabase-server';
import * as actionsModule from '../app/console/actions';

type Result = { ok: boolean } & Record<string, unknown>;
type Action = (input: never) => Promise<Result>;
type Name = 'addPlatformAdmin' | 'removePlatformAdmin' | 'resetPlatformAdminPin';
const actions = actionsModule as unknown as Partial<Record<Name, Action>> & Record<string, unknown>;

/** Plan S6 guard: the first assertion of every action test. */
function guard(name: Name): Action {
  expect(typeof actions[name], `12 ${name} not built`).toBe('function');
  return actions[name]!;
}

const KEY = '20000000-0000-4000-8000-0000000012b6';
const VIEWER = '00000000-0000-4000-8000-000000000004';
const USER = '00000000-0000-4000-8000-0000000012a1';
const ASSIGNMENT = '30000000-0000-4000-8000-0000000012a1';
const PIN = '482915';
const PHONE_E164 = '+919000050121';
const PHONE_DIGITS = '9000050121';
const PROFILE_NAME = 'E2E Profile Name';

const ACTION_OF: Record<Name, string> = {
  addPlatformAdmin: 'platform_admin.add',
  removePlatformAdmin: 'platform_admin.remove',
  resetPlatformAdminPin: 'platform_admin.reset_pin',
};
const NAMES = Object.keys(ACTION_OF) as Name[];

type In = Record<string, unknown>;
const BASE: Record<Name, In> = {
  addPlatformAdmin: { idempotencyKey: KEY, displayName: '  E2E Tmp Admin ', phone: '+91 90000 50121', tempPin: PIN, reason: '  E2E second admin ' },
  removePlatformAdmin: { idempotencyKey: KEY, assignmentId: ASSIGNMENT, reason: ' E2E left the network ' },
  resetPlatformAdminPin: { idempotencyKey: KEY, userId: USER, tempPin: PIN, reason: ' E2E forgot PIN ' },
};
/** The exact console-admin body for BASE (trimmed reason / name, E.164 phone; no centerId, no other key). */
const BODY: Record<Name, In> = {
  addPlatformAdmin: { idempotencyKey: KEY, displayName: 'E2E Tmp Admin', phone: PHONE_E164, tempPin: PIN, reason: 'E2E second admin' },
  removePlatformAdmin: { idempotencyKey: KEY, assignmentId: ASSIGNMENT, reason: 'E2E left the network' },
  resetPlatformAdminPin: { idempotencyKey: KEY, userId: USER, tempPin: PIN, reason: 'E2E forgot PIN' },
};
const OK_REPLY: Record<Name, In> = {
  addPlatformAdmin: { ok: true, userId: USER, assignmentId: ASSIGNMENT, existingAccount: false },
  removePlatformAdmin: { ok: true, assignmentId: ASSIGNMENT, userId: USER },
  resetPlatformAdminPin: { ok: true, userId: USER },
};
const input = (name: Name, o: In = {}) => ({ ...BASE[name], ...o }) as never;
const run = (name: Name, o: In = {}) => guard(name)(input(name, o));
function without(name: Name, key: string): never {
  const copy: In = { ...BASE[name] };
  delete copy[key];
  return copy as never;
}

// ---------- fake server client: records every table read and filter value; replies per `profileMode` ----------
type Read = { table: string; calls: [string, unknown[]][] };
let reads: Read[];
let profileMode: 'ok' | 'error' | 'null' | 'empty' | 'reject' | 'blank';
function profileReply(many: boolean): Promise<{ data: unknown; error: unknown }> {
  if (profileMode === 'reject') return Promise.reject(new Error('e2e network down'));
  if (profileMode === 'error') return Promise.resolve({ data: null, error: { message: 'e2e read failed', code: '42501' } });
  if (profileMode === 'null' || profileMode === 'empty') return Promise.resolve({ data: many && profileMode === 'empty' ? [] : null, error: null });
  const row = { id: USER, display_name: profileMode === 'blank' ? '' : PROFILE_NAME };
  return Promise.resolve({ data: many ? [row] : row, error: null });
}
function fakeClient() {
  return {
    from: vi.fn((table: string) => {
      const rec: Read = { table, calls: [] };
      reads.push(rec);
      const builder: object = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => profileReply(true).then(res, rej);
            }
            if (prop === 'single' || prop === 'maybeSingle') {
              return (...a: unknown[]) => {
                rec.calls.push([prop, a]);
                return profileReply(false);
              };
            }
            return (...a: unknown[]) => {
              rec.calls.push([String(prop), a]);
              return builder;
            };
          },
        },
      );
      return builder;
    }),
    rpc: vi.fn(async () => ({ data: null, error: { message: 'e2e no rpc expected' } })),
    auth: { getSession: vi.fn(), getUser: vi.fn() },
  };
}

function admitAs(role: 'center_admin' | 'platform_admin') {
  vi.mocked(access.requireConsoleAccess).mockResolvedValue({
    userId: role === 'center_admin' ? '00000000-0000-4000-8000-000000000003' : VIEWER,
    displayName: role === 'center_admin' ? 'E2E Admin' : 'E2E Platform Admin',
    role,
    centers: [ACTIVE, OTHER],
    activeCenter: ACTIVE,
    staleCenter: false,
  });
}

const calls = () => vi.mocked(consoleAdmin).mock.calls.map((c) => [c[0] as string, c[1] as Record<string, unknown>] as const);
function forwarded(action: string): Record<string, unknown> {
  expect(calls().map((c) => c[0]), `exactly one console-admin call, action ${action}`).toEqual([action]);
  return calls()[0]![1];
}
async function refusedNoCall(p: Promise<Result>, code: string) {
  await expect(p).resolves.toEqual({ ok: false, code });
  expect(vi.mocked(consoleAdmin), 'no console-admin call').not.toHaveBeenCalled();
}
/** Cycle-safe serialisation of a reply (pitfall: never bare JSON.stringify on unknown graphs). */
function serialise(v: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(v, (_k, x: unknown) => {
    if (typeof x === 'object' && x !== null) {
      if (seen.has(x)) return '[cycle]';
      seen.add(x);
    }
    return x;
  });
}
function assertNoPhoneOrPin(v: unknown) {
  const s = serialise(v);
  expect(s, 'reply holds no PIN').not.toContain(PIN);
  expect(s, 'reply holds no phone digits').not.toContain(PHONE_DIGITS);
  expect(s, 'reply holds no 10-digit run').not.toMatch(/\d{10}/);
  expect(s).not.toMatch(/phone|pin/i);
}

let client: ReturnType<typeof fakeClient>;
beforeEach(() => {
  vi.clearAllMocks();
  reads = [];
  profileMode = 'ok';
  client = fakeClient();
  vi.mocked(supabaseServer).mockResolvedValue(client as never);
  vi.mocked(supabaseWithToken).mockReturnValue(client as never);
  admitAs('platform_admin');
  vi.mocked(consoleAdmin).mockImplementation(async (action: string) => {
    const name = NAMES.find((n) => ACTION_OF[n] === action);
    return (name ? OK_REPLY[name] : { ok: true }) as never;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('admission first (AC-19)', () => {
  for (const name of NAMES) {
    it(`${name}: requireConsoleAccess runs once, before console-admin`, async () => {
      await run(name);
      expect(access.requireConsoleAccess).toHaveBeenCalledTimes(1);
      expect(calls()).toHaveLength(1);
      expect(vi.mocked(access.requireConsoleAccess).mock.invocationCallOrder[0]!).toBeLessThan(
        vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!,
      );
    });
    it(`${name}: admission error (A-30) → error before any input check, 0 calls, no read`, async () => {
      vi.mocked(access.requireConsoleAccess).mockRejectedValue(new ConsoleUnavailableError());
      await refusedNoCall(run(name, { idempotencyKey: 'e2e-not-a-uuid', reason: '' }), 'error');
      expect(reads).toEqual([]);
    });
    it(`${name}: center_admin viewer → forbidden, no console-admin call, no read`, async () => {
      admitAs('center_admin');
      await refusedNoCall(run(name), 'forbidden');
      expect(reads).toEqual([]);
      expect(supabaseServer).not.toHaveBeenCalled();
    });
    it(`${name}: center_admin viewer with invalid input → still forbidden (role before shape), 0 calls`, async () => {
      admitAs('center_admin');
      await refusedNoCall(run(name, { idempotencyKey: 'e2e-not-a-uuid', reason: '' }), 'forbidden');
    });
  }
});

describe('shortcuts: no console-admin call', () => {
  const NOT_UUIDS: [string, unknown][] = [
    ['an empty string', ''],
    ['a non-UUID string', 'e2e-not-a-uuid'],
    ['a number', 7],
    ['null', null],
    ['an array holding a UUID', [USER]],
  ];
  for (const name of NAMES) {
    const fields = ['idempotencyKey', ...(name === 'removePlatformAdmin' ? ['assignmentId'] : name === 'resetPlatformAdminPin' ? ['userId'] : [])];
    for (const field of fields) {
      for (const [label, value] of NOT_UUIDS) {
        it(`${name}: ${field} = ${label} → invalid_request`, async () => {
          await refusedNoCall(run(name, { [field]: value }), 'invalid_request');
        });
      }
      it(`${name}: ${field} absent → invalid_request`, async () => {
        await refusedNoCall(guard(name)(without(name, field)), 'invalid_request');
      });
    }
    for (const [label, value] of [
      ['empty', ''],
      ['2 chars', 'ab'],
      ['blank (spaces only)', '     '],
      ['2 chars padded', '  ab  '],
      ['201 chars', 'x'.repeat(201)],
      ['not a string', 42],
      ['null', null],
    ] as [string, unknown][]) {
      it(`${name}: reason ${label} → reason_required`, async () => {
        await refusedNoCall(run(name, { reason: value }), 'reason_required');
      });
    }
    it(`${name}: reason absent → reason_required`, async () => {
      await refusedNoCall(guard(name)(without(name, 'reason')), 'reason_required');
    });
    it(`${name}: reason of exactly 3 and 200 chars (after trim) is accepted`, async () => {
      await run(name, { reason: ' abc ' });
      expect(forwarded(ACTION_OF[name]).reason).toBe('abc');
      vi.mocked(consoleAdmin).mockClear();
      const r200 = 'r'.repeat(200);
      await run(name, { reason: `  ${r200}  ` });
      expect(forwarded(ACTION_OF[name]).reason).toBe(r200);
    });
  }
  for (const [label, value] of [
    ['5 digits', '48291'],
    ['7 digits', '4829150'],
    ['letters', 'abcdef'],
    ['all the same digit', '111111'],
    ['a straight run', '123456'],
    ['empty', ''],
    ['a number', 482915],
  ] as [string, unknown][]) {
    it(`resetPlatformAdminPin: tempPin ${label} → weak_pin`, async () => {
      await refusedNoCall(run('resetPlatformAdminPin', { tempPin: value }), 'weak_pin');
    });
  }
});

describe('exact bodies; D-30 inverse: no centerId, the cookie is never read', () => {
  for (const name of NAMES) {
    it(`${name}: exactly one call ${ACTION_OF[name]} with the exact body`, async () => {
      await run(name);
      expect(forwarded(ACTION_OF[name])).toEqual(BODY[name]);
    });
    it(`${name}: no centerId and no center id anywhere in the body; wp_active_center never read`, async () => {
      await run(name, { centerId: OTHER.id });
      const body = forwarded(ACTION_OF[name]);
      expect(body).not.toHaveProperty('centerId');
      const s = serialise(body);
      expect(s).not.toContain(ACTIVE.id);
      expect(s).not.toContain(OTHER.id);
      expect(cookieGet).not.toHaveBeenCalledWith('wp_active_center');
    });
    it(`${name}: extra input keys are not forwarded`, async () => {
      await run(name, { role: 'platform_admin', userId: USER, assignmentId: ASSIGNMENT, existingAccount: true, centerId: OTHER.id });
      expect(forwarded(ACTION_OF[name])).toEqual(BODY[name]);
    });
  }
  it('addPlatformAdmin: a 10-digit phone is sent as E.164', async () => {
    await run('addPlatformAdmin', { phone: PHONE_DIGITS });
    expect(forwarded('platform_admin.add').phone).toBe(PHONE_E164);
  });
});

describe('server answers', () => {
  const ACCESS_CHANGED = '/console/access-changed';
  for (const name of NAMES) {
    for (const code of ['unauthorized', 'pin_change_required'] as const) {
      it(`${name}: ${code} → redirect ${ACCESS_CHANGED}`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
        await expect(run(name)).rejects.toMatchObject({ digest: expect.stringContaining(`;${ACCESS_CHANGED};`) });
        expect(redirect).toHaveBeenCalledTimes(1);
        expect(redirect).toHaveBeenCalledWith(ACCESS_CHANGED);
      });
    }
    for (const code of [
      'already_platform_admin',
      'platform_admin_cap',
      'last_platform_admin',
      'cannot_reset_self',
      'forbidden',
      'cannot_remove_self',
      'not_found',
      'already_removed',
      'invalid_request',
      'reason_required',
      'invalid_phone',
      'invalid_name',
      'weak_pin',
      'idempotency_conflict',
      'account_conflict',
      'rate_limited',
      'error',
    ]) {
      it(`${name}: ${code} → returned to the dialog as is, no redirect, one call, no read`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
        const r = await run(name);
        expect(r).toEqual({ ok: false, code });
        expect(redirect).not.toHaveBeenCalled();
        expect(calls()).toHaveLength(1);
        expect(reads).toEqual([]);
      });
    }
    for (const code of ['last_active_item', 'menu_full']) {
      it(`${name}: the 08-B menu code ${code} is not an answer of platform_admin.* → error`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
        await expect(run(name)).resolves.toEqual({ ok: false, code: 'error' });
      });
    }
  }
  for (const name of ['removePlatformAdmin', 'resetPlatformAdminPin'] as const) {
    it(`${name} ok → exactly {ok: true}`, async () => {
      await expect(run(name)).resolves.toEqual({ ok: true });
      expect(redirect).not.toHaveBeenCalled();
    });
  }
});

describe('addPlatformAdmin success: name from profiles under RLS, never the phone or the PIN', () => {
  for (const existingAccount of [false, true]) {
    it(`existingAccount ${existingAccount} → {ok, existingAccount, displayName from profiles}`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, userId: USER, assignmentId: ASSIGNMENT, existingAccount } as never);
      const r = await run('addPlatformAdmin');
      expect(r).toEqual({ ok: true, existingAccount, displayName: PROFILE_NAME });
      expect(reads.map((x) => x.table)).toEqual(['profiles']);
      expect(serialise(reads[0]!.calls), 'the read names the new admin').toContain(USER);
      assertNoPhoneOrPin(r);
    });
  }
  it('the profile read runs after console-admin and only on success', async () => {
    await run('addPlatformAdmin');
    expect(client.from).toHaveBeenCalledTimes(1);
    expect(vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!).toBeLessThan(client.from.mock.invocationCallOrder[0]!);
  });
  for (const mode of ['error', 'null', 'empty', 'reject', 'blank'] as const) {
    it(`profile read ${mode} → falls back to the typed (trimmed) name`, async () => {
      profileMode = mode;
      const r = await run('addPlatformAdmin');
      expect(r).toEqual({ ok: true, existingAccount: false, displayName: 'E2E Tmp Admin' });
      assertNoPhoneOrPin(r);
    });
  }
  it('supabaseServer throwing → falls back to the typed name', async () => {
    vi.mocked(supabaseServer).mockRejectedValue(new Error('e2e cookies unavailable'));
    vi.mocked(supabaseWithToken).mockImplementation(() => {
      throw new Error('e2e no token');
    });
    await expect(run('addPlatformAdmin')).resolves.toEqual({ ok: true, existingAccount: false, displayName: 'E2E Tmp Admin' });
  });
  it('a console-admin reply echoing phone / tempPin / ids never reaches the browser', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({
      ok: true, userId: USER, assignmentId: ASSIGNMENT, existingAccount: false, phone: PHONE_E164, tempPin: PIN, phoneE164: PHONE_E164,
    } as never);
    const r = await run('addPlatformAdmin');
    expect(r).toEqual({ ok: true, existingAccount: false, displayName: PROFILE_NAME });
    assertNoPhoneOrPin(r);
  });
  it('existingAccount is true only for the literal true', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, userId: USER, assignmentId: ASSIGNMENT, existingAccount: 'true' } as never);
    await expect(run('addPlatformAdmin')).resolves.toMatchObject({ existingAccount: false });
  });
  it('remove and reset replies hold no PIN, phone or ids', async () => {
    for (const name of ['removePlatformAdmin', 'resetPlatformAdminPin'] as const) {
      vi.mocked(consoleAdmin).mockResolvedValue({ ...OK_REPLY[name], tempPin: PIN, phone: PHONE_E164 } as never);
      const r = await run(name);
      expect(r).toEqual({ ok: true });
    }
  });
});

describe('nothing logged (input holds a temporary PIN and a phone)', () => {
  it('no console output on success, shortcut, server refusal or redirect, for every action', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    for (const name of NAMES) {
      vi.mocked(consoleAdmin).mockResolvedValue(OK_REPLY[name] as never);
      await run(name);
      await run(name, { reason: '' });
      profileMode = 'reject';
      await run(name);
      profileMode = 'ok';
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'platform_admin_cap' } as never);
      await run(name);
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'unauthorized' } as never);
      await run(name).catch(() => undefined);
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

// ---------- FR-4: call() maps the four local codes to `error` for every non-platform_admin.* action ----------
describe('FR-4: the four platform admin codes are not answers of the other actions → error', () => {
  const CENTER = ACTIVE.id;
  const MEMBERSHIP = '40000000-0000-4000-8000-0000000012a1';
  const ITEM = '70000000-0000-4000-8000-0000000012a1';
  const fn = (n: string) => actions[n] as (i: unknown) => Promise<Result>;
  const OTHERS: [string, string, () => Promise<Result>][] = [
    ['createCenter', 'center.create', () =>
      fn('createCenter')({ idempotencyKey: KEY, name: 'E2E Tmp Center', slug: 'e2e-tmp-center', location: '', timezone: 'Asia/Kolkata' })],
    ['deactivateCenter', 'center.deactivate', () => fn('deactivateCenter')({ idempotencyKey: KEY, centerId: CENTER, reason: 'E2E pilot ended' })],
    ['addPerson', 'account.create_or_attach', () =>
      fn('addPerson')({ idempotencyKey: KEY, role: 'center_admin', centerId: CENTER, displayName: 'E2E Tmp staff', phone: '+919000050122', tempPin: PIN })],
    ['removeRole', 'role.remove', () => fn('removeRole')({ idempotencyKey: KEY, assignmentId: ASSIGNMENT, reason: 'E2E left the center' })],
    ['resetPin', 'account.reset_pin', () =>
      fn('resetPin')({ idempotencyKey: KEY, userId: USER, centerId: CENTER, tempPin: PIN, reason: 'E2E forgot PIN' })],
    ['pauseMember', 'member.pause', () => fn('pauseMember')({ idempotencyKey: KEY, membershipId: MEMBERSHIP, reason: 'E2E on leave' })],
    ['adjustCredits', 'ledger.adjust', () =>
      fn('adjustCredits')({ idempotencyKey: KEY, centerId: CENTER, membershipId: MEMBERSHIP, quantity: 2, reason: 'E2E adjust', visitId: null })],
    ['addMenuItem', 'menu.add', () => fn('addMenuItem')({ idempotencyKey: KEY, centerId: CENTER, kind: 'shake', label: 'E2E Mango' })],
    ['setMenuItemActive', 'menu.deactivate', () => fn('setMenuItemActive')({ idempotencyKey: KEY, centerId: CENTER, itemId: ITEM, active: false })],
  ];
  for (const [name, action, go] of OTHERS) {
    for (const code of ['already_platform_admin', 'platform_admin_cap', 'last_platform_admin', 'cannot_reset_self']) {
      it(`${name} (${action}): console-admin ${code} → {ok:false, code:'error'}`, async () => {
        vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
        await expect(go()).resolves.toEqual({ ok: false, code: 'error' });
        expect(calls().map((c) => c[0])).toEqual([action]);
        expect(redirect).not.toHaveBeenCalled();
      });
    }
    it(`${name} (${action}): a reused code (forbidden) is still returned as is [guard]`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'forbidden' } as never);
      await expect(go()).resolves.toEqual({ ok: false, code: 'forbidden' });
    });
  }
});

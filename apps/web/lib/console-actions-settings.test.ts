// 08-A A13 (plan A13 "tests first"; spec-08a.md API §3, FR-6, AC-A14..A17; Test strategy §3 rows A14–A17; D-22, D-48).
// The `savePlatformSettings` server action. Check order (API §3, owner default D4): admission (`admit()`: an admission
// error is `error`) → not a platform admin → `forbidden` → idempotency key not a UUID → `invalid_request` →
// `settingsError(expected)` or `settingsError(next)` → `invalid_value` → `loadPlatformSettings()` null → `error` →
// stored values ≠ `expected` → `{ok:false, code:'settings_changed', current}` → exactly one console-admin call
// `platform.settings` with the exact body `{idempotencyKey, staffPollIntervalMs, tvPollIntervalMs, tvServedLingerS}`
// (the `next` values: ms, ms, s) → `{ok:true, noop: r.noop === true, saved}`. Nothing reaches console-admin before every
// check has passed. `unauthorized` / `pin_change_required` → /console/access-changed (local `call()`); the other
// refusals are returned as is. The action never logs its input.
// consoleAdmin, requireConsoleAccess, next/headers and `loadPlatformSettings` are mocked (`settingsError` is the real A4
// function); no network.
// Red before A13's code: `savePlatformSettings` is not exported yet, so every test fails on the guard
// "08 savePlatformSettings not built" (reached through the module namespace with a local type, the
// console-actions-adjust.test.ts pattern: a missing named export must not break `typecheck` or `next build`).
// Test data: fixture-style UUIDs and names only; no phone, no real data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ACTIVE = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: vi.fn(() => undefined),
    getAll: vi.fn(() => []),
    has: vi.fn(() => false),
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

vi.mock('@/lib/platform-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./platform-settings')>()),
  loadPlatformSettings: vi.fn(),
}));

import { redirect } from 'next/navigation';
import * as access from '@/lib/access';
import { ConsoleUnavailableError } from '@/lib/access';
import { loadPlatformSettings } from '@/lib/platform-settings';
import { consoleAdmin } from '@/lib/supabase-server';
import * as actionsModule from '../app/console/actions';

type Settings = { staffPollIntervalMs: number; tvPollIntervalMs: number; tvServedLingerS: number };
type Result = { ok: boolean } & Record<string, unknown>;
type Action = (input: never) => Promise<Result>;
const actions = actionsModule as unknown as { savePlatformSettings?: Action };

/** Plan A13 guard: the first assertion of every test. */
function guard(): Action {
  expect(typeof actions.savePlatformSettings, '08 savePlatformSettings not built').toBe('function');
  return actions.savePlatformSettings!;
}
const save = (i: never) => guard()(i);

const KEY = '20000000-0000-4000-8000-000000000081';
const ACCESS_CHANGED = '/console/access-changed';
const DEFAULTS: Settings = { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: 60 };
const NEXT: Settings = { staffPollIntervalMs: 3000, tvPollIntervalMs: 2000, tvServedLingerS: 60 };

function admitAs(role: 'center_admin' | 'platform_admin') {
  vi.mocked(access.requireConsoleAccess).mockResolvedValue({
    userId: role === 'center_admin' ? '00000000-0000-4000-8000-000000000003' : '00000000-0000-4000-8000-000000000004',
    displayName: role === 'center_admin' ? 'E2E Admin' : 'E2E Platform Admin',
    role,
    centers: [ACTIVE],
    activeCenter: ACTIVE,
    staleCenter: false,
  });
}

type In = Record<string, unknown>;
const input = (o: In = {}) => ({ idempotencyKey: KEY, expected: { ...DEFAULTS }, next: { ...NEXT }, ...o }) as never;

/** The body console-admin received on its only call. */
function forwarded(): Record<string, unknown> {
  const calls = vi.mocked(consoleAdmin).mock.calls;
  expect(calls.map((c) => c[0] as string), 'exactly one console-admin call, action platform.settings').toEqual(['platform.settings']);
  return calls[0]![1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  admitAs('platform_admin');
  vi.mocked(loadPlatformSettings).mockResolvedValue({ ...DEFAULTS });
  vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, noop: false, ...NEXT } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('savePlatformSettings: save (row A14, AC-A14, intent metric 6)', () => {
  it('valid change, stored = expected → exactly one console-admin call platform.settings with the exact body (the next values, ms/ms/s)', async () => {
    const r = await save(input());
    expect(forwarded()).toEqual({ idempotencyKey: KEY, staffPollIntervalMs: 3000, tvPollIntervalMs: 2000, tvServedLingerS: 60 });
    expect(r).toEqual({ ok: true, noop: false, saved: NEXT });
  });

  it('body keys are exactly the four console-admin keys: no `expected`, no extra key from the input', async () => {
    await save(input({ next: { ...NEXT, tvServedLingerS: 0, extra: 'e2e' } }));
    const body = forwarded();
    expect(Object.keys(body).sort()).toEqual(['idempotencyKey', 'staffPollIntervalMs', 'tvPollIntervalMs', 'tvServedLingerS']);
    expect(body.tvServedLingerS).toBe(0);
  });

  it('all three values changed → all three sent', async () => {
    const next = { staffPollIntervalMs: 30000, tvPollIntervalMs: 1000, tvServedLingerS: 600 };
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, noop: false, ...next } as never);
    const r = await save(input({ next }));
    expect(forwarded()).toEqual({ idempotencyKey: KEY, ...next });
    expect(r).toEqual({ ok: true, noop: false, saved: next });
  });

  it('noop:true from console-admin → {ok:true, noop:true, saved}', async () => {
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, noop: true, ...NEXT } as never);
    await expect(save(input())).resolves.toEqual({ ok: true, noop: true, saved: NEXT });
  });

  for (const [label, noop] of [
    ['missing', undefined],
    ['the string "true"', 'true'],
    ['1', 1],
  ] as const) {
    it(`noop ${label} → noop:false (r.noop === true only)`, async () => {
      const reply: Record<string, unknown> = { ok: true, ...NEXT };
      if (noop !== undefined) reply.noop = noop;
      vi.mocked(consoleAdmin).mockResolvedValue(reply as never);
      const r = await save(input());
      expect(r.ok).toBe(true);
      expect(r.noop).toBe(false);
    });
  }

  it('a stored non-whole-second interval (1500 ms, an old raw call) is a valid `expected` value (API §3 Units)', async () => {
    const stored = { staffPollIntervalMs: 1500, tvPollIntervalMs: 2000, tvServedLingerS: 60 };
    vi.mocked(loadPlatformSettings).mockResolvedValue({ ...stored });
    const r = await save(input({ expected: stored }));
    expect(forwarded()).toEqual({ idempotencyKey: KEY, ...NEXT });
    expect(r.ok).toBe(true);
  });
});

describe('savePlatformSettings: bounds before any call (row A15, AC-A15)', () => {
  const BAD: Array<[string, Partial<Record<keyof Settings, unknown>>]> = [
    ['staff 999', { staffPollIntervalMs: 999 }],
    ['staff 30001', { staffPollIntervalMs: 30001 }],
    ['staff 1500.5', { staffPollIntervalMs: 1500.5 }],
    ['staff NaN', { staffPollIntervalMs: Number.NaN }],
    ['staff Infinity', { staffPollIntervalMs: Number.POSITIVE_INFINITY }],
    ['staff "3000" (a string)', { staffPollIntervalMs: '3000' }],
    ['tv 999', { tvPollIntervalMs: 999 }],
    ['tv 30001', { tvPollIntervalMs: 30001 }],
    ['linger −1', { tvServedLingerS: -1 }],
    ['linger 601', { tvServedLingerS: 601 }],
    ['linger 0.5', { tvServedLingerS: 0.5 }],
    ['linger missing', { tvServedLingerS: undefined }],
  ];
  for (const [label, bad] of BAD) {
    it(`invalid next (${label}) → invalid_value; no settings read, console-admin not called`, async () => {
      await expect(save(input({ next: { ...NEXT, ...bad } }))).resolves.toEqual({ ok: false, code: 'invalid_value' });
      expect(loadPlatformSettings).not.toHaveBeenCalled();
      expect(consoleAdmin).not.toHaveBeenCalled();
    });

    it(`invalid expected (${label}) → invalid_value; no settings read, console-admin not called`, async () => {
      await expect(save(input({ expected: { ...DEFAULTS, ...bad } }))).resolves.toEqual({ ok: false, code: 'invalid_value' });
      expect(loadPlatformSettings).not.toHaveBeenCalled();
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('limits are valid: 1000 / 30000 ms and linger 0 / 600 s are sent', async () => {
    for (const next of [
      { staffPollIntervalMs: 1000, tvPollIntervalMs: 30000, tvServedLingerS: 0 },
      { staffPollIntervalMs: 30000, tvPollIntervalMs: 1000, tvServedLingerS: 600 },
    ]) {
      vi.mocked(consoleAdmin).mockClear();
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, noop: false, ...next } as never);
      await save(input({ next }));
      expect(forwarded()).toEqual({ idempotencyKey: KEY, ...next });
    }
  });
});

describe('savePlatformSettings: changed meanwhile (row A16, AC-A16, owner default D4)', () => {
  for (const [label, stored] of [
    ['staff 4000 (another admin saved)', { staffPollIntervalMs: 4000, tvPollIntervalMs: 2000, tvServedLingerS: 60 }],
    ['tv 5000', { staffPollIntervalMs: 2000, tvPollIntervalMs: 5000, tvServedLingerS: 60 }],
    ['linger 0', { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: 0 }],
  ] as const) {
    it(`stored ≠ expected (${label}) → {ok:false, code:'settings_changed', current: stored}; console-admin not called`, async () => {
      vi.mocked(loadPlatformSettings).mockResolvedValue({ ...stored });
      await expect(save(input())).resolves.toEqual({ ok: false, code: 'settings_changed', current: stored });
      expect(loadPlatformSettings).toHaveBeenCalledTimes(1);
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('settings read null (0 rows or a read error) → error; console-admin not called', async () => {
    vi.mocked(loadPlatformSettings).mockResolvedValue(null);
    await expect(save(input())).resolves.toEqual({ ok: false, code: 'error' });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });

  it('a fresh read on every call: two saves → two reads, each before its console-admin call', async () => {
    const run = guard();
    await run(input());
    vi.mocked(loadPlatformSettings).mockResolvedValue({ ...NEXT });
    await run(input({ expected: { ...NEXT }, next: { ...DEFAULTS } }));
    expect(loadPlatformSettings).toHaveBeenCalledTimes(2);
    const reads = vi.mocked(loadPlatformSettings).mock.invocationCallOrder;
    const calls = vi.mocked(consoleAdmin).mock.invocationCallOrder;
    expect(calls).toHaveLength(2);
    expect(reads[0]!).toBeLessThan(calls[0]!);
    expect(calls[0]!).toBeLessThan(reads[1]!);
    expect(reads[1]!).toBeLessThan(calls[1]!);
  });
});

// spec-08a.md §9 37 (reviewer I-1; owner OK 16 Dec): when the stored row already equals `next` (a retry of our own
// save whose answer was lost, or another admin who saved the same values), the action forwards the call unchanged with
// the caller's key, so console-admin replays the stored answer or answers noop. It never mints a key or rewrites the body.
// The former A16 row "stored already equals next" pinned the old refusal and moved here (contract change by ruling).
describe('savePlatformSettings: stored already equals next (§9 37, I-1)', () => {
  it('(a) stored = next ≠ expected → forwarded with the same key, stored answer replayed → {ok:true, noop:false, saved}', async () => {
    vi.mocked(loadPlatformSettings).mockResolvedValue({ ...NEXT });
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, noop: false, ...NEXT } as never);
    const r = await save(input());
    expect(forwarded()).toEqual({ idempotencyKey: KEY, ...NEXT });
    expect(r).toEqual({ ok: true, noop: false, saved: NEXT });
    expect(loadPlatformSettings).toHaveBeenCalledTimes(1);
    const read = vi.mocked(loadPlatformSettings).mock.invocationCallOrder[0]!;
    const sent = vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!;
    expect(read).toBeLessThan(sent);
  });

  it('(b) stored = next ≠ expected, console-admin noop:true → passed through {ok:true, noop:true, saved}', async () => {
    vi.mocked(loadPlatformSettings).mockResolvedValue({ ...NEXT });
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: true, noop: true, ...NEXT } as never);
    const r = await save(input());
    expect(forwarded()).toEqual({ idempotencyKey: KEY, ...NEXT });
    expect(r).toEqual({ ok: true, noop: true, saved: NEXT });
  });

  it('(c) stored = next ≠ expected, console-admin idempotency_conflict → passed through, not settings_changed', async () => {
    vi.mocked(loadPlatformSettings).mockResolvedValue({ ...NEXT });
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'idempotency_conflict' } as never);
    const r = await save(input());
    expect(forwarded()).toEqual({ idempotencyKey: KEY, ...NEXT });
    expect(r).toMatchObject({ ok: false, code: 'idempotency_conflict' });
    expect(r.code).not.toBe('settings_changed');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('(d) stored differs from both expected and next (one field) → settings_changed + current; console-admin not called', async () => {
    const stored = { ...NEXT, tvServedLingerS: 0 };
    vi.mocked(loadPlatformSettings).mockResolvedValue({ ...stored });
    await expect(save(input())).resolves.toEqual({ ok: false, code: 'settings_changed', current: stored });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });
});

describe('savePlatformSettings: check order admit → role → key → values → read → compare → call (row A16)', () => {
  it('admission runs first, then the read, then the call', async () => {
    await save(input());
    forwarded();
    const admitted = vi.mocked(access.requireConsoleAccess).mock.invocationCallOrder[0]!;
    const read = vi.mocked(loadPlatformSettings).mock.invocationCallOrder[0]!;
    const sent = vi.mocked(consoleAdmin).mock.invocationCallOrder[0]!;
    expect(admitted).toBeLessThan(read);
    expect(read).toBeLessThan(sent);
  });

  it('admission error (A-30) → error before any input check; no read, no call', async () => {
    vi.mocked(access.requireConsoleAccess).mockRejectedValue(new ConsoleUnavailableError());
    await expect(save(input({ idempotencyKey: 'k', next: { ...NEXT, staffPollIntervalMs: 1 } }))).resolves.toEqual({ ok: false, code: 'error' });
    expect(loadPlatformSettings).not.toHaveBeenCalled();
    expect(consoleAdmin).not.toHaveBeenCalled();
  });

  it('center admin → forbidden (row A17, AC-A17); no read, no call', async () => {
    admitAs('center_admin');
    await expect(save(input())).resolves.toEqual({ ok: false, code: 'forbidden' });
    expect(loadPlatformSettings).not.toHaveBeenCalled();
    expect(consoleAdmin).not.toHaveBeenCalled();
  });

  it('center admin with a bad key and bad values → forbidden (role before key and values)', async () => {
    admitAs('center_admin');
    await expect(save(input({ idempotencyKey: 'k', next: { ...NEXT, tvServedLingerS: 601 } }))).resolves.toEqual({ ok: false, code: 'forbidden' });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });

  for (const [label, key] of [
    ['not a uuid', 'k'],
    ['empty', ''],
    ['missing', undefined],
    ['a number', 42],
  ] as const) {
    it(`platform admin, idempotency key ${label} → invalid_request; no read, no call`, async () => {
      await expect(save(input({ idempotencyKey: key }))).resolves.toEqual({ ok: false, code: 'invalid_request' });
      expect(loadPlatformSettings).not.toHaveBeenCalled();
      expect(consoleAdmin).not.toHaveBeenCalled();
    });
  }

  it('bad key and bad values → invalid_request (key before values)', async () => {
    await expect(save(input({ idempotencyKey: 'k', next: { ...NEXT, staffPollIntervalMs: 999 } }))).resolves.toEqual({ ok: false, code: 'invalid_request' });
  });

  it('bad values and a null read → invalid_value (values before the read)', async () => {
    vi.mocked(loadPlatformSettings).mockResolvedValue(null);
    await expect(save(input({ next: { ...NEXT, staffPollIntervalMs: 999 } }))).resolves.toEqual({ ok: false, code: 'invalid_value' });
    expect(loadPlatformSettings).not.toHaveBeenCalled();
  });

  it('a null read and a stale expected → error (the read result is checked before the compare)', async () => {
    vi.mocked(loadPlatformSettings).mockResolvedValue(null);
    await expect(save(input({ expected: { ...DEFAULTS, tvServedLingerS: 61 } }))).resolves.toEqual({ ok: false, code: 'error' });
    expect(consoleAdmin).not.toHaveBeenCalled();
  });
});

describe('savePlatformSettings: server answers (API §3 failure codes, row A17)', () => {
  for (const code of ['unauthorized', 'pin_change_required'] as const) {
    it(`${code} → redirect /console/access-changed`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
      const run = guard();
      await expect(run(input())).rejects.toMatchObject({ digest: expect.stringContaining(`;${ACCESS_CHANGED};`) });
      expect(redirect).toHaveBeenCalledTimes(1);
      expect(redirect).toHaveBeenCalledWith(ACCESS_CHANGED);
    });
  }

  for (const code of ['invalid_value', 'forbidden', 'idempotency_conflict', 'rate_limited', 'error'] as const) {
    it(`${code} from console-admin → returned as is, no redirect`, async () => {
      vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code } as never);
      const r = await save(input());
      expect(r).toMatchObject({ ok: false, code });
      expect(r).not.toHaveProperty('saved');
      expect(redirect).not.toHaveBeenCalled();
    });
  }

  it('nothing logged: no console output on success, refusal, settings_changed, server refusal or redirect', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const run = guard();
    await run(input());
    await run(input({ next: { ...NEXT, staffPollIntervalMs: 1 } }));
    await run(input({ idempotencyKey: 'k' }));
    vi.mocked(loadPlatformSettings).mockResolvedValueOnce({ ...NEXT });
    await run(input());
    vi.mocked(loadPlatformSettings).mockResolvedValueOnce(null);
    await run(input());
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'rate_limited' } as never);
    await run(input());
    vi.mocked(consoleAdmin).mockResolvedValue({ ok: false, code: 'unauthorized' } as never);
    await run(input()).catch(() => undefined);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

// =====================================================================================================================
// 11 B6 (spec AC-33 [B], E-15, D-59 amended, D-9 (a)): the action and the `platform.settings` body are unchanged; the
// Settings form no longer shows the linger and sends the stored value back in `next`, so console-admin receives the
// stored linger. Green on arrival (contract pin for the form change; no action change expected).
// =====================================================================================================================
describe('savePlatformSettings 11 B6: the stored linger reaches console-admin unchanged (D-59 amended)', () => {
  for (const linger of [0, 60, 600]) {
    it(`stored linger ${linger}, a staff-only form save (next carries the stored ${linger}) → body {idempotencyKey, 3000, 2000, ${linger}}, saved likewise`, async () => {
      const stored = { ...DEFAULTS, tvServedLingerS: linger };
      vi.mocked(loadPlatformSettings).mockResolvedValue({ ...stored });
      const next = { ...stored, staffPollIntervalMs: 3000 };
      const r = await save(input({ expected: { ...stored }, next }));
      expect(forwarded()).toEqual({ idempotencyKey: KEY, staffPollIntervalMs: 3000, tvPollIntervalMs: 2000, tvServedLingerS: linger });
      expect(r).toEqual({ ok: true, noop: false, saved: next });
    });
  }
});

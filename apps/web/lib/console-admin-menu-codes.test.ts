// 08-B step B7 (plan-08b B7; spec-08b.md API §2, §5 (Q-1 (a), DB9); Test strategy §3 B7 rows and §10 "vt actions /
// codes"). `consoleAdmin()` in `apps/web/lib/supabase-server.ts` keeps an answer's `code` when it is in `ERROR_CODES`
// (@wp/domain) **or** in `MENU_LOCAL_CODES` (`apps/web/lib/menu.ts`: `last_active_item`, `menu_full`); every other
// unknown code still becomes `error`. `ERROR_CODES` itself is unchanged (DB9; `errorCopy.test.ts` pins it).
// The real `consoleAdmin` runs: `@supabase/ssr` is mocked so the cookie session holds an access token, and `fetch` is
// stubbed with the console-admin answer (status and JSON body as API §2). No network.
// Red before B7's code: `last_active_item` and `menu_full` are mapped to `error` (assertion diff); the other cases are
// pins that are green on arrival (listed in the handoff).
// Test data: fixture-style UUIDs only; no phone, no PIN.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-for-tests';
});

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'e2e-access-token' } }, error: null })),
    },
  })),
}));

import { consoleAdmin } from '@/lib/supabase-server';

type Result = { ok: boolean; code?: string } & Record<string, unknown>;
// `menu.*` is not in `ConsoleAction` before B7; the call goes through a local type so this file type-checks today.
const call = consoleAdmin as unknown as (action: string, body: Record<string, unknown>) => Promise<Result>;

const KEY = '20000000-0000-4000-8000-0000000000c7';
const CENTER = '10000000-0000-4000-8000-0000000000a1';
const ITEM = '70000000-0000-4000-8000-0000000000a1';

let fetchMock: ReturnType<typeof vi.fn>;
function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('consoleAdmin keeps the two web-local menu codes (MENU_LOCAL_CODES, Q-1 (a))', () => {
  it('last_active_item (409, menu.deactivate) is kept, not mapped to error', async () => {
    answer(409, { ok: false, code: 'last_active_item', kind: 'tea_flavor' });
    const r = await call('menu.deactivate', { idempotencyKey: KEY, centerId: CENTER, itemId: ITEM });
    expect(r).toMatchObject({ ok: false, code: 'last_active_item' });
  });
  it('menu_full (409, menu.add) is kept, not mapped to error', async () => {
    answer(409, { ok: false, code: 'menu_full', kind: 'shake', limit: 50 });
    const r = await call('menu.add', { idempotencyKey: KEY, centerId: CENTER, kind: 'shake', label: 'E2E Mango' });
    expect(r).toMatchObject({ ok: false, code: 'menu_full' });
  });
});

describe('consoleAdmin keeps the menu answers already in ERROR_CODES (pins)', () => {
  for (const [code, status, action] of [
    ['no_change', 409, 'menu.rename'],
    ['state_changed', 409, 'menu.reorder'],
    ['name_taken', 409, 'menu.add'],
    ['invalid_name', 400, 'menu.rename'],
    ['center_inactive', 409, 'menu.reactivate'],
    ['forbidden', 403, 'menu.add'],
    ['not_found', 404, 'menu.deactivate'],
    ['invalid_request', 400, 'menu.reorder'],
    ['idempotency_conflict', 409, 'menu.add'],
    ['rate_limited', 429, 'menu.rename'],
  ] as const) {
    it(`${code} (${status}, ${action}) is kept`, async () => {
      answer(status, { ok: false, code });
      const r = await call(action, { idempotencyKey: KEY, centerId: CENTER });
      expect(r).toMatchObject({ ok: false, code });
    });
  }
});

// 08-B reviewer N-1 (plan.md "reviewer · 08-B B11"; spec-08b AC-B6 and API §2: `name_taken` 409 `{itemId}` of the
// clashing item; ux-08b §3d: the dialog shows the §3a duplicate copy for that item, active or inactive). The failure
// must carry the clashing item's id to the dialog; an id that is not a UUID is dropped (never shown, never trusted).
// Red before the N-1 fix: `consoleAdmin` copies only currentRole / membershipId / orderId / balance, so `itemId` is lost.
describe('name_taken keeps the clashing itemId (N-1; spec API §2, AC-B6)', () => {
  const CLASH = '70000000-0000-4000-8000-0000000000b6';
  for (const action of ['menu.add', 'menu.rename'] as const) {
    it(`${action}: name_taken with a UUID itemId → {ok:false, code:'name_taken', itemId}`, async () => {
      answer(409, { ok: false, code: 'name_taken', itemId: CLASH });
      const r = await call(action, { idempotencyKey: KEY, centerId: CENTER, itemId: ITEM, label: 'E2E Mango' });
      expect(r).toEqual({ ok: false, code: 'name_taken', itemId: CLASH });
    });
  }
  for (const bad of ['not-a-uuid', '', `${CLASH} `, `${CLASH}0`, 7, null, { id: CLASH }, [CLASH]] as const) {
    it(`a non-UUID itemId ${JSON.stringify(bad)} is dropped → {ok:false, code:'name_taken'}`, async () => {
      answer(409, { ok: false, code: 'name_taken', itemId: bad });
      const r = await call('menu.add', { idempotencyKey: KEY, centerId: CENTER, kind: 'tea_flavor', label: 'E2E Mango' });
      expect(r).toEqual({ ok: false, code: 'name_taken' });
    });
  }
  it('name_taken without itemId → {ok:false, code:"name_taken"} (no itemId key)', async () => {
    answer(409, { ok: false, code: 'name_taken' });
    const r = await call('menu.add', { idempotencyKey: KEY, centerId: CENTER, kind: 'tea_flavor', label: 'E2E Mango' });
    expect(r).toEqual({ ok: false, code: 'name_taken' });
  });
});

describe('every other unknown code still becomes error', () => {
  for (const code of ['e2e_unknown_code', 'menu_ful', 'last_active_items', 'MENU_FULL', 'Last_active_item', ' menu_full']) {
    it(`${JSON.stringify(code)} → error`, async () => {
      answer(409, { ok: false, code });
      const r = await call('menu.add', { idempotencyKey: KEY, centerId: CENTER, kind: 'shake', label: 'E2E Mango' });
      expect(r).toEqual({ ok: false, code: 'error' });
    });
  }
  it('a non-string code → error', async () => {
    answer(409, { ok: false, code: 50 });
    await expect(call('menu.add', { idempotencyKey: KEY })).resolves.toEqual({ ok: false, code: 'error' });
  });
  it('a non-JSON body → error', async () => {
    fetchMock.mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502 }));
    await expect(call('menu.add', { idempotencyKey: KEY })).resolves.toEqual({ ok: false, code: 'error' });
  });
});

describe('menu.* calls go to console-admin unchanged', () => {
  it('POST to /functions/v1/console-admin with the body plus the action name; an ok answer passes through', async () => {
    answer(200, { ok: true, itemId: ITEM, kind: 'tea_flavor', code: 'mint', label: 'Mint', sortOrder: 3, isActive: true });
    const body = { idempotencyKey: KEY, centerId: CENTER, kind: 'tea_flavor', label: 'Mint' };
    const r = await call('menu.add', body);
    expect(r).toMatchObject({ ok: true, itemId: ITEM });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toMatch(/\/functions\/v1\/console-admin$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ ...body, action: 'menu.add' });
  });
});

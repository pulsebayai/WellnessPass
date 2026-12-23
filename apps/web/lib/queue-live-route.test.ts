// 08-A A10 (spec API §1a, FR-3, NFR Security; AC-A2 (route half), AC-A5, AC-A6, AC-A7 row 6; Test strategy §3 rows
// A2, A5, A6, A7). `apps/web/app/console/queue/live/route.ts` → `GET /console/queue/live?center=<uuid>`:
// the 7 rows of the API §1a table, checked in order, first match answers, every refusal without rows:
//   1 `center` missing / not a UUID → 400 {ok:false, code:'invalid_request'}
//   2 getConsoleAccess() = null → 401 {ok:false, code:'unauthorized'}
//   3 getConsoleAccess() = access error (A-30) → 503 {ok:false, code:'error'}
//   4 center ∉ access.centers, or access.activeCenter null → 403 {ok:false, code:'center_unavailable'}
//   5 center ≠ access.activeCenter.id → 409 {ok:false, code:'center_changed', activeCenterName}
//   6 loadQueueMonitor(center) = null → 503 {ok:false, code:'error'}
//   7 otherwise → 200 {ok:true, centerId, centerName, ...MonitorSnapshot}
// Every answer: `Cache-Control: no-store`, `content-type: application/json`, no `access-control-*` header. Rows 1–5 never
// call the loader; the loader is only ever called with the named center (never the cookie's, D-30).
// Harness (`access-changed-route.test.ts`): `getConsoleAccess` and `loadQueueMonitor` mocked; the route is called
// with a NextRequest. Fixture-style ids and names only; no personal data.
// Red at the test commit: `apps/web/app/console/queue/live/route.ts` does not exist ("Cannot find module" from load()).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => {
    throw new Error('queue-live-route test: the route must not open its own Supabase client');
  }),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(),
  pinLogin: vi.fn(),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConsoleAccess: vi.fn(),
}));

vi.mock('@/lib/queue-monitor-query', () => ({ loadQueueMonitor: vi.fn() }));

import { getConsoleAccess } from '@/lib/access';
import { loadQueueMonitor } from '@/lib/queue-monitor-query';

// ---- local copy of the API §1 / §1a contract (never imported) ----
type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing' | 'ready'; queuedAt: string };
type MonitorSnapshot = {
  serviceDay: string;
  serverNow: string;
  timezone: string;
  tea: MonitorRow[];
  shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number; ready: number }; shake: { queued: number; preparing: number; ready: number } };
  context: { teaServed: number; shakeLocked: number };
};
type RouteModule = { GET(req: Request): Promise<Response> };
const ROUTE_MODULE: string = '@/app/console/queue/live/route';
const load = async () => (await import(/* @vite-ignore */ ROUTE_MODULE)) as RouteModule;

// ---- fixtures ----
const ORIGIN = 'http://localhost:3000';
const A = { id: '10000000-0000-4000-8000-0000000000a1', name: 'E2E Center', slug: 'e2e-center' };
const B = { id: '10000000-0000-4000-8000-0000000000b2', name: 'E2E Center B', slug: 'e2e-center-b' };
const C = { id: '10000000-0000-4000-8000-0000000000c3', name: 'E2E Tmp Center', slug: 'e2e-tmp-x' };
type Center = typeof A;

const SNAPSHOT: MonitorSnapshot = {
  serviceDay: '2026-12-16',
  serverNow: '2026-12-16T05:12:00.000Z',
  timezone: 'Asia/Kolkata',
  tea: [
    { tokenNo: 15, visitKind: 'guest', kind: 'tea', state: 'queued', queuedAt: '2026-12-16T05:00:00.123456+00:00' },
    { tokenNo: 12, visitKind: 'member', kind: 'tea', state: 'preparing', queuedAt: '2026-12-16T05:01:00+00:00' },
    // 11 E-13 (A9): a ready row passes through the route unchanged (route and client in one deploy)
    { tokenNo: 14, visitKind: 'member', kind: 'tea', state: 'ready', queuedAt: '2026-12-16T05:02:00+00:00' },
  ],
  shake: [{ tokenNo: 10, visitKind: 'member', kind: 'shake', state: 'queued', queuedAt: '2026-12-16T05:05:00+00:00' }],
  open: { tea: { queued: 1, preparing: 1, ready: 1 }, shake: { queued: 1, preparing: 0, ready: 0 } },
  context: { teaServed: 1, shakeLocked: 2 },
};
const SNAPSHOT_KEYS = ['context', 'open', 'serverNow', 'serviceDay', 'shake', 'tea', 'timezone'];

function admitted(o: { role?: 'center_admin' | 'platform_admin'; centers?: Center[]; active?: Center | null } = {}) {
  const centers = o.centers ?? [A];
  return {
    userId: '00000000-0000-4000-8000-000000000003',
    displayName: 'E2E Admin',
    role: o.role ?? 'center_admin',
    centers,
    activeCenter: o.active === undefined ? (centers[0] ?? null) : o.active,
    staleCenter: false,
  };
}

const req = (search: string) => new NextRequest(new URL(`/console/queue/live${search}`, ORIGIN));
const forCenter = (id: string) => req(`?center=${encodeURIComponent(id)}`);

async function bodyOf(res: Response): Promise<unknown> {
  const text = await res.text();
  return JSON.parse(text) as unknown;
}

/** Every answer: no-store, JSON, no CORS header. */
function expectHeaders(res: Response, what: string) {
  expect(res.headers.get('cache-control'), `${what}: Cache-Control`).toBe('no-store');
  expect(res.headers.get('content-type') ?? '', `${what}: content-type`).toMatch(/^application\/json\b/);
  const cors = [...res.headers.keys()].filter((k) => k.toLowerCase().startsWith('access-control-'));
  expect(cors, `${what}: no access-control-* header`).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getConsoleAccess).mockResolvedValue(admitted() as never);
  vi.mocked(loadQueueMonitor).mockResolvedValue(structuredClone(SNAPSHOT) as never);
});

describe('GET /console/queue/live — row 1: center missing or not a UUID → 400 invalid_request', () => {
  const BAD: Array<[string, string]> = [
    ['no query', ''],
    ['center missing', '?centre=10000000-0000-4000-8000-0000000000a1'],
    ['center empty', '?center='],
    ['not a UUID', '?center=e2e-center'],
    ['UUID with a trailing character', `?center=${A.id}x`],
    ['UUID with a leading space', `?center=%20${A.id}`],
    ['UUID without dashes', `?center=${A.id.replace(/-/g, '')}`],
    ['UUID inside a longer value', `?center=${A.id},${B.id}`],
    ['35 characters (one hex digit short)', `?center=${A.id.slice(0, -1)}`],
    ['non-hex characters in UUID shape', '?center=1000000g-0000-4000-8000-0000000000a1'],
  ];
  for (const [what, search] of BAD) {
    it(`${what} → 400 {ok:false, code:'invalid_request'}, loader not called`, async () => {
      const { GET } = await load();
      const res = await GET(req(search));
      expect(res.status).toBe(400);
      expect(await bodyOf(res)).toEqual({ ok: false, code: 'invalid_request' });
      expectHeaders(res, what);
      expect(loadQueueMonitor).not.toHaveBeenCalled();
    });
  }

  it('row 1 is checked first: a bad center answers 400 even when admission would answer 401 or 503', async () => {
    const { GET } = await load();
    vi.mocked(getConsoleAccess).mockResolvedValue(null);
    const r1 = await GET(req('?center=nope'));
    expect(r1.status, 'signed out + bad center').toBe(400);
    expect(await bodyOf(r1)).toEqual({ ok: false, code: 'invalid_request' });
    vi.mocked(getConsoleAccess).mockResolvedValue({ error: 'unavailable' } as never);
    const r2 = await GET(req(''));
    expect(r2.status, 'access error + missing center').toBe(400);
    expect(await bodyOf(r2)).toEqual({ ok: false, code: 'invalid_request' });
    expect(loadQueueMonitor).not.toHaveBeenCalled();
  });
});

describe('GET /console/queue/live — rows 2–3: admission', () => {
  it('row 2: getConsoleAccess() = null → 401 {ok:false, code:"unauthorized"}, no rows, loader not called', async () => {
    const { GET } = await load();
    vi.mocked(getConsoleAccess).mockResolvedValue(null);
    const res = await GET(forCenter(A.id));
    expect(res.status).toBe(401);
    expect(await bodyOf(res)).toEqual({ ok: false, code: 'unauthorized' });
    expectHeaders(res, 'row 2');
    expect(loadQueueMonitor).not.toHaveBeenCalled();
  });

  it('row 3: access error (A-30, transient) → 503 {ok:false, code:"error"}, never 401, loader not called', async () => {
    const { GET } = await load();
    vi.mocked(getConsoleAccess).mockResolvedValue({ error: 'unavailable' } as never);
    const res = await GET(forCenter(A.id));
    expect(res.status).toBe(503);
    expect(await bodyOf(res)).toEqual({ ok: false, code: 'error' });
    expectHeaders(res, 'row 3');
    expect(loadQueueMonitor).not.toHaveBeenCalled();
  });
});

describe('GET /console/queue/live — row 4: center not eligible → 403 center_unavailable (one answer, no oracle)', () => {
  const CASES: Array<{ what: string; access: ReturnType<typeof admitted>; center: string }> = [
    { what: "CA of A names B (another center's id)", access: admitted({ centers: [A] }), center: B.id },
    { what: 'CA of A names a center id that exists nowhere', access: admitted({ centers: [A] }), center: '10000000-0000-4000-8000-0000000000ff' },
    { what: 'PA names a center outside access.centers (deactivated)', access: admitted({ role: 'platform_admin', centers: [A, B] }), center: C.id },
    { what: 'activeCenter null (PA with no active center)', access: admitted({ role: 'platform_admin', centers: [], active: null }), center: A.id },
    { what: 'activeCenter null even though the center is listed', access: admitted({ centers: [A], active: null }), center: A.id },
  ];
  for (const c of CASES) {
    it(`${c.what} → 403 {ok:false, code:'center_unavailable'}, loader not called`, async () => {
      const { GET } = await load();
      vi.mocked(getConsoleAccess).mockResolvedValue(c.access as never);
      const res = await GET(forCenter(c.center));
      expect(res.status).toBe(403);
      expect(await bodyOf(res)).toEqual({ ok: false, code: 'center_unavailable' });
      expectHeaders(res, c.what);
      expect(loadQueueMonitor).not.toHaveBeenCalled();
    });
  }
});

describe('GET /console/queue/live — row 5: eligible but not the active center → 409 center_changed (D-30)', () => {
  it('PA rendered for A, active center now B → 409 {ok:false, code:"center_changed", activeCenterName:"E2E Center B"}; loader never called (not for A, not for B)', async () => {
    const { GET } = await load();
    vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [A, B], active: B }) as never);
    const res = await GET(forCenter(A.id));
    expect(res.status).toBe(409);
    expect(await bodyOf(res)).toEqual({ ok: false, code: 'center_changed', activeCenterName: 'E2E Center B' });
    expectHeaders(res, 'row 5');
    expect(loadQueueMonitor).not.toHaveBeenCalled();
  });

  it('CA of A and C, active center C, request names A → 409 naming C; no rows in the body', async () => {
    const { GET } = await load();
    vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ centers: [A, C], active: C }) as never);
    const res = await GET(forCenter(A.id));
    expect(res.status).toBe(409);
    const body = (await bodyOf(res)) as Record<string, unknown>;
    expect(body).toEqual({ ok: false, code: 'center_changed', activeCenterName: 'E2E Tmp Center' });
    for (const k of ['tea', 'shake', 'open', 'context', 'centerId']) expect(body, `no ${k}`).not.toHaveProperty(k);
    expect(loadQueueMonitor).not.toHaveBeenCalled();
  });
});

describe('GET /console/queue/live — row 6: loader null → 503 error', () => {
  it('loadQueueMonitor(center) = null (read error, timeout, unreadable timezone) → 503 {ok:false, code:"error"}', async () => {
    const { GET } = await load();
    vi.mocked(loadQueueMonitor).mockResolvedValue(null);
    const res = await GET(forCenter(A.id));
    expect(res.status).toBe(503);
    expect(await bodyOf(res)).toEqual({ ok: false, code: 'error' });
    expectHeaders(res, 'row 6');
    expect(loadQueueMonitor).toHaveBeenCalledTimes(1);
    expect(loadQueueMonitor).toHaveBeenCalledWith(A.id);
  });
});

describe('GET /console/queue/live — row 7: 200 snapshot', () => {
  it('CA of A names A → 200 {ok:true, centerId, centerName, ...snapshot}; loader called once with exactly A', async () => {
    const { GET } = await load();
    const res = await GET(forCenter(A.id));
    expect(res.status).toBe(200);
    expectHeaders(res, 'row 7');
    expect(await bodyOf(res)).toEqual({ ok: true, centerId: A.id, centerName: A.name, ...SNAPSHOT });
    expect(loadQueueMonitor).toHaveBeenCalledTimes(1);
    expect(vi.mocked(loadQueueMonitor).mock.calls[0]).toEqual([A.id]);
  });

  it('AC-A2: the 200 body key set is exactly ok, centerId, centerName + the snapshot keys; the only UUID in it is the center id', async () => {
    const { GET } = await load();
    const res = await GET(forCenter(A.id));
    const text = await res.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['centerId', 'centerName', 'ok', ...SNAPSHOT_KEYS].sort());
    for (const r of [...(body.tea as unknown[]), ...(body.shake as unknown[])]) {
      expect(Object.keys(r as object).sort(), 'row keys').toEqual(['kind', 'queuedAt', 'state', 'tokenNo', 'visitKind']);
    }
    const uuids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
    expect(new Set(uuids), 'only the named center id').toEqual(new Set([A.id]));
  });

  it('PA with active center B names B → 200 for B (any active center they pick); loader called with B', async () => {
    const { GET } = await load();
    vi.mocked(getConsoleAccess).mockResolvedValue(admitted({ role: 'platform_admin', centers: [A, B], active: B }) as never);
    const res = await GET(forCenter(B.id));
    expect(res.status).toBe(200);
    expect(await bodyOf(res)).toEqual({ ok: true, centerId: B.id, centerName: B.name, ...SNAPSHOT });
    expect(vi.mocked(loadQueueMonitor).mock.calls).toEqual([[B.id]]);
  });

  it('architect ruling 23: an upper-case UUID passes row 1 (case-insensitive) and matches no eligible id → exactly 403 center_unavailable, loader not called', async () => {
    const { GET } = await load();
    for (const id of [A.id.toUpperCase(), '10000000-0000-4000-8000-0000000000FF']) {
      vi.clearAllMocks();
      vi.mocked(getConsoleAccess).mockResolvedValue(admitted() as never);
      const res = await GET(forCenter(id));
      expect(res.status, id).toBe(403);
      expect(await bodyOf(res)).toEqual({ ok: false, code: 'center_unavailable' });
      expectHeaders(res, `upper-case ${id}`);
      expect(loadQueueMonitor).not.toHaveBeenCalled();
    }
  });
});

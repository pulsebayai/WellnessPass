// 12 S5 (batch W-LIB; plan S5 interfaces; spec API §3, rulings C-3/C-4, Test strategy §6; ux.md §0 2, §2a 6).
// `apps/web/lib/platform-admins-query.ts` → `loadPlatformAdmins(supabase, viewerId)` →
//   {ok:true, rows: PlatformAdminRow[]} | {ok:false}
// with the viewer's own server client (RLS), three reads:
//   role_assignments: id, user_id, created_at, created_by where role = 'platform_admin' and revoked_at is null,
//     order created_at, id (oldest first, C-3);
//   profiles: id, display_name, phone_e164 for the user ids ∪ non-null created_by;
//   auth_pins: user_id, must_change_pin for the user ids.
// Row: {assignmentId, userId, name, maskedPhone (maskPhoneIN, server side), mustChangePin, since (created_at),
//   addedBy: {kind:'initial'} (created_by null) | {kind:'name', name} | {kind:'former'} (name not readable), isSelf}.
// Any read error, a rejected or throwing request, or 0 assignment rows → {ok:false} (C-4). No full phone leaves.
// The client is a fake PostgREST builder passed in (no network). Phones are +91 90000 0xxxx/5xxxx test numbers; ids
// are chosen with no 10-digit run, so the "no 10-digit run in the result" check is meaningful.
// Loading (06 W1 rule): non-literal specifier + local type; each test fails alone with
// "Cannot find module '@/lib/platform-admins-query'" from `load()` until the builder's pass.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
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

type AddedBy = { kind: 'initial' } | { kind: 'name'; name: string } | { kind: 'former' };
type PlatformAdminRow = {
  assignmentId: string;
  userId: string;
  name: string;
  maskedPhone: string;
  mustChangePin: boolean;
  since: string;
  addedBy: AddedBy;
  isSelf: boolean;
};
type Result = { ok: true; rows: PlatformAdminRow[] } | { ok: false };
type QueryModule = { loadPlatformAdmins(supabase: unknown, viewerId: string): Promise<Result> };
const QUERY_MODULE: string = '@/lib/platform-admins-query';
const load = async () => (await import(/* @vite-ignore */ QUERY_MODULE)) as QueryModule;

// ---- fake PostgREST client, replies keyed by table (the two follow-up reads may run in either order) ----
type Call = { method: string; args: unknown[] };
type Reply = { data: unknown; error: { message: string } | null } | 'reject' | 'throw';
let requests: { table: string; calls: Call[] }[] = [];

function fakeClient(replies: Partial<Record<string, Reply>>) {
  requests = [];
  return {
    from(table: string) {
      const reply = replies[table];
      if (reply === 'throw') throw new Error('builder failed');
      const req = { table, calls: [] as Call[] };
      requests.push(req);
      const builder: Record<string, unknown> = {};
      for (const method of [
        'select', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'or', 'filter', 'match',
        'order', 'limit', 'range', 'abortSignal', 'maybeSingle', 'single', 'returns',
      ]) {
        builder[method] = (...args: unknown[]) => {
          req.calls.push({ method, args });
          return builder;
        };
      }
      builder.then = (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => {
        if (!reply) return Promise.reject(new Error(`unexpected request (${table})`)).then(resolve, reject);
        if (reply === 'reject') return Promise.reject(new Error('fetch failed')).then(resolve, reject);
        return Promise.resolve(reply).then(resolve, reject);
      };
      return builder;
    },
    rpc() {
      throw new Error('no rpc expected');
    },
  };
}
const ok = (data: unknown): Reply => ({ data, error: null });
const fail: Reply = { data: null, error: { message: 'permission denied' } };

// ids with letters spread through every group: no run of 10+ digits anywhere
const uid = (n: number) => `a${n}b0c0d0-e0f0-4a0b-8c0d-e0f0a0b0c0d${n}`;
const aid = (n: number) => `f${n}e0d0c0-b0a0-4f0e-9d0c-b0a0f0e0d0c${n}`;

const VIEWER = uid(1); // fixture-style platform admin
const OTHER = uid(2); // a throwaway platform admin added by the viewer
const THIRD = uid(3); // added by someone whose name no longer resolves
const GONE = uid(9); // adder with no readable profile

const ASSIGNMENTS = [
  { id: aid(1), user_id: VIEWER, created_at: '2026-12-01T04:30:00+00:00', created_by: null },
  { id: aid(2), user_id: OTHER, created_at: '2026-12-21T05:00:00+00:00', created_by: VIEWER },
  { id: aid(3), user_id: THIRD, created_at: '2026-12-22T06:15:00+00:00', created_by: GONE },
];
const PROFILES = [
  { id: VIEWER, display_name: 'E2E Platform Admin', phone_e164: '+919000000004' },
  { id: OTHER, display_name: 'E2E Tmp PA 1', phone_e164: '+919000051001' },
  { id: THIRD, display_name: 'E2E Tmp PA 2', phone_e164: '+919000051002' },
];
const PINS = [
  { user_id: VIEWER, must_change_pin: false },
  { user_id: OTHER, must_change_pin: true },
  { user_id: THIRD, must_change_pin: false },
];
const HAPPY = { role_assignments: ok(ASSIGNMENTS), profiles: ok(PROFILES), auth_pins: ok(PINS) };

const EXPECTED: PlatformAdminRow[] = [
  {
    assignmentId: aid(1),
    userId: VIEWER,
    name: 'E2E Platform Admin',
    maskedPhone: '+91 •••••• 0004',
    mustChangePin: false,
    since: '2026-12-01T04:30:00+00:00',
    addedBy: { kind: 'initial' },
    isSelf: true,
  },
  {
    assignmentId: aid(2),
    userId: OTHER,
    name: 'E2E Tmp PA 1',
    maskedPhone: '+91 •••••• 1001',
    mustChangePin: true,
    since: '2026-12-21T05:00:00+00:00',
    addedBy: { kind: 'name', name: 'E2E Platform Admin' },
    isSelf: false,
  },
  {
    assignmentId: aid(3),
    userId: THIRD,
    name: 'E2E Tmp PA 2',
    maskedPhone: '+91 •••••• 1002',
    mustChangePin: false,
    since: '2026-12-22T06:15:00+00:00',
    addedBy: { kind: 'former' },
    isSelf: false,
  },
];

/** Cycle-safe serialisation (test pitfall: never bare JSON.stringify of a tree). */
function serialise(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v !== null && typeof v === 'object') {
      if (seen.has(v)) return '[cycle]';
      seen.add(v);
    }
    return v;
  });
}
const cols = (calls: Call[]) =>
  calls
    .filter((c) => c.method === 'select')
    .flatMap((c) => String(c.args[0]).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
const req = (table: string) => {
  const r = requests.filter((x) => x.table === table);
  expect(r, `exactly one request to ${table}`).toHaveLength(1);
  return r[0]!;
};

beforeEach(() => {
  requests = [];
});

describe('loadPlatformAdmins: the three reads (spec API §3)', () => {
  it('exactly three requests: role_assignments first, then profiles and auth_pins (once each); no rpc', async () => {
    const { loadPlatformAdmins } = await load();
    await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    expect(requests).toHaveLength(3);
    expect(requests[0]!.table).toBe('role_assignments');
    expect(requests.map((r) => r.table).sort()).toEqual(['auth_pins', 'profiles', 'role_assignments']);
  });

  it("role_assignments: id, user_id, created_at, created_by; role = 'platform_admin'; revoked_at is null; order created_at, then id, ascending", async () => {
    const { loadPlatformAdmins } = await load();
    await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    const r = req('role_assignments');
    expect(new Set(cols(r.calls))).toEqual(new Set(['id', 'user_id', 'created_at', 'created_by']));
    expect(r.calls).toContainEqual({ method: 'eq', args: ['role', 'platform_admin'] });
    const revokedNull = r.calls.some(
      (c) =>
        (c.method === 'is' && c.args[0] === 'revoked_at' && c.args[1] === null) ||
        (c.method === 'filter' && c.args[0] === 'revoked_at' && c.args[1] === 'is' && c.args[2] === null),
    );
    expect(revokedNull, 'revoked_at is null filter').toBe(true);
    const orders = r.calls.filter((c) => c.method === 'order');
    expect(orders.map((c) => c.args[0])).toEqual(['created_at', 'id']);
    for (const o of orders) {
      const opts = o.args[1] as { ascending?: boolean } | undefined;
      expect(opts?.ascending ?? true, `order(${String(o.args[0])}) ascending`).toBe(true);
    }
    expect(r.calls.some((c) => c.method === 'limit' || c.method === 'range'), 'no row cap').toBe(false);
  });

  it('profiles: id, display_name, phone_e164 for the user ids ∪ non-null created_by (no null id requested)', async () => {
    const { loadPlatformAdmins } = await load();
    await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    const r = req('profiles');
    expect(new Set(cols(r.calls))).toEqual(new Set(['id', 'display_name', 'phone_e164']));
    const ins = r.calls.filter((c) => c.method === 'in');
    expect(ins).toHaveLength(1);
    expect(ins[0]!.args[0]).toBe('id');
    expect(new Set(ins[0]!.args[1] as unknown[])).toEqual(new Set([VIEWER, OTHER, THIRD, GONE]));
    expect(ins[0]!.args[1] as unknown[]).not.toContain(null);
  });

  it('auth_pins: user_id, must_change_pin for the user ids', async () => {
    const { loadPlatformAdmins } = await load();
    await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    const r = req('auth_pins');
    expect(new Set(cols(r.calls))).toEqual(new Set(['user_id', 'must_change_pin']));
    const ins = r.calls.filter((c) => c.method === 'in');
    expect(ins).toHaveLength(1);
    expect(ins[0]!.args[0]).toBe('user_id');
    expect(new Set(ins[0]!.args[1] as unknown[])).toEqual(new Set([VIEWER, OTHER, THIRD]));
  });
});

describe('loadPlatformAdmins: rows', () => {
  it('maps every assignment to the exact row shape, in the order read (created_at, id; C-3)', async () => {
    const { loadPlatformAdmins } = await load();
    const out = await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    expect(out).toEqual({ ok: true, rows: EXPECTED });
    if (!out.ok) return;
    for (const row of out.rows) {
      expect(Object.keys(row).sort()).toEqual(
        ['addedBy', 'assignmentId', 'isSelf', 'maskedPhone', 'mustChangePin', 'name', 'since', 'userId'],
      );
    }
  });

  it('addedBy: created_by null → initial; readable adder → its display name; unreadable adder → former', async () => {
    const { loadPlatformAdmins } = await load();
    const out = await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.rows.map((r) => r.addedBy)).toEqual([
      { kind: 'initial' },
      { kind: 'name', name: 'E2E Platform Admin' },
      { kind: 'former' },
    ]);
  });

  it('isSelf is true only for the viewer', async () => {
    const { loadPlatformAdmins } = await load();
    const asOther = await loadPlatformAdmins(fakeClient(HAPPY), OTHER);
    expect(asOther.ok).toBe(true);
    if (!asOther.ok) return;
    expect(asOther.rows.map((r) => r.isSelf)).toEqual([false, true, false]);
  });

  it('phones are masked on the server: no phone_e164 key, no full number, no 10-digit run anywhere in the result (D-27)', async () => {
    const { loadPlatformAdmins } = await load();
    const out = await loadPlatformAdmins(fakeClient(HAPPY), VIEWER);
    const text = serialise(out);
    expect(text).not.toContain('phone_e164');
    expect(text).not.toContain('phoneE164');
    for (const p of PROFILES) {
      expect(text).not.toContain(p.phone_e164);
      expect(text).not.toContain(p.phone_e164.slice(3));
    }
    expect(/\d{10}/.test(text), text).toBe(false);
  });
});

describe('loadPlatformAdmins: failures → {ok:false} (C-4)', () => {
  it('0 assignment rows → {ok:false} (an admitted platform admin always reads their own row)', async () => {
    const { loadPlatformAdmins } = await load();
    expect(await loadPlatformAdmins(fakeClient({ ...HAPPY, role_assignments: ok([]) }), VIEWER)).toEqual({ ok: false });
  });

  it('null data on role_assignments → {ok:false}', async () => {
    const { loadPlatformAdmins } = await load();
    expect(await loadPlatformAdmins(fakeClient({ ...HAPPY, role_assignments: ok(null) }), VIEWER)).toEqual({ ok: false });
  });

  for (const table of ['role_assignments', 'profiles', 'auth_pins'] as const) {
    it(`${table} returns an error → {ok:false}`, async () => {
      const { loadPlatformAdmins } = await load();
      expect(await loadPlatformAdmins(fakeClient({ ...HAPPY, [table]: fail }), VIEWER)).toEqual({ ok: false });
    });

    it(`${table} request rejects → {ok:false} (no throw)`, async () => {
      const { loadPlatformAdmins } = await load();
      expect(await loadPlatformAdmins(fakeClient({ ...HAPPY, [table]: 'reject' }), VIEWER)).toEqual({ ok: false });
    });

    it(`${table} builder throws → {ok:false} (no throw)`, async () => {
      const { loadPlatformAdmins } = await load();
      expect(await loadPlatformAdmins(fakeClient({ ...HAPPY, [table]: 'throw' }), VIEWER)).toEqual({ ok: false });
    });
  }

  it('a failure result carries nothing but ok:false (no rows, names or phones)', async () => {
    const { loadPlatformAdmins } = await load();
    const out = await loadPlatformAdmins(fakeClient({ ...HAPPY, auth_pins: fail }), VIEWER);
    expect(Object.keys(out)).toEqual(['ok']);
  });
});

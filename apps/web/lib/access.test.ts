// 02 step 11 (AC-24 admission, P-3 signatures, P-11 own-profile filter): web console access library.
// The Supabase clients are fakes over one in-memory "world" that behaves like PostgREST under RLS:
// - `profiles` returns every profile RLS lets the caller see (own + managed, step 6 `profiles_select_managed`),
//   so an own-profile read without `.eq('id', <own id>)` gets 2 rows and `maybeSingle()` errors (P-11);
// - `my_role_assignments` returns the caller's rows as the view would (inactive centers already dropped);
// - `centers` returns active and inactive rows (a platform admin sees all; admission uses active ones only);
// - a pending-PIN caller reads 0 rows everywhere (AC-16 gate), while GoTrue still knows the user;
// - filtering on a column the relation does not have is a 42703 error, as in PostgREST.
// Fixture names only (docs/test-data.md); ids are synthetic.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleCenter, RoleAssignmentRow } from '@wp/domain';

type Row = Record<string, unknown>;
type Filter = { op: 'eq' | 'neq' | 'is' | 'in'; col: string; val: unknown };
type QueryLog = { client: 'token' | 'server'; table: string; filters: Filter[] };

const CA_ID = '00000000-0000-4000-8000-000000000003';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const PA_ID = '00000000-0000-4000-8000-000000000004';

const CENTER: ConsoleCenter = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const CENTER_B: ConsoleCenter = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };
const INACTIVE: ConsoleCenter = { id: '10000000-0000-4000-8000-00000000000c', name: 'E2E Tmp 1', slug: 'e2e-tmp-1-1' };

const COLUMNS: Record<string, string[]> = {
  profiles: ['id', 'display_name', 'phone_e164', 'created_at'],
  my_role_assignments: ['id', 'role', 'center_id', 'center_name', 'center_slug', 'center_location', 'center_timezone'],
  centers: ['id', 'name', 'slug', 'location', 'timezone', 'is_active', 'created_at', 'deactivated_at'],
};

const centerRow = (c: ConsoleCenter, isActive: boolean): Row => ({
  ...c,
  location: null,
  timezone: 'Asia/Kolkata',
  is_active: isActive,
  created_at: '2026-11-30T00:00:00Z',
  deactivated_at: isActive ? null : '2026-11-30T01:00:00Z',
});

const assignment = (role: RoleAssignmentRow['role'], c: ConsoleCenter | null, id: string): RoleAssignmentRow => ({
  id,
  role,
  center_id: c?.id ?? null,
  center_name: c?.name ?? null,
  center_slug: c?.slug ?? null,
  center_location: null,
  center_timezone: c ? 'Asia/Kolkata' : null,
});

/** Unsigned JWT-shaped token whose `sub` is the user (enough for a local decode; GoTrue is faked below). */
function tokenFor(userId: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: userId, role: 'authenticated', exp: 4102444800 })}.sig`;
}

const world = {
  userId: CA_ID as string | null,
  pending: false,
  tables: {} as Record<string, Row[]>,
  log: [] as QueryLog[],
};

function setPersona(userId: string, assignments: RoleAssignmentRow[]) {
  world.userId = userId;
  world.tables.my_role_assignments = assignments;
}

class FakeQuery implements PromiseLike<{ data: unknown; error: unknown }> {
  private cols = '*';
  private filters: Filter[] = [];
  private orderBy: { col: string; ascending: boolean } | null = null;
  private max: number | null = null;
  private mode: 'many' | 'maybe' | 'single' = 'many';

  constructor(private client: 'token' | 'server', private table: string) {}

  select(cols = '*') { this.cols = cols; return this; }
  eq(col: string, val: unknown) { this.filters.push({ op: 'eq', col, val }); return this; }
  neq(col: string, val: unknown) { this.filters.push({ op: 'neq', col, val }); return this; }
  is(col: string, val: unknown) { this.filters.push({ op: 'is', col, val }); return this; }
  in(col: string, val: unknown[]) { this.filters.push({ op: 'in', col, val }); return this; }
  match(obj: Row) { for (const [col, val] of Object.entries(obj)) this.eq(col, val); return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.orderBy = { col, ascending: opts?.ascending ?? true }; return this; }
  limit(n: number) { this.max = n; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  single() { this.mode = 'single'; return this; }

  then<A = { data: unknown; error: unknown }, B = never>(
    ok?: ((v: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null,
    fail?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(ok, fail);
  }

  private run(): { data: unknown; error: unknown } {
    world.log.push({ client: this.client, table: this.table, filters: [...this.filters] });
    const known = COLUMNS[this.table];
    if (!known) return { data: null, error: { code: '42P01', message: `relation "${this.table}" does not exist` } };
    for (const f of this.filters) {
      if (!known.includes(f.col)) return { data: null, error: { code: '42703', message: `column ${this.table}.${f.col} does not exist` } };
    }
    let rows = world.userId === null || world.pending ? [] : [...(world.tables[this.table] ?? [])];
    for (const f of this.filters) {
      rows = rows.filter((r) => {
        const v = r[f.col];
        if (f.op === 'eq') return String(v) === String(f.val);
        if (f.op === 'neq') return String(v) !== String(f.val);
        if (f.op === 'is') return v === f.val;
        return (f.val as unknown[]).map(String).includes(String(v));
      });
    }
    if (this.orderBy) {
      const { col, ascending } = this.orderBy;
      rows.sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (ascending ? 1 : -1));
    }
    if (this.max !== null) rows = rows.slice(0, this.max);
    const cols = this.cols.split(',').map((c) => c.trim()).filter(Boolean);
    if (!cols.includes('*') && !cols.some((c) => c.includes('(') || c.includes(':'))) {
      rows = rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
    }
    if (this.mode === 'many') return { data: rows, error: null };
    if (rows.length > 1) {
      return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
    }
    if (rows.length === 0) {
      return this.mode === 'maybe'
        ? { data: null, error: null }
        : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
    }
    return { data: rows[0], error: null };
  }
}

function fakeClient(kind: 'token' | 'server', token?: string) {
  const userFor = (jwt?: string) => {
    if (world.userId === null) return null;
    if (kind === 'token' && jwt !== undefined && jwt !== token) return null;
    return { id: world.userId, aud: 'authenticated', role: 'authenticated' };
  };
  return {
    from: (table: string) => new FakeQuery(kind, table),
    auth: {
      getUser: vi.fn(async (jwt?: string) => {
        const user = userFor(jwt);
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { name: 'AuthApiError', message: 'invalid JWT', status: 401 } };
      }),
      getClaims: vi.fn(async (jwt?: string) => {
        const user = userFor(jwt);
        return user ? { data: { claims: { sub: user.id, role: 'authenticated' } }, error: null } : { data: null, error: { message: 'invalid JWT' } };
      }),
      getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      setSession: vi.fn(async () => ({ data: { session: null, user: null }, error: null })),
      signOut: vi.fn(async () => ({ error: null })),
    },
  };
}

// --- module mocks -------------------------------------------------------------------------------
const jar = new Map<string, string>();
const cookieStore = {
  get: vi.fn((name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined)),
  getAll: vi.fn(() => [...jar].map(([name, value]) => ({ name, value }))),
  has: vi.fn((name: string) => jar.has(name)),
  set: vi.fn(),
  delete: vi.fn(),
};

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => cookieStore),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  }),
}));

// React `cache()` memoises per server request; outside a request it must not leak results between tests.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <T>(fn: T) => fn,
}));

vi.mock('./supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseWithToken: vi.fn((token: string) => fakeClient('token', token)),
  supabaseServer: vi.fn(async () => fakeClient('server')),
  pinLogin: vi.fn(),
}));

import { supabaseServer, supabaseWithToken } from './supabase-server';
import { getConsoleAccess, probeAccess } from './access';

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  world.userId = CA_ID;
  world.pending = false;
  world.log = [];
  world.tables = {
    // RLS for a center admin / platform admin shows their own profile AND the profiles they manage.
    profiles: [
      { id: CA_ID, display_name: 'E2E Admin', phone_e164: '+919000000003', created_at: '2026-11-30T00:00:00Z' },
      { id: OTHER_ID, display_name: 'E2E Staff', phone_e164: '+919000000002', created_at: '2026-11-30T00:00:00Z' },
      { id: PA_ID, display_name: 'E2E Platform Admin', phone_e164: '+919000000004', created_at: '2026-11-30T00:00:00Z' },
    ],
    my_role_assignments: [],
    centers: [centerRow(CENTER_B, true), centerRow(INACTIVE, false), centerRow(CENTER, true)],
  };
});

const cookieWrites = () => cookieStore.set.mock.calls.length + cookieStore.delete.mock.calls.length;

describe('probeAccess (AC-24, P-3)', () => {
  it('probeAccess: PA → admitted, centers = active centers by name', async () => {
    setPersona(PA_ID, [assignment('platform_admin', null, 'ra-pa')]);
    const result = await probeAccess(tokenFor(PA_ID));
    expect(result).toEqual({ admitted: true, role: 'platform_admin', centers: [CENTER, CENTER_B] });
    expect(supabaseWithToken).toHaveBeenCalledWith(tokenFor(PA_ID));
  });

  it('CA at active center → admitted with that center', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    expect(await probeAccess(tokenFor(CA_ID))).toEqual({ admitted: true, role: 'center_admin', centers: [CENTER] });
  });

  it('CA only at an inactive center (view returns no row) → not admitted', async () => {
    // The view drops the inactive center's row; the `centers` table still lists the inactive center.
    setPersona(CA_ID, []);
    expect(await probeAccess(tokenFor(CA_ID))).toEqual({ admitted: false });
  });

  it('staff / member → not admitted', async () => {
    setPersona(OTHER_ID, [assignment('staff', CENTER, 'ra-staff')]);
    expect(await probeAccess(tokenFor(OTHER_ID))).toEqual({ admitted: false });

    setPersona('00000000-0000-4000-8000-000000000001', []);
    expect(await probeAccess(tokenFor('00000000-0000-4000-8000-000000000001'))).toEqual({ admitted: false });
  });

  it('pending PIN (every read 0 rows) → not admitted', async () => {
    // A center admin whose PIN was reset: the role row still exists, but the AC-16 gate hides every row.
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    world.pending = true;
    expect(await probeAccess(tokenFor(CA_ID))).toEqual({ admitted: false });
  });

  it('probeAccess never sets a cookie', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    jar.set('wp_active_center', CENTER_B.id);
    await probeAccess(tokenFor(CA_ID));
    setPersona(OTHER_ID, [assignment('staff', CENTER, 'ra-staff')]);
    await probeAccess(tokenFor(OTHER_ID));
    expect(cookieWrites()).toBe(0);
    // The cookie-bound server client may refresh and write session cookies, so the probe must not use it.
    expect(supabaseServer).not.toHaveBeenCalled();
  });
});

describe('getConsoleAccess (AC-24, P-3)', () => {
  it('getConsoleAccess returns null when admission is lost', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    jar.set('wp_active_center', CENTER.id);
    expect(await getConsoleAccess()).toEqual({
      userId: CA_ID,
      displayName: 'E2E Admin',
      role: 'center_admin',
      centers: [CENTER],
      activeCenter: CENTER,
      staleCenter: false,
    });

    // Role removed while signed in: same session, the view now returns no admin row.
    world.tables.my_role_assignments = [];
    expect(await getConsoleAccess()).toBeNull();

    // PIN reset while signed in: the role row is back, but the AC-16 gate hides every row.
    world.tables.my_role_assignments = [assignment('center_admin', CENTER, 'ra-ca')];
    world.pending = true;
    expect(await getConsoleAccess()).toBeNull();
  });
});

describe('own-profile read (P-11)', () => {
  it('profile read is filtered by the token user id (P-11; mock returns 2 profile rows unless `.eq("id", userId)` was applied)', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    expect(await probeAccess(tokenFor(CA_ID))).toEqual({ admitted: true, role: 'center_admin', centers: [CENTER] });
    const access = await getConsoleAccess();
    expect(access).not.toBeNull();
    expect(access?.userId).toBe(CA_ID);
    expect(access?.displayName).toBe('E2E Admin');

    const profileReads = world.log.filter((q) => q.table === 'profiles');
    expect(profileReads.length).toBeGreaterThan(0);
    for (const q of profileReads) {
      expect(q.filters).toContainEqual({ op: 'eq', col: 'id', val: CA_ID });
    }
  });
});

// ======================= 02 step 17r (A-30): a failed admission read is an error, never "access lost" =======================
// Only a definite answer (own profile 0 rows, no admitting role, Auth says the session is dead) means not admitted;
// any read error, null data, thrown exception or transient Auth failure → ACCESS_ERROR, and nobody is signed out.
// Faults are injected per test by wrapping the shared fake client (the fake above is unchanged).
import {
  AuthApiError as RealAuthApiError,
  AuthRetryableFetchError as RealAuthRetryableFetchError,
  AuthSessionMissingError as RealAuthSessionMissingError,
} from '@supabase/supabase-js';
import { redirect as nextRedirect } from 'next/navigation';
import { ConsoleUnavailableError, requireConsoleAccess } from './access';

const UNAVAILABLE = { error: 'unavailable' };
type Fault = 'error' | 'null' | 'throw';

/** A PostgREST-like query whose result is a fault: `{data:null, error}`, `{data:null, error:null}` or a rejection. */
function faultQuery(table: string, fault: Fault) {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'match', 'order', 'limit', 'maybeSingle', 'single']) q[m] = () => q;
  q.then = (ok?: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => {
    world.log.push({ client: 'token', table, filters: [] });
    const p =
      fault === 'throw'
        ? Promise.reject(new TypeError('fetch failed'))
        : Promise.resolve(
            fault === 'error'
              ? { data: null, error: { code: 'PGRST000', message: 'Could not connect with the database' } }
              : { data: null, error: null },
          );
    return p.then(ok, fail);
  };
  return q;
}

function faultyClient(kind: 'token' | 'server', token: string | undefined, faults: Record<string, Fault>, authError?: unknown) {
  const base = fakeClient(kind, token);
  const from = (table: string) => (faults[table] ? faultQuery(table, faults[table]!) : base.from(table));
  if (authError !== undefined) {
    base.auth.getUser = vi.fn(async () => ({ data: { user: null }, error: authError })) as typeof base.auth.getUser;
  }
  return { ...base, from };
}

const injectToken = (faults: Record<string, Fault>, authError?: unknown) =>
  vi.mocked(supabaseWithToken).mockImplementation(((t: string) => faultyClient('token', t, faults, authError)) as never);
const injectServer = (faults: Record<string, Fault>, authError?: unknown) =>
  vi.mocked(supabaseServer).mockImplementation((async () => faultyClient('server', undefined, faults, authError)) as never);

describe('probeAccess: errors are not "not admitted" (A-30)', () => {
  beforeEach(() => {
    vi.mocked(supabaseWithToken).mockImplementation(((t: string) => fakeClient('token', t)) as never);
  });

  it('profiles read error → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectToken({ profiles: 'error' });
    expect(await probeAccess(tokenFor(CA_ID))).toEqual(UNAVAILABLE);
  });

  it('my_role_assignments read error → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectToken({ my_role_assignments: 'error' });
    expect(await probeAccess(tokenFor(CA_ID))).toEqual(UNAVAILABLE);
  });

  it('my_role_assignments data null without an error → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectToken({ my_role_assignments: 'null' });
    expect(await probeAccess(tokenFor(CA_ID))).toEqual(UNAVAILABLE);
  });

  it('platform admin: centers read error → ACCESS_ERROR', async () => {
    setPersona(PA_ID, [assignment('platform_admin', null, 'ra-pa')]);
    injectToken({ centers: 'error' });
    expect(await probeAccess(tokenFor(PA_ID))).toEqual(UNAVAILABLE);
  });

  it('a read that throws → ACCESS_ERROR (no exception escapes)', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectToken({ my_role_assignments: 'throw' });
    await expect(probeAccess(tokenFor(CA_ID))).resolves.toEqual(UNAVAILABLE);
  });

  it('getUser(token) AuthRetryableFetchError → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectToken({}, new RealAuthRetryableFetchError('fetch failed', 0));
    expect(await probeAccess(tokenFor(CA_ID))).toEqual(UNAVAILABLE);
  });

  it('getUser(token) AuthApiError 401 → { admitted: false } (definite)', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectToken({}, new RealAuthApiError('invalid JWT', 401, 'bad_jwt'));
    expect(await probeAccess(tokenFor(CA_ID))).toEqual({ admitted: false });
  });

  it('profile 0 rows (no error) → { admitted: false } (definite) [guard]', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    world.tables.profiles = [];
    expect(await probeAccess(tokenFor(CA_ID))).toEqual({ admitted: false });
  });

  it('no cookie is written on any error path', async () => {
    setPersona(PA_ID, [assignment('platform_admin', null, 'ra-pa')]);
    jar.set('wp_active_center', CENTER.id);
    for (const faults of [{ profiles: 'error' }, { my_role_assignments: 'throw' }, { centers: 'error' }] as Record<string, Fault>[]) {
      injectToken(faults);
      await probeAccess(tokenFor(PA_ID));
    }
    injectToken({}, new RealAuthRetryableFetchError('fetch failed', 503));
    await probeAccess(tokenFor(PA_ID));
    expect(cookieWrites()).toBe(0);
    expect(supabaseServer).not.toHaveBeenCalled();
  });
});

describe('getConsoleAccess: errors are not "access lost" (A-30)', () => {
  beforeEach(() => {
    vi.mocked(supabaseServer).mockImplementation((async () => fakeClient('server')) as never);
  });

  it('profiles read error → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectServer({ profiles: 'error' });
    expect(await getConsoleAccess()).toEqual(UNAVAILABLE);
  });

  it('my_role_assignments read error → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectServer({ my_role_assignments: 'error' });
    expect(await getConsoleAccess()).toEqual(UNAVAILABLE);
  });

  it('platform admin: centers read error → ACCESS_ERROR', async () => {
    setPersona(PA_ID, [assignment('platform_admin', null, 'ra-pa')]);
    injectServer({ centers: 'error' });
    expect(await getConsoleAccess()).toEqual(UNAVAILABLE);
  });

  it('getUser() AuthRetryableFetchError → ACCESS_ERROR', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectServer({}, new RealAuthRetryableFetchError('Service Unavailable', 503));
    expect(await getConsoleAccess()).toEqual(UNAVAILABLE);
  });

  it('getUser() AuthSessionMissingError → null', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectServer({}, new RealAuthSessionMissingError());
    expect(await getConsoleAccess()).toBeNull();
  });

  it('no cookie is written on an error path', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    jar.set('wp_active_center', CENTER.id);
    injectServer({ my_role_assignments: 'error' });
    await getConsoleAccess();
    expect(cookieWrites()).toBe(0);
  });
});

describe('requireConsoleAccess (A-30)', () => {
  beforeEach(() => {
    vi.mocked(supabaseServer).mockImplementation((async () => fakeClient('server')) as never);
  });

  it('ACCESS_ERROR → throws ConsoleUnavailableError (message console_access_unavailable); redirect not called', async () => {
    setPersona(CA_ID, [assignment('center_admin', CENTER, 'ra-ca')]);
    injectServer({ my_role_assignments: 'error' });
    const err = await requireConsoleAccess().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConsoleUnavailableError);
    expect((err as Error).message).toBe('console_access_unavailable');
    expect(nextRedirect).not.toHaveBeenCalled();
    expect(cookieWrites()).toBe(0);
  });

  it("not admitted → redirect('/console/access-changed') [guard]", async () => {
    setPersona(OTHER_ID, [assignment('staff', CENTER, 'ra-staff')]);
    await expect(requireConsoleAccess()).rejects.toMatchObject({ digest: expect.stringContaining('/console/access-changed') });
    expect(nextRedirect).toHaveBeenCalledWith('/console/access-changed');
  });
});

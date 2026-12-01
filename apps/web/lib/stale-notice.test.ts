// 02 step 17r (UX-AC-28; designer §2 naming rule accepted in A-30): staleNotice(access) builds the stale active-center
// banner. A center admin never gets a name and the helper makes NO `centers` lookup (what a CA can read is not their
// eligible set: e.g. a center where they are only staff). A platform admin gets the name when the by-id lookup returns
// a row; lookup error or a non-uuid cookie → the no-name copy. The raw cookie value is never rendered.
// Fixture names only (docs/test-data.md); ids are synthetic.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleCenter } from '@wp/domain';
import type { Admitted } from './access';

const CENTER: ConsoleCenter = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const CENTER_B_ID = '10000000-0000-4000-8000-00000000000b';
const CENTER_B_NAME = 'E2E Center B';

const state = {
  /** What the by-id `centers` lookup returns (the RLS-scoped server client). */
  lookup: { data: { name: CENTER_B_NAME } as unknown, error: null as unknown },
  reads: [] as string[],
};
const jar = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: vi.fn(),
    delete: vi.fn(),
  })),
  headers: vi.fn(async () => new Headers()),
}));

function fakeServerClient() {
  return {
    from: (table: string) => {
      state.reads.push(table);
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit', 'maybeSingle', 'single']) q[m] = () => q;
      q.then = (ok?: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        Promise.resolve({ data: state.lookup.data, error: state.lookup.error }).then(ok, fail);
      return q;
    },
    auth: { getUser: vi.fn(), signOut: vi.fn() },
  };
}

vi.mock('./supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => fakeServerClient()),
  supabaseWithToken: vi.fn(),
  pinLogin: vi.fn(),
}));

import { staleNotice } from './stale-notice';

const NO_NAME = 'The center you were viewing is no longer available to you. Showing E2E Center.';
const NAMED = `${CENTER_B_NAME} is no longer available to you. Showing E2E Center.`;

function admitted(role: Admitted['role'], staleCenter = true): Admitted {
  return {
    userId: '00000000-0000-4000-8000-000000000003',
    displayName: 'E2E Admin',
    role,
    centers: [CENTER],
    activeCenter: CENTER,
    staleCenter,
  };
}

beforeEach(() => {
  jar.clear();
  state.lookup = { data: { name: CENTER_B_NAME }, error: null };
  state.reads = [];
});

describe('staleNotice (UX-AC-28)', () => {
  it('center admin with a stale cookie whose center RLS still lets them read (staff there) → no-name copy, 0 centers reads', async () => {
    jar.set('wp_active_center', CENTER_B_ID);
    const text = await staleNotice(admitted('center_admin'));
    expect(text).toBe(NO_NAME);
    expect(text).not.toContain(CENTER_B_NAME);
    expect(state.reads.filter((t) => t === 'centers')).toEqual([]);
  });

  it('platform admin + readable row → named copy', async () => {
    jar.set('wp_active_center', CENTER_B_ID);
    expect(await staleNotice(admitted('platform_admin'))).toBe(NAMED);
  });

  it('platform admin + lookup error → no-name copy (never an error state)', async () => {
    jar.set('wp_active_center', CENTER_B_ID);
    state.lookup = { data: null, error: { code: 'PGRST000', message: 'Could not connect with the database' } };
    expect(await staleNotice(admitted('platform_admin'))).toBe(NO_NAME);
  });

  it('platform admin + no row → no-name copy', async () => {
    jar.set('wp_active_center', CENTER_B_ID);
    state.lookup = { data: null, error: null };
    expect(await staleNotice(admitted('platform_admin'))).toBe(NO_NAME);
  });

  it('platform admin + non-uuid cookie → no-name copy, raw value never rendered', async () => {
    jar.set('wp_active_center', 'e2e-not-a-uuid<b>');
    const text = await staleNotice(admitted('platform_admin'));
    expect(text).toBe(NO_NAME);
    expect(text).not.toContain('e2e-not-a-uuid');
  });

  it('not stale → null, no lookup [guard]', async () => {
    jar.set('wp_active_center', CENTER.id);
    expect(await staleNotice(admitted('platform_admin', false))).toBeNull();
    expect(state.reads).toEqual([]);
  });
});

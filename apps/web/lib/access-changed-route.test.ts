// 02 step 17r (A-30): GET /console/access-changed. Admission re-checked first:
// admitted → /console; ACCESS_ERROR (transient) → /console with no sign-out and no cookie write;
// null (definite: access lost) → signOut({scope:'local'}), every sb- cookie (path /) and wp_active_center
// (path /console) expired, redirect /login?notice=access_changed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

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

const signOut = vi.fn(async (_opts?: unknown) => ({ error: null }));
vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => ({ auth: { signOut, getUser: vi.fn() } })),
  supabaseWithToken: vi.fn(),
  pinLogin: vi.fn(),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./access')>()),
  getConsoleAccess: vi.fn(),
}));

import { getConsoleAccess } from '@/lib/access';
import { GET } from '../app/console/access-changed/route';

const ORIGIN = 'http://localhost:3000';
const AUTH = 'sb-127-auth-token';
const CENTER = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };

const req = () => new NextRequest(new URL('/console/access-changed', ORIGIN));
function location(res: Response): string | null {
  const loc = res.headers.get('location');
  if (loc === null) return null;
  const u = new URL(loc, ORIGIN);
  return u.pathname + u.search;
}
const cookieWrites = () => cookieStore.set.mock.calls.length + cookieStore.delete.mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  jar.set(AUTH, 'base64-abc');
  jar.set(`${AUTH}.0`, 'chunk0');
  jar.set('wp_active_center', CENTER.id);
});

describe('/console/access-changed (A-30)', () => {
  it('ACCESS_ERROR → 307 /console, signOut not called, no cookie set or deleted', async () => {
    vi.mocked(getConsoleAccess).mockResolvedValue({ error: 'unavailable' } as never);
    const res = await GET(req());
    expect(res.status).toBe(307);
    expect(location(res)).toBe('/console');
    expect(signOut).not.toHaveBeenCalled();
    expect(cookieWrites()).toBe(0);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('null → signOut({scope:"local"}), sb- + wp_active_center expired, /login?notice=access_changed [guard]', async () => {
    vi.mocked(getConsoleAccess).mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(307);
    expect(location(res)).toBe('/login?notice=access_changed');
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    const sets = cookieStore.set.mock.calls as Array<[string, string, { maxAge?: number; path?: string }]>;
    for (const name of [AUTH, `${AUTH}.0`]) {
      const c = sets.filter(([n]) => n === name);
      expect(c.length, `${name} expired`).toBeGreaterThan(0);
      for (const [, value, opts] of c) {
        expect(value).toBe('');
        expect(opts.maxAge).toBe(0);
        expect(opts.path).toBe('/');
      }
    }
    const active = sets.filter(([n]) => n === 'wp_active_center');
    expect(active.length, 'wp_active_center expired').toBeGreaterThan(0);
    for (const [, value, opts] of active) {
      expect(value).toBe('');
      expect(opts.maxAge).toBe(0);
      expect(opts.path).toBe('/console');
    }
  });

  it('admitted → 307 /console, no sign-out [guard]', async () => {
    vi.mocked(getConsoleAccess).mockResolvedValue({
      userId: '00000000-0000-4000-8000-000000000003',
      displayName: 'E2E Admin',
      role: 'center_admin',
      centers: [CENTER],
      activeCenter: CENTER,
      staleCenter: false,
    });
    const res = await GET(req());
    expect(location(res)).toBe('/console');
    expect(signOut).not.toHaveBeenCalled();
    expect(cookieWrites()).toBe(0);
  });
});

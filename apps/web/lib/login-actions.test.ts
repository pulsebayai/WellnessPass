// 02 step 17r (A-30, UX-AC-27 (c)/(d)): server actions in app/login/actions.ts when the admission check errors.
// signIn: probeAccess → ACCESS_ERROR after a correct PIN → §10 `error` copy, the just-minted throwaway session is
// signed out (scope 'local'), the cookie client's setSession is never called and no cookie is written.
// switchCenter: requireConsoleAccess throws ConsoleUnavailableError → { ok: false }, no cookie write, no sign-out.
// Fixture phone +91 90000 00003 only (docs/test-data.md); tokens are opaque test strings.
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const throwaway = {
  auth: {
    setSession: vi.fn(async (_s?: unknown) => ({ data: { session: null, user: null }, error: null })),
    signOut: vi.fn(async (_o?: unknown) => ({ error: null })),
  },
};
const cookieClient = {
  auth: {
    setSession: vi.fn(async (_s?: unknown) => ({ data: { session: null, user: null }, error: null })),
    signOut: vi.fn(async (_o?: unknown) => ({ error: null })),
  },
};

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(async () => cookieClient),
  supabaseWithToken: vi.fn(() => throwaway),
  pinLogin: vi.fn(async () => ({ ok: true, access_token: 'e2e-access-token', refresh_token: 'e2e-refresh-token' })),
}));

vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./access')>()),
  probeAccess: vi.fn(),
  requireConsoleAccess: vi.fn(),
}));

import * as access from '@/lib/access';
import { signIn, switchCenter } from '../app/login/actions';

const CENTER = { id: '10000000-0000-4000-8000-00000000000a', name: 'E2E Center', slug: 'e2e-center' };
const CENTER_2 = { id: '10000000-0000-4000-8000-00000000000b', name: 'E2E Center B', slug: 'e2e-center-b' };

function form(phone = '9000000003', pin = '482915'): FormData {
  const f = new FormData();
  f.set('phone', phone);
  f.set('pin', pin);
  return f;
}
const cookieWrites = () => cookieStore.set.mock.calls.length + cookieStore.delete.mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
});

describe('signIn when admission errors (A-30, UX-AC-27 (d))', () => {
  it('probeAccess → ACCESS_ERROR → "Something went wrong. Try again.", no cookie, cookie client setSession not called, throwaway signed out', async () => {
    vi.mocked(access.probeAccess).mockResolvedValue({ error: 'unavailable' } as never);
    const result = await signIn({}, form());
    expect(result).toEqual({ error: 'Something went wrong. Try again.' });
    expect(cookieClient.auth.setSession).not.toHaveBeenCalled();
    expect(cookieWrites()).toBe(0);
    expect(throwaway.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('not admitted → "This console is for center admins." [guard]', async () => {
    vi.mocked(access.probeAccess).mockResolvedValue({ admitted: false });
    const result = await signIn({}, form());
    expect(result).toEqual({ error: 'This console is for center admins.' });
    expect(cookieClient.auth.setSession).not.toHaveBeenCalled();
    expect(cookieWrites()).toBe(0);
    expect(throwaway.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

describe('switchCenter when admission errors (A-30, UX-AC-27 (c))', () => {
  it('requireConsoleAccess throws ConsoleUnavailableError → { ok: false }, no cookie write, no sign-out', async () => {
    vi.mocked(access.requireConsoleAccess).mockRejectedValue(new access.ConsoleUnavailableError());
    await expect(switchCenter(CENTER.id)).resolves.toEqual({ ok: false });
    expect(cookieWrites()).toBe(0);
    expect(cookieClient.auth.signOut).not.toHaveBeenCalled();
  });

  it('admitted, eligible id → { ok: true } and wp_active_center written [guard]', async () => {
    vi.mocked(access.requireConsoleAccess).mockResolvedValue({
      userId: '00000000-0000-4000-8000-000000000003',
      displayName: 'E2E Admin',
      role: 'center_admin',
      centers: [CENTER, CENTER_2],
      activeCenter: CENTER,
      staleCenter: false,
    });
    await expect(switchCenter(CENTER_2.id)).resolves.toEqual({ ok: true });
    expect(cookieStore.set).toHaveBeenCalledWith('wp_active_center', CENTER_2.id, expect.objectContaining({ path: '/console' }));
  });
});

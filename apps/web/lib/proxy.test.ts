// 02 step 17r (A-29): proxy.ts on /console* with no user. Cookies are expired only for a definitively dead session
// (isDeadSession); a transient Auth failure redirects to /login with no Set-Cookie at all, so the session cookie
// survives and a reload or a new sign-in recovers. @supabase/ssr is mocked: getUser() returns the scripted result,
// and may first call setAll() as a failed refresh would (queued deletions must not leak on the transient path).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from '@supabase/supabase-js';
import { NextRequest } from 'next/server';

type SetAll = (list: Array<{ name: string; value: string; options: Record<string, unknown> }>) => void;

const script = {
  user: null as null | { id: string },
  error: null as unknown,
  /** Cookie writes the client queues through setAll() before getUser() resolves (e.g. a failed refresh). */
  queued: [] as Array<{ name: string; value: string; options: Record<string, unknown> }>,
};

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn((_url: string, _key: string, opts: { cookies: { setAll: SetAll } }) => ({
    auth: {
      getUser: vi.fn(async () => {
        if (script.queued.length) opts.cookies.setAll(script.queued);
        return { data: { user: script.user }, error: script.error };
      }),
    },
  })),
}));

import { proxy } from '../proxy';

const ORIGIN = 'http://localhost:3000';
const AUTH = 'sb-127-auth-token';

function request(path: string, cookies: Record<string, string>): NextRequest {
  const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  return new NextRequest(new URL(path, ORIGIN), { headers: cookie ? { cookie } : {} });
}

function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

/** Location as path + query (NextResponse.redirect writes an absolute URL). */
function location(res: Response): string | null {
  const loc = res.headers.get('location');
  if (loc === null) return null;
  const u = new URL(loc, ORIGIN);
  return u.pathname + u.search;
}

type Parsed = { name: string; value: string; attrs: Record<string, string> };
function parse(header: string): Parsed {
  const [pair, ...rest] = header.split(';').map((s) => s.trim());
  const eq = pair!.indexOf('=');
  const attrs: Record<string, string> = {};
  for (const a of rest) {
    const i = a.indexOf('=');
    attrs[(i < 0 ? a : a.slice(0, i)).toLowerCase()] = i < 0 ? '' : a.slice(i + 1);
  }
  return { name: pair!.slice(0, eq), value: pair!.slice(eq + 1), attrs };
}

const isExpired = (c: Parsed) =>
  c.attrs['max-age'] === '0' || (c.attrs.expires !== undefined && Date.parse(c.attrs.expires) <= Date.now());

const SESSION = { [AUTH]: 'base64-abc', [`${AUTH}.0`]: 'chunk0', [`${AUTH}.1`]: 'chunk1', wp_active_center: '10000000-0000-4000-8000-00000000000a' };

beforeEach(() => {
  script.user = null;
  script.error = null;
  script.queued = [];
});

describe('proxy /console* without a user (A-29)', () => {
  it('sb- cookies (+ .0/.1 chunks) and AuthRetryableFetchError → 307 /login exactly, no Set-Cookie at all', async () => {
    script.error = new AuthRetryableFetchError('fetch failed', 0);
    // A failed refresh may queue deletions through setAll(); a transient failure must not send them.
    script.queued = [
      { name: AUTH, value: '', options: { maxAge: 0 } },
      { name: `${AUTH}.0`, value: '', options: { maxAge: 0 } },
      { name: `${AUTH}.1`, value: '', options: { maxAge: 0 } },
    ];
    const res = await proxy(request('/console/staff', SESSION));
    expect(res.status).toBe(307);
    expect(location(res)).toBe('/login');
    expect(setCookies(res)).toEqual([]);
  });

  it('sb- cookie and AuthApiError 500 → 307 /login exactly, no Set-Cookie', async () => {
    script.error = new AuthApiError('Internal Server Error', 500, 'unexpected_failure');
    const res = await proxy(request('/console', SESSION));
    expect(res.status).toBe(307);
    expect(location(res)).toBe('/login');
    expect(setCookies(res)).toEqual([]);
  });

  it('sb- cookie and AuthApiError 429 → 307 /login exactly, no Set-Cookie', async () => {
    script.error = new AuthApiError('Too many requests', 429, 'over_request_rate_limit');
    const res = await proxy(request('/console', SESSION));
    expect(location(res)).toBe('/login');
    expect(setCookies(res)).toEqual([]);
  });

  const expectNoticeAndExpired = (res: Response) => {
    expect(res.status).toBe(307);
    expect(location(res)).toBe('/login?notice=access_changed');
    const parsed = setCookies(res).map(parse);
    for (const name of [AUTH, `${AUTH}.0`, `${AUTH}.1`]) {
      const c = parsed.filter((p) => p.name === name);
      expect(c.length, `${name} expired`).toBeGreaterThan(0);
      for (const p of c) {
        expect(isExpired(p), `${name} Max-Age=0`).toBe(true);
        expect(p.attrs.path, `${name} path`).toBe('/');
      }
    }
    const active = parsed.filter((p) => p.name === 'wp_active_center');
    expect(active.length, 'wp_active_center expired').toBeGreaterThan(0);
    for (const p of active) {
      expect(isExpired(p), 'wp_active_center Max-Age=0').toBe(true);
      expect(p.attrs.path, 'wp_active_center path').toBe('/console');
    }
  };

  it('sb- cookie and AuthApiError 403 session_not_found → /login?notice=access_changed, every sb- cookie + wp_active_center expired [guard]', async () => {
    script.error = new AuthApiError('Session from session_id claim in JWT does not exist', 403, 'session_not_found');
    expectNoticeAndExpired(await proxy(request('/console', SESSION)));
  });

  it('sb- cookie and AuthApiError 400 refresh_token_not_found → same as session_not_found [guard]', async () => {
    script.error = new AuthApiError('Invalid Refresh Token: Refresh Token Not Found', 400, 'refresh_token_not_found');
    expectNoticeAndExpired(await proxy(request('/console/staff', SESSION)));
  });

  it('no sb- cookie and AuthSessionMissingError → 307 /login, no Set-Cookie [guard]', async () => {
    script.error = new AuthSessionMissingError();
    const res = await proxy(request('/console', { wp_active_center: SESSION.wp_active_center }));
    expect(res.status).toBe(307);
    expect(location(res)).toBe('/login');
    expect(setCookies(res)).toEqual([]);
  });
});

describe('proxy with a user [guard]', () => {
  it('user present → pass-through, no redirect', async () => {
    script.user = { id: '00000000-0000-4000-8000-000000000003' };
    const res = await proxy(request('/console', SESSION));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });
});

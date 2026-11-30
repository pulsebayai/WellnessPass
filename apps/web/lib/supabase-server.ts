import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { sessionCookieOptions } from './cookies';

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        for (const { name, value, options } of list) store.set(name, value, sessionCookieOptions(options));
      },
    },
  });
}

/** Non-persisting client bound to an access token: used to check the role before any cookie is written. */
export function supabaseWithToken(accessToken: string) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

export type PinLoginResult =
  | { ok: true; access_token: string; refresh_token: string }
  | { ok: false; code: 'invalid' | 'locked' | 'rate_limited' | 'invalid_request' | 'error'; retryAfterMin?: number };

export async function pinLogin(phone: string, pin: string): Promise<PinLoginResult> {
  // Forward the browser's IP so pin-login rate-limits per user, not per Vercel egress IP (review B3).
  const h = await headers();
  const clientIp = h.get('x-real-ip') ?? h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
  const forwardSecret = process.env.PIN_LOGIN_FORWARD_SECRET ?? '';
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/pin-login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        ...(forwardSecret && clientIp ? { 'x-wp-forward-secret': forwardSecret, 'x-wp-client-ip': clientIp } : {}),
      },
      body: JSON.stringify({ phone, pin }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json();
    if (res.ok) return { ok: true, access_token: body.access_token, refresh_token: body.refresh_token };
    return { ok: false, code: body.code ?? 'error', retryAfterMin: body.retryAfterMin };
  } catch {
    return { ok: false, code: 'error' };
  }
}

import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export async function supabaseServer() {
  const store = await cookies();
  return createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        for (const { name, value, options } of list) {
          store.set(name, value, { ...options, httpOnly: true, secure: process.env.NODE_ENV === 'production' && !process.env.WP_INSECURE_COOKIES, sameSite: 'lax' });
        }
      },
    },
  });
}

export type PinLoginResult =
  | { ok: true; access_token: string; refresh_token: string }
  | { ok: false; code: 'invalid' | 'locked' | 'rate_limited' | 'invalid_request' | 'error'; retryAfterMin?: number };

export async function pinLogin(phone: string, pin: string): Promise<PinLoginResult> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/pin-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: JSON.stringify({ phone, pin }),
      cache: 'no-store',
    });
    const body = await res.json();
    if (res.ok) return { ok: true, access_token: body.access_token, refresh_token: body.refresh_token };
    return { ok: false, code: body.code ?? 'error', retryAfterMin: body.retryAfterMin };
  } catch {
    return { ok: false, code: 'error' };
  }
}

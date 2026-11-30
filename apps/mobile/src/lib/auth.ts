import type { SignInResult } from '../components/SignInScreen';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from './supabase';

export async function signInWithPin(phoneE164: string, pin: string): Promise<SignInResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000); // never leave "Signing in…" hanging
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/pin-login`, {
      signal: controller.signal,
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}` },
      body: JSON.stringify({ phone: phoneE164, pin }),
    });
    const body = await res.json();
    if (!res.ok) {
      const code = ['invalid', 'locked', 'rate_limited'].includes(body.code) ? body.code : body.code === 'invalid_request' ? 'invalid' : 'error';
      return { ok: false, code, retryAfterMin: body.retryAfterMin };
    }
    const { error } = await supabase.auth.setSession({ access_token: body.access_token, refresh_token: body.refresh_token });
    return error ? { ok: false, code: 'error' } : { ok: true };
  } catch {
    return { ok: false, code: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Clears this device's session even when offline (scope 'local'); other devices stay signed in. */
export async function signOutLocal(): Promise<void> {
  await supabase.auth.signOut({ scope: 'local' });
}

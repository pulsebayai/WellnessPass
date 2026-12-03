import type { SignInResult } from '../components/SignInScreen';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from './supabase';

const TIMEOUT_MS = 15_000; // never leave "Signing in…" / "Saving…" hanging

function post(fn: 'pin-login' | 'pin-change', body: Record<string, string>, signal: AbortSignal): Promise<Response> {
  return fetch(`${SUPABASE_URL}/functions/v1/${fn}`, {
    signal,
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}` },
    body: JSON.stringify(body),
  });
}

export async function signInWithPin(phoneE164: string, pin: string): Promise<SignInResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await post('pin-login', { phone: phoneE164, pin }, controller.signal);
    const body = await res.json();
    if (!res.ok) {
      // 02: a temporary PIN (403 pin_change_required) leads to "Set a new PIN"; no session is minted.
      if (body.code === 'pin_change_required') return { ok: false, code: 'pin_change_required' };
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

const CHANGE_CODES = ['weak_pin', 'same_as_temporary', 'invalid', 'not_required', 'locked', 'rate_limited'] as const;
/** Outcome unknown: the PIN may already be changed on the server (spec UX §1/§5 network copy). */
const NETWORK: SignInResult = { ok: false, code: 'network' };

/**
 * Forced PIN change (02, D-21): POST pin-change with the temporary PIN, then store the minted session.
 * Phone and PINs are only sent, never logged or stored. Anything that leaves the outcome unknown
 * (rejected/aborted request, non-JSON body, 5xx, 200 without tokens, session not stored) → 'network'.
 */
export async function changePinAndSignIn(phoneE164: string, currentPin: string, newPin: string): Promise<SignInResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await post('pin-change', { phone: phoneE164, currentPin, newPin }, controller.signal);
    if (res.status >= 500) return NETWORK;
    const body: unknown = await res.json();
    const b = (body ?? {}) as { code?: unknown; retryAfterMin?: unknown; access_token?: unknown; refresh_token?: unknown };
    if (!res.ok) {
      const code = (CHANGE_CODES as readonly unknown[]).includes(b.code) ? (b.code as (typeof CHANGE_CODES)[number]) : 'error';
      if (code === 'locked') {
        return { ok: false, code, retryAfterMin: typeof b.retryAfterMin === 'number' ? b.retryAfterMin : undefined };
      }
      return { ok: false, code };
    }
    if (typeof b.access_token !== 'string' || typeof b.refresh_token !== 'string' || !b.access_token || !b.refresh_token) {
      return NETWORK;
    }
    const { error } = await supabase.auth.setSession({ access_token: b.access_token, refresh_token: b.refresh_token });
    return error ? NETWORK : { ok: true };
  } catch {
    return NETWORK;
  } finally {
    clearTimeout(timer);
  }
}

/** Clears this device's session even when offline (scope 'local'); other devices stay signed in. */
export async function signOutLocal(): Promise<void> {
  await supabase.auth.signOut({ scope: 'local' });
}

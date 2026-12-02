'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { errorCopy, normalizePhoneIN } from '@wp/domain';
import { ConsoleUnavailableError, isAccessError, probeAccess, requireConsoleAccess } from '@/lib/access';
import { ACTIVE_CENTER_COOKIE, resolveActiveCenter, writeActiveCenter } from '@/lib/active-center';
import { pinChange, pinLogin, supabaseServer, supabaseWithToken } from '@/lib/supabase-server';

/** `pinChangeRequired`: the PIN was a correct temporary PIN; the form keeps it in client state for the next step. */
export type LoginState = { error?: string; pinChangeRequired?: true };

const MESSAGES: Record<string, string> = {
  invalid: 'Phone or PIN is incorrect.',
  invalid_request: 'Phone or PIN is incorrect.',
  rate_limited: 'Too many attempts. Please wait a minute and try again.',
  error: 'Something went wrong. Try again.',
};

/** Best-effort local sign-out of a session minted for a sign-in that is not completed; errors ignored. */
async function revokeThrowaway(accessToken: string, refreshToken: string) {
  try {
    const throwaway = supabaseWithToken(accessToken);
    await throwaway.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    await throwaway.auth.signOut({ scope: 'local' });
  } catch {
    // ignored: the session expires on its own; no cookie was written
  }
}

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const phone = normalizePhoneIN(String(form.get('phone') ?? ''));
  const pin = String(form.get('pin') ?? '');
  if (!phone.ok || !/^\d{6}$/.test(pin)) return { error: MESSAGES.invalid };

  const r = await pinLogin(phone.e164, pin);
  if (!r.ok) {
    // A-13 / D-21: no session for a temporary PIN; the form switches to "Set a new PIN" (spec UX §1, no copy).
    if (r.code === 'pin_change_required') return { pinChangeRequired: true };
    if (r.code === 'locked') return { error: `Too many attempts. Try again in ${r.retryAfterMin ?? 15} min or ask your center admin.` };
    return { error: MESSAGES[r.code] ?? MESSAGES.error };
  }

  // Admission BEFORE any cookie is written (AC-24, review B4): probeAccess reads with the bare token and never
  // writes cookies. A rejected sign-in revokes only the session just minted (scope 'local'), never the user's
  // sessions on other devices.
  // An admission error (A-30) is not a rejection: same throwaway sign-out, but the §10 `error` copy.
  const access = await probeAccess(r.access_token);
  if (isAccessError(access) || !access.admitted) {
    await revokeThrowaway(r.access_token, r.refresh_token);
    return { error: isAccessError(access) ? MESSAGES.error : 'This console is for center admins.' };
  }

  const supabase = await supabaseServer();
  const { error } = await supabase.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
  if (error) return { error: MESSAGES.error };
  // Active center: a UI preference only (AC-25), written after admission and the session.
  const store = await cookies();
  const { center } = resolveActiveCenter(access.centers, store.get(ACTIVE_CENTER_COOKIE)?.value);
  if (center) await writeActiveCenter(center.id);
  redirect('/console');
}

/**
 * Outcome of the Set-a-new-PIN step (spec UX §1). `field`: copy under New PIN (fields cleared). `back`: return to the
 * sign-in step with `notice` (`status` = info, else alert); `focusPin` moves focus to the PIN field. Neither PIN is
 * ever part of a result.
 */
export type ChangePinState =
  | { field: 'new'; error: string }
  | { error: string }
  | { back: true; notice: string; kind: 'alert' | 'status'; focusPin?: boolean };

const SAVED_NOT_ADMITTED = 'Your new PIN is saved. This console is for center admins. Use the Wellness Pass app.';
const SAVED_SIGN_IN_FAILED = 'Your new PIN is saved, but something went wrong signing you in. Sign in with your new PIN.';
const UNCONFIRMED = "We couldn't confirm your new PIN. Sign in with your new PIN; if that fails, use your temporary PIN.";

/**
 * Forced PIN change on the web console (AC-27, D-21). The phone and temporary PIN come from the form's client state
 * (owner R7) and are sent only in this action's body; nothing here logs them. On success the same admission check as
 * signIn runs BEFORE any session or wp_active_center cookie is written; a session that is not admitted is signed out
 * with scope 'local' (only the session just minted, never the user's other devices).
 */
export async function changePin(input: { phone: unknown; currentPin: unknown; newPin: unknown }): Promise<ChangePinState> {
  const phone = normalizePhoneIN(typeof input?.phone === 'string' ? input.phone : '');
  const currentPin = typeof input?.currentPin === 'string' ? input.currentPin : '';
  const newPin = typeof input?.newPin === 'string' ? input.newPin : '';
  if (!phone.ok || !/^\d{6}$/.test(currentPin) || !/^\d{6}$/.test(newPin)) {
    return { error: errorCopy('invalid_request', { surface: 'set_pin' }) };
  }

  const r = await pinChange(phone.e164, currentPin, newPin);
  if (!r.ok) {
    switch (r.code) {
      case 'weak_pin':
      case 'same_as_temporary':
        return { field: 'new', error: errorCopy(r.code, { surface: 'set_pin' }) };
      case 'invalid':
        return { back: true, kind: 'alert', notice: errorCopy('invalid', { surface: 'sign_in' }) };
      case 'locked':
        return { back: true, kind: 'alert', notice: errorCopy('locked', { surface: 'sign_in', retryAfterMin: r.retryAfterMin }) };
      case 'not_required':
        return { back: true, kind: 'status', notice: errorCopy('not_required', { surface: 'sign_in' }) };
      case 'network':
        return { back: true, kind: 'alert', notice: UNCONFIRMED };
      default:
        // rate_limited, invalid_request, error: values kept on the Set-a-new-PIN step.
        return { error: errorCopy(r.code, { surface: 'set_pin' }) };
    }
  }

  // The PIN is saved from here on. Admission BEFORE any cookie (AC-27), exactly as signIn.
  const access = await probeAccess(r.access_token);
  if (isAccessError(access) || !access.admitted) {
    await revokeThrowaway(r.access_token, r.refresh_token);
    return isAccessError(access)
      ? { back: true, kind: 'alert', notice: SAVED_SIGN_IN_FAILED, focusPin: true }
      : { back: true, kind: 'alert', notice: SAVED_NOT_ADMITTED };
  }

  const supabase = await supabaseServer();
  const { error } = await supabase.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
  if (error) return { back: true, kind: 'alert', notice: SAVED_SIGN_IN_FAILED, focusPin: true };
  const store = await cookies();
  const { center } = resolveActiveCenter(access.centers, store.get(ACTIVE_CENTER_COOKIE)?.value);
  if (center) await writeActiveCenter(center.id);
  redirect('/console');
}

/**
 * Changes the active center (AC-25, UX-AC-4). A UI preference only: written only for an id in the caller's
 * eligible centers, re-read from the server on every request, never used for authZ.
 */
export async function switchCenter(centerId: string): Promise<{ ok: boolean }> {
  let access;
  try {
    access = await requireConsoleAccess();
  } catch (e) {
    // Admission error (A-30): no cookie write, no sign-out. Redirects (lost admission) still propagate.
    if (e instanceof ConsoleUnavailableError) return { ok: false };
    throw e;
  }
  if (typeof centerId !== 'string' || !access.centers.some((c) => c.id === centerId)) return { ok: false };
  await writeActiveCenter(centerId);
  return { ok: true };
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: 'local' });
  redirect('/login');
}

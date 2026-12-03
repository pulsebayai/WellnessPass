// Server-side session minting (D-10): auth users have no password; a magic-link token hash is generated and
// verified here and never emailed.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';

export type MintedSession = { access_token: string; refresh_token: string; expires_at: number | undefined };

/** Mints a session for `userId`. Returns null on any error (callers answer 500). */
export async function mintSession(
  admin: SupabaseClient,
  url: string,
  anonKey: string,
  userId: string,
): Promise<MintedSession | null> {
  const user = await admin.auth.admin.getUserById(userId);
  const email = user.data.user?.email;
  if (user.error || !email) return null;
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  if (link.error) return null;

  const anon = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const verified = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: 'email' });
  if (verified.error || !verified.data.session) return null;
  const s = verified.data.session;
  return { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at };
}

/**
 * A-45 / D-33 post-mint re-check: 'ok' only if no PIN change is pending and the stored hash is one of `hashes`
 * (verified or written by the caller). `pin_still_current` takes a row lock, so it waits for an in-flight reset.
 */
export async function confirmMinted(
  admin: SupabaseClient,
  userId: string,
  hashes: string[],
): Promise<'ok' | 'stale' | 'error'> {
  const r = await admin.rpc('pin_still_current', { p_user_id: userId, p_hashes: hashes });
  if (r.error) return 'error';
  return r.data === true ? 'ok' : 'stale';
}

/**
 * Signs out a session that must not leave the function (scope local: only that session). Never throws; on failure
 * logs fixed text, the user id and the HTTP status only (D-32: no token, no message).
 */
export async function revokeMinted(
  admin: SupabaseClient,
  session: MintedSession,
  fn: 'pin-login' | 'pin-change',
  userId: string,
): Promise<void> {
  try {
    const { error } = await admin.auth.admin.signOut(session.access_token, 'local');
    if (error) console.error(`${fn}: revoke failed`, userId, (error as { status?: number }).status ?? 0);
  } catch {
    console.error(`${fn}: revoke failed`, userId, 0);
  }
}

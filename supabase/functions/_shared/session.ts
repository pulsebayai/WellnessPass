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

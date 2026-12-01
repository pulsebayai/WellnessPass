// Test sessions without pin-login (02 plan step 20, spec Test strategy §6 (a), T-2).
// Mints a real GoTrue session for an existing user with the D-10 mechanism (admin magic-link token hash, never
// emailed, then verifyOtp), so console-admin / RLS tests make 0 pin-login calls and use no per-IP pin-login budget.
// Each session costs 1 Auth token verification from the runner IP (hosted limit: 30 per 5 min per IP), so a test
// file should mint each persona's session once and reuse it.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';

export type TestSession = { userId: string; accessToken: string; refreshToken: string };

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

export function serviceClient(): SupabaseClient {
  return createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Synthetic auth email used by every account (architecture.md → Auth: `u-<uuid>@users.wellnesspass.invalid`). */
export function syntheticEmail(userId: string): string {
  return `u-${userId}@users.wellnesspass.invalid`;
}

/** Mints a session for `userId` (the user must have an email; personas.ts sets the synthetic one). */
export async function sessionFor(userId: string, admin: SupabaseClient = serviceClient()): Promise<TestSession> {
  const u = await admin.auth.admin.getUserById(userId);
  if (u.error) throw new Error(`session.ts: getUserById failed: ${u.error.message}`);
  const email = u.data.user?.email;
  if (!email) throw new Error('session.ts: user has no email; cannot mint a magic-link session');
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  if (link.error) throw new Error(`session.ts: generateLink failed: ${link.error.message}`);
  const anon = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const v = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: 'email' });
  if (v.error || !v.data.session) throw new Error(`session.ts: verifyOtp failed: ${v.error?.message ?? 'no session'}`);
  if (v.data.session.user.id !== userId) throw new Error('session.ts: minted session belongs to another user');
  return { userId, accessToken: v.data.session.access_token, refreshToken: v.data.session.refresh_token };
}

/** A client that queries PostgREST as the session's user (RLS applies). */
export function userClient(s: TestSession): SupabaseClient {
  return createClient(URL_, ANON, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${s.accessToken}` } },
  });
}

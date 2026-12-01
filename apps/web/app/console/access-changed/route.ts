import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { getConsoleAccess } from '@/lib/access';
import { ACTIVE_CENTER_COOKIE, activeCenterCookieOptions } from '@/lib/active-center';
import { SUPABASE_AUTH_COOKIE, sessionCookieOptions } from '@/lib/cookies';
import { supabaseServer } from '@/lib/supabase-server';

// Session alive, admission lost (P-4): requireConsoleAccess() redirects here because Server Components cannot
// write cookies. Re-check first, so a cross-site link cannot sign an admitted user out.
export async function GET(request: NextRequest) {
  // Admitted, or a transient admission error (A-30: never sign out on an error) → back to the console.
  const access = await getConsoleAccess();
  if (access) return NextResponse.redirect(new URL('/console', request.url));

  // Revokes only this browser's session (never the user's other devices) and queues the session cookie deletions.
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: 'local' });

  // Expire every Supabase auth cookie and the active-center preference, even if the sign-out call failed.
  const store = await cookies();
  for (const { name } of store.getAll()) {
    if (SUPABASE_AUTH_COOKIE.test(name)) store.set(name, '', { ...sessionCookieOptions(), maxAge: 0 });
  }
  store.set(ACTIVE_CENTER_COOKIE, '', { ...activeCenterCookieOptions(), maxAge: 0 });

  return NextResponse.redirect(new URL('/login?notice=access_changed', request.url));
}

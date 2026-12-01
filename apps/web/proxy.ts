import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { ACTIVE_CENTER_COOKIE, activeCenterCookieOptions } from './lib/active-center';
import { isDeadSession } from './lib/auth-errors';
import { SUPABASE_AUTH_COOKIE, sessionCookieOptions } from './lib/cookies';

// Refreshes the Supabase session cookie and sends signed-out users from /console to /login.
export async function proxy(request: NextRequest) {
  // Captured before getUser(): a failed refresh may rewrite request cookies through setAll below.
  const authCookies = request.cookies.getAll().filter(({ name }) => SUPABASE_AUTH_COOKIE.test(name));
  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, sessionCookieOptions(options));
      },
    },
  });
  const { data: { user }, error } = await supabase.auth.getUser();
  if (!user && request.nextUrl.pathname.startsWith('/console')) {
    if (authCookies.length === 0) return NextResponse.redirect(new URL('/login', request.url));
    // Transient Auth failure (A-29): keep every cookie. A plain redirect carries no Set-Cookie, not even the
    // deletions queued through setAll above, so a reload or a new sign-in recovers.
    if (!isDeadSession(error)) return NextResponse.redirect(new URL('/login', request.url));
    // Session dead but its cookie still present (e.g. PIN reset deleted auth.sessions, P-4 ruling): show the
    // notice and expire the stale cookies on this redirect (a plain redirect drops the deletions queued above).
    const redirect = NextResponse.redirect(new URL('/login?notice=access_changed', request.url));
    for (const { name } of authCookies) redirect.cookies.set(name, '', { ...sessionCookieOptions(), maxAge: 0 });
    redirect.cookies.set(ACTIVE_CENTER_COOKIE, '', { ...activeCenterCookieOptions(), maxAge: 0 });
    return redirect;
  }
  return response;
}

export const config = { matcher: ['/console/:path*'] };

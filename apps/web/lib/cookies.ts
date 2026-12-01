import type { CookieOptions } from '@supabase/ssr';

// One place for session cookie flags (spec NFR): httpOnly, SameSite=Lax, Secure in production builds.
export function sessionCookieOptions(options: CookieOptions = {}): CookieOptions {
  return { ...options, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' };
}

/** Supabase session cookies, including chunks (`sb-<ref>-auth-token.0`); expired on access-changed (P-4). */
export const SUPABASE_AUTH_COOKIE = /^sb-.+-auth-token(\.\d+)?$/;

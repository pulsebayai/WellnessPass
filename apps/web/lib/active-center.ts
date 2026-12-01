import type { CookieOptions } from '@supabase/ssr';
import type { ConsoleCenter } from '@wp/domain';
import { cookies } from 'next/headers';

// Active center (AC-25, owner R5): a UI preference only, never authZ. Every read re-checks admission,
// and a tampered or stale value falls back to the first eligible center.
export const ACTIVE_CENTER_COOKIE = 'wp_active_center';

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

export function activeCenterCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/console',
    maxAge: THIRTY_DAYS_S,
  };
}

/**
 * Picks the active center from the eligible centers (already sorted by name).
 * `stale` is true only when a cookie named a center that is not eligible (drives the A-4 banner).
 */
export function resolveActiveCenter(
  centers: ConsoleCenter[],
  cookieValue: string | undefined,
): { center: ConsoleCenter | null; stale: boolean } {
  const first = centers[0] ?? null;
  if (cookieValue === undefined || cookieValue === '') return { center: first, stale: false };
  const match = centers.find((c) => c.id === cookieValue);
  if (match) return { center: match, stale: false };
  return { center: first, stale: first !== null };
}

/** Server actions / route handlers only (Server Components cannot write cookies); call after admission. */
export async function writeActiveCenter(id: string): Promise<void> {
  const store = await cookies();
  store.set(ACTIVE_CENTER_COOKIE, id, activeCenterCookieOptions());
}

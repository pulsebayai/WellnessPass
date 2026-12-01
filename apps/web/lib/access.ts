import { cache } from 'react';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { consoleAccess, type ConsoleAccess, type ConsoleCenter, type RoleAssignmentRow } from '@wp/domain';
import { supabaseServer, supabaseWithToken } from './supabase-server';
import { ACTIVE_CENTER_COOKIE, resolveActiveCenter } from './active-center';
import { isDeadSession } from './auth-errors';

// Console admission (AC-24, P-3). RLS is the real boundary; this decides who reaches the console UI.
// Admitted: an active platform_admin, or an active center_admin at an active center. A pending-PIN user
// reads 0 rows everywhere (AC-16 gate), so they are never admitted.

export type Admitted = {
  userId: string;
  displayName: string;
  role: 'platform_admin' | 'center_admin';
  centers: ConsoleCenter[];
  activeCenter: ConsoleCenter | null;
  staleCenter: boolean;
};

/** Admission read failed without a definite answer (A-30): never "access lost", never a sign-out. */
// The optional `never` keys only let callers read `access?.userId` / `access?.displayName` on the union (as the
// pre-A-30 `Admitted | null` allowed); a value is always exactly `{ error: 'unavailable' }`.
export type AccessError = { error: 'unavailable'; userId?: never; displayName?: never };
export const ACCESS_ERROR: AccessError = Object.freeze({ error: 'unavailable' }) as AccessError;
export function isAccessError(x: unknown): x is AccessError {
  return typeof x === 'object' && x !== null && (x as { error?: unknown }).error === 'unavailable';
}

/** Thrown by requireConsoleAccess() on an admission error; server actions map it to `{ ok: false }`. */
export class ConsoleUnavailableError extends Error {
  constructor() {
    super('console_access_unavailable');
    this.name = 'ConsoleUnavailableError';
  }
}

type Client =ReturnType<typeof supabaseWithToken> | Awaited<ReturnType<typeof supabaseServer>>;

const NOT_ADMITTED: ConsoleAccess = { admitted: false };

type AccessRead = { access: ConsoleAccess; displayName: string };

/**
 * Not admitted only for a definite answer (A-30): own profile 0 rows, or rows consoleAccess() rejects. Any read
 * error, null data or thrown exception → ACCESS_ERROR.
 */
async function readAccess(client: Client, userId: string): Promise<AccessRead | AccessError> {
  try {
    // Filter by own id (P-11): center and platform admins can also read the profiles they manage.
    const { data: profile, error: profileError } = await client
      .from('profiles')
      .select('display_name')
      .eq('id', userId)
      .maybeSingle();
    if (profileError) return ACCESS_ERROR;
    if (!profile) return { access: NOT_ADMITTED, displayName: '' };

    const { data: rows, error: rowsError } = await client
      .from('my_role_assignments')
      .select('id, role, center_id, center_name, center_slug, center_location, center_timezone');
    if (rowsError || !rows) return ACCESS_ERROR;
    const assignments = rows as RoleAssignmentRow[];

    let activeCenters: ConsoleCenter[] = [];
    if (assignments.some((r) => r.role === 'platform_admin')) {
      const { data: centers, error: centersError } = await client
        .from('centers')
        .select('id, name, slug')
        .eq('is_active', true)
        .order('name');
      if (centersError || !centers) return ACCESS_ERROR;
      activeCenters = centers as ConsoleCenter[];
    }

    return { access: consoleAccess(assignments, activeCenters), displayName: String(profile.display_name ?? '') };
  } catch {
    return ACCESS_ERROR;
  }
}

/** Admission check for a freshly minted access token, before any cookie is written. Never writes cookies. */
export async function probeAccess(accessToken: string): Promise<ConsoleAccess | AccessError> {
  const client = supabaseWithToken(accessToken);
  try {
    const {
      data: { user },
      error,
    } = await client.auth.getUser(accessToken);
    if (!user) return isDeadSession(error) ? NOT_ADMITTED : ACCESS_ERROR;
    const read = await readAccess(client, user.id);
    return isAccessError(read) ? read : read.access;
  } catch {
    return ACCESS_ERROR;
  }
}

/**
 * Current request's console access from the session cookie: Admitted; null when not signed in or definitely not
 * admitted; ACCESS_ERROR when the check failed without a definite answer (never a sign-out).
 */
export const getConsoleAccess = cache(async (): Promise<Admitted | null | AccessError> => {
  const client = await supabaseServer();
  let userId: string;
  try {
    const {
      data: { user },
      error,
    } = await client.auth.getUser();
    if (!user) return !error || isDeadSession(error) ? null : ACCESS_ERROR;
    userId = user.id;
  } catch {
    return ACCESS_ERROR;
  }
  const read = await readAccess(client, userId);
  if (isAccessError(read)) return read;
  const { access, displayName } = read;
  if (!access.admitted) return null;

  const store = await cookies();
  const { center, stale } = resolveActiveCenter(access.centers, store.get(ACTIVE_CENTER_COOKIE)?.value);
  return {
    userId,
    displayName,
    role: access.role,
    centers: access.centers,
    activeCenter: center,
    staleCenter: stale,
  };
});

/**
 * Every console page and server action calls this itself (P-3 ruling); lost admission → sign-out route; an admission
 * error throws ConsoleUnavailableError (no redirect, no cookie; the layout already shows the error page).
 */
export async function requireConsoleAccess(): Promise<Admitted> {
  const access = await getConsoleAccess();
  if (isAccessError(access)) throw new ConsoleUnavailableError();
  if (!access) redirect('/console/access-changed');
  return access;
}

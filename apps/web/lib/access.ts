import { cache } from 'react';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { consoleAccess, type ConsoleAccess, type ConsoleCenter, type RoleAssignmentRow } from '@wp/domain';
import { supabaseServer, supabaseWithToken } from './supabase-server';
import { ACTIVE_CENTER_COOKIE, resolveActiveCenter } from './active-center';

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
export type AccessError = { error: 'unavailable' };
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

async function readAccess(client: Client, userId: string): Promise<{ access: ConsoleAccess; displayName: string }> {
  // Filter by own id (P-11): center and platform admins can also read the profiles they manage.
  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('display_name')
    .eq('id', userId)
    .maybeSingle();
  if (profileError || !profile) return { access: NOT_ADMITTED, displayName: '' };

  const { data: rows, error: rowsError } = await client
    .from('my_role_assignments')
    .select('id, role, center_id, center_name, center_slug, center_location, center_timezone');
  if (rowsError || !rows) return { access: NOT_ADMITTED, displayName: '' };
  const assignments = rows as RoleAssignmentRow[];

  let activeCenters: ConsoleCenter[] = [];
  if (assignments.some((r) => r.role === 'platform_admin')) {
    const { data: centers, error: centersError } = await client
      .from('centers')
      .select('id, name, slug')
      .eq('is_active', true)
      .order('name');
    if (centersError || !centers) return { access: NOT_ADMITTED, displayName: '' };
    activeCenters = centers as ConsoleCenter[];
  }

  return { access: consoleAccess(assignments, activeCenters), displayName: String(profile.display_name ?? '') };
}

/** Admission check for a freshly minted access token, before any cookie is written. Never writes cookies. */
export async function probeAccess(accessToken: string): Promise<ConsoleAccess> {
  const client = supabaseWithToken(accessToken);
  const {
    data: { user },
  } = await client.auth.getUser(accessToken);
  if (!user) return NOT_ADMITTED;
  return (await readAccess(client, user.id)).access;
}

/** Current request's console access from the session cookie; null when not signed in or not admitted. */
export const getConsoleAccess = cache(async (): Promise<Admitted | null> => {
  const client = await supabaseServer();
  const {
    data: { user },
  } = await client.auth.getUser();
  if (!user) return null;
  const { access, displayName } = await readAccess(client, user.id);
  if (!access.admitted) return null;

  const store = await cookies();
  const { center, stale } = resolveActiveCenter(access.centers, store.get(ACTIVE_CENTER_COOKIE)?.value);
  return {
    userId: user.id,
    displayName,
    role: access.role,
    centers: access.centers,
    activeCenter: center,
    staleCenter: stale,
  };
});

/** Every console page and server action calls this itself (P-3 ruling); lost admission → sign-out route. */
export async function requireConsoleAccess(): Promise<Admitted> {
  const access = await getConsoleAccess();
  if (!access) redirect('/console/access-changed');
  return access;
}

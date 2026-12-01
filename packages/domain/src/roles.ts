export const staffRoles = ['staff', 'center_admin', 'platform_admin'] as const;
export type StaffRole = (typeof staffRoles)[number];

/** One row of the `my_role_assignments` view (the view already drops inactive centers and revoked rows). */
export type RoleAssignmentRow = {
  id: string;
  role: StaffRole;
  center_id: string | null;
  center_name: string | null;
  center_slug: string | null;
  center_location: string | null;
  center_timezone: string | null;
};

export type ConsoleCenter = { id: string; name: string; slug: string };

export type ConsoleAccess =
  | { admitted: false }
  | { admitted: true; role: 'platform_admin' | 'center_admin'; centers: ConsoleCenter[] };

/** Android app mode: staff if the user holds any staff or center_admin role; otherwise member. */
export function mobileMode(rows: readonly RoleAssignmentRow[]): 'member' | 'staff' {
  return rows.some((r) => r.role === 'staff' || r.role === 'center_admin') ? 'staff' : 'member';
}

const byName = (a: ConsoleCenter, b: ConsoleCenter) => a.name.localeCompare(b.name);

/** Console admission: a platform_admin row wins (all active centers); else center_admin rows; else not admitted. */
export function consoleAccess(rows: readonly RoleAssignmentRow[], activeCenters: readonly ConsoleCenter[]): ConsoleAccess {
  if (rows.some((r) => r.role === 'platform_admin')) {
    return { admitted: true, role: 'platform_admin', centers: [...activeCenters].sort(byName) };
  }
  const centers: ConsoleCenter[] = [];
  for (const r of rows) {
    if (r.role === 'center_admin' && r.center_id !== null) {
      centers.push({ id: r.center_id, name: r.center_name ?? '', slug: r.center_slug ?? '' });
    }
  }
  if (centers.length === 0) return { admitted: false };
  return { admitted: true, role: 'center_admin', centers: centers.sort(byName) };
}

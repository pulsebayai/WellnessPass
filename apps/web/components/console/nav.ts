// Console navigation: one config array (spec UX §9; 07 ∥ 08 each add an entry here, nothing else).
export type ConsoleRole = 'platform_admin' | 'center_admin';

export type NavItem =
  | {
      kind: 'link';
      label: string;
      href: string;
      roles: readonly ConsoleRole[];
      /** Shown disabled with this hint while the viewer has no active center (UX-AC-5). */
      needsCenter?: string;
    }
  | { kind: 'soon'; label: string };

export const NAV_ITEMS: readonly NavItem[] = [
  { kind: 'link', label: 'Centers', href: '/console/centers', roles: ['platform_admin'] },
  {
    kind: 'link',
    label: 'Staff',
    href: '/console/staff',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  },
  {
    kind: 'link',
    label: 'Members',
    href: '/console/members',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  },
  { kind: 'link', label: 'Audit log', href: '/console/audit', roles: ['platform_admin', 'center_admin'] },
  {
    kind: 'link',
    label: 'Queue',
    href: '/console/queue',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  },
  { kind: 'link', label: 'Settings', href: '/console/settings', roles: ['platform_admin'] },
  {
    kind: 'link',
    label: 'Drinks menu',
    href: '/console/menu',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  },
  {
    kind: 'link',
    label: 'Check-in poster',
    href: '/console/poster',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  },
  // 12 (ux §1a, decision 7 (a)): platform admin only, no center needed.
  { kind: 'link', label: 'Platform admins', href: '/console/platform-admins', roles: ['platform_admin'] },
  { kind: 'soon', label: 'Credits' },
];

export type ResolvedNavItem =
  | { kind: 'link'; label: string; href: string }
  | { kind: 'disabled'; label: string; hint: string };

/** The nav a viewer sees: role-filtered links; center-bound links disabled without an active center. */
export function navFor(role: ConsoleRole, hasActiveCenter: boolean): ResolvedNavItem[] {
  return NAV_ITEMS.flatMap((item): ResolvedNavItem[] => {
    if (item.kind === 'soon') return [{ kind: 'disabled', label: item.label, hint: 'soon' }];
    if (!item.roles.includes(role)) return [];
    if (item.needsCenter && !hasActiveCenter) return [{ kind: 'disabled', label: item.label, hint: item.needsCenter }];
    return [{ kind: 'link', label: item.label, href: item.href }];
  });
}

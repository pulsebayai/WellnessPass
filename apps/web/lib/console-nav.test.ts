// 03 A1 characterization (spec Test strategy §2): `navFor` as shipped in 02, locked in before 03 changes nav.ts.
// Expected GREEN on current code. T-3: no case here asserts anything about the "Members" entry (not "soon", not absent,
// not its position); A11 adds its own cases when Members becomes a link. Assertions pick entries by label, so a new
// entry (Members) does not break them.
import { describe, expect, it } from 'vitest';
import { navFor, type ResolvedNavItem } from '@/components/console/nav';

const byLabel = (items: ResolvedNavItem[], label: string) => items.find((i) => i.label === label);

describe('console nav (characterization, 02 behaviour)', () => {
  it('char: CA with center → Staff link, Credits/Queue/Settings "soon", no Centers', () => {
    const nav = navFor('center_admin', true);
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'link', label: 'Staff', href: '/console/staff' });
    for (const label of ['Credits', 'Queue', 'Settings']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
    expect(byLabel(nav, 'Centers')).toBeUndefined();
  });

  it('char: CA without center → Staff disabled "Create a center first"', () => {
    const nav = navFor('center_admin', false);
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'disabled', label: 'Staff', hint: 'Create a center first' });
    expect(byLabel(nav, 'Centers')).toBeUndefined();
    for (const label of ['Credits', 'Queue', 'Settings']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
  });

  it('char: PA with center → Centers + Staff links', () => {
    const nav = navFor('platform_admin', true);
    expect(byLabel(nav, 'Centers')).toEqual({ kind: 'link', label: 'Centers', href: '/console/centers' });
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'link', label: 'Staff', href: '/console/staff' });
    for (const label of ['Credits', 'Queue', 'Settings']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
  });

  it('char: PA without center → Centers link, Staff disabled', () => {
    const nav = navFor('platform_admin', false);
    expect(byLabel(nav, 'Centers')).toEqual({ kind: 'link', label: 'Centers', href: '/console/centers' });
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'disabled', label: 'Staff', hint: 'Create a center first' });
  });
});

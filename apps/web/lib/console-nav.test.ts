// 03 A1 characterization (spec Test strategy §2): `navFor` as shipped in 02, locked in before 03 changes nav.ts.
// Expected GREEN on current code. T-3: no case here asserts anything about the "Members" entry (not "soon", not absent,
// not its position); A11 adds its own cases when Members becomes a link. Assertions pick entries by label, so a new
// entry (Members) does not break them.
import { describe, expect, it } from 'vitest';
import { NAV_ITEMS, navFor, type ResolvedNavItem } from '@/components/console/nav';

const byLabel = (items: ResolvedNavItem[], label: string) => items.find((i) => i.label === label);

describe('console nav (characterization, 02 behaviour)', () => {
  it('char: CA with center → Staff link, Credits/Settings "soon", no Centers', () => {
    const nav = navFor('center_admin', true);
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'link', label: 'Staff', href: '/console/staff' });
    for (const label of ['Credits', 'Settings']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
    expect(byLabel(nav, 'Centers')).toBeUndefined();
  });

  it('char: CA without center → Staff disabled "Create a center first"', () => {
    const nav = navFor('center_admin', false);
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'disabled', label: 'Staff', hint: 'Create a center first' });
    expect(byLabel(nav, 'Centers')).toBeUndefined();
    for (const label of ['Credits', 'Settings']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
  });

  it('char: PA with center → Centers + Staff links', () => {
    const nav = navFor('platform_admin', true);
    expect(byLabel(nav, 'Centers')).toEqual({ kind: 'link', label: 'Centers', href: '/console/centers' });
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'link', label: 'Staff', href: '/console/staff' });
    for (const label of ['Credits', 'Settings']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
  });

  it('char: PA without center → Centers link, Staff disabled', () => {
    const nav = navFor('platform_admin', false);
    expect(byLabel(nav, 'Centers')).toEqual({ kind: 'link', label: 'Centers', href: '/console/centers' });
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'disabled', label: 'Staff', hint: 'Create a center first' });
  });
});

// 03 A11 (UX-AC-1, spec UX §1): Members becomes a center-bound link for both console roles. Red at the test commit:
// Members is still kind `soon` (→ disabled, hint "soon").
describe('console nav: Members (03 A11, UX-AC-1)', () => {
  it('UX-AC-1 CA with center → Members link', () => {
    expect(byLabel(navFor('center_admin', true), 'Members')).toEqual({ kind: 'link', label: 'Members', href: '/console/members' });
  });

  it('PA with center → Members link', () => {
    expect(byLabel(navFor('platform_admin', true), 'Members')).toEqual({ kind: 'link', label: 'Members', href: '/console/members' });
  });

  it('no center → Members disabled "Create a center first"', () => {
    for (const role of ['center_admin', 'platform_admin'] as const) {
      expect(byLabel(navFor(role, false), 'Members'), role).toEqual({ kind: 'disabled', label: 'Members', hint: 'Create a center first' });
    }
  });
});

// 07-A A8 (UX §3, UX-AC-13 vt half; Q-5 (b): the Credits/Queue/Settings "soon" items above stay unedited). One link
// "Audit log" → /console/audit for both console roles, directly after Members and before the "soon" items, with no
// needsCenter (a platform admin with no centers still has platform rows). Red at the test commit: no such entry.
describe('console nav: Audit log (07-A A8, UX-AC-13)', () => {
  it('config entry: link, both roles, no needsCenter', () => {
    expect(NAV_ITEMS.find((i) => i.label === 'Audit log')).toEqual({
      kind: 'link',
      label: 'Audit log',
      href: '/console/audit',
      roles: ['platform_admin', 'center_admin'],
    });
  });

  for (const role of ['center_admin', 'platform_admin'] as const) {
    for (const hasCenter of [true, false]) {
      it(`${role} ${hasCenter ? 'with' : 'without'} center → enabled link directly after Members, before Credits`, () => {
        const nav = navFor(role, hasCenter);
        const labels = nav.map((i) => i.label);
        expect(byLabel(nav, 'Audit log')).toEqual({ kind: 'link', label: 'Audit log', href: '/console/audit' });
        expect(labels.indexOf('Audit log')).toBe(labels.indexOf('Members') + 1);
        expect(labels.indexOf('Audit log')).toBeLessThan(labels.indexOf('Credits'));
        expect(labels.filter((l) => l === 'Audit log')).toHaveLength(1);
      });
    }
  }
});

// 08-A A10 (Queue nav half of the moved A5, P-A11; spec API §5, FR-8, AC-A20, UX-AC-A1): one link "Queue" →
// /console/queue for both console roles, directly after "Audit log", disabled "Create a center first" without an active
// center. No full-list assertion here (full lists land with the Settings half in A13, so this describe is never edited
// later). Red at the test commit: Queue is still a `soon` entry (→ disabled, hint "soon").
describe('console nav: Queue (08-A A10, AC-A20, UX-AC-A1)', () => {
  it('config entry: link, both roles, needsCenter "Create a center first"', () => {
    expect(NAV_ITEMS.find((i) => i.label === 'Queue')).toEqual({
      kind: 'link',
      label: 'Queue',
      href: '/console/queue',
      roles: ['platform_admin', 'center_admin'],
      needsCenter: 'Create a center first',
    });
    expect(NAV_ITEMS.filter((i) => i.label === 'Queue'), 'exactly one Queue entry (the soon row is gone)').toHaveLength(1);
  });

  for (const role of ['center_admin', 'platform_admin'] as const) {
    for (const hasCenter of [true, false]) {
      it(`${role} ${hasCenter ? 'with' : 'without'} center → Queue directly after Audit log, exactly once, ${hasCenter ? 'a link to /console/queue' : 'disabled "Create a center first"'}`, () => {
        const nav = navFor(role, hasCenter);
        const labels = nav.map((i) => i.label);
        expect(labels.filter((l) => l === 'Queue')).toHaveLength(1);
        expect(labels.indexOf('Queue')).toBe(labels.indexOf('Audit log') + 1);
        expect(byLabel(nav, 'Queue')).toEqual(
          hasCenter
            ? { kind: 'link', label: 'Queue', href: '/console/queue' }
            : { kind: 'disabled', label: 'Queue', hint: 'Create a center first' },
        );
      });
    }
  }
});

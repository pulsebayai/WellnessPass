// 03 A1 characterization (spec Test strategy §2): `navFor` as shipped in 02, locked in before 03 changes nav.ts.
// Expected GREEN on current code. T-3: no case here asserts anything about the "Members" entry (not "soon", not absent,
// not its position); A11 adds its own cases when Members becomes a link. Assertions pick entries by label, so a new
// entry (Members) does not break them.
import { describe, expect, it } from 'vitest';
import { NAV_ITEMS, navFor, type ResolvedNavItem } from '@/components/console/nav';

const byLabel = (items: ResolvedNavItem[], label: string) => items.find((i) => i.label === label);

describe('console nav (characterization, 02 behaviour)', () => {
  it('char: CA with center → Staff link, Credits "soon", no Centers', () => {
    const nav = navFor('center_admin', true);
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'link', label: 'Staff', href: '/console/staff' });
    for (const label of ['Credits']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
    expect(byLabel(nav, 'Centers')).toBeUndefined();
  });

  it('char: CA without center → Staff disabled "Create a center first"', () => {
    const nav = navFor('center_admin', false);
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'disabled', label: 'Staff', hint: 'Create a center first' });
    expect(byLabel(nav, 'Centers')).toBeUndefined();
    for (const label of ['Credits']) {
      expect(byLabel(nav, label)).toEqual({ kind: 'disabled', label, hint: 'soon' });
    }
  });

  it('char: PA with center → Centers + Staff links', () => {
    const nav = navFor('platform_admin', true);
    expect(byLabel(nav, 'Centers')).toEqual({ kind: 'link', label: 'Centers', href: '/console/centers' });
    expect(byLabel(nav, 'Staff')).toEqual({ kind: 'link', label: 'Staff', href: '/console/staff' });
    for (const label of ['Credits']) {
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

// 08-A A13 (Settings nav half of the moved A5, P-A11; spec API §5 end state, FR-8, AC-A20, UX §5, UX-AC-A1): one link
// "Settings" → /console/settings for platform admins only, directly after "Queue", with no needsCenter (the values are
// platform-wide); "Credits" is the only `soon` entry, last. Full label lists per role (the end state of API §5).
// Red at the test commit: Settings is still a `soon` entry (→ disabled, hint "soon", shown to both roles).
describe('console nav: Settings (08-A A13, AC-A20, UX-AC-A1)', () => {
  const CA_LABELS = ['Staff', 'Members', 'Audit log', 'Queue', 'Credits'];
  const PA_LABELS = ['Centers', 'Staff', 'Members', 'Audit log', 'Queue', 'Settings', 'Credits'];

  it('config entry: link, platform admin only, no needsCenter', () => {
    expect(NAV_ITEMS.find((i) => i.label === 'Settings')).toEqual({
      kind: 'link',
      label: 'Settings',
      href: '/console/settings',
      roles: ['platform_admin'],
    });
    expect(NAV_ITEMS.filter((i) => i.label === 'Settings'), 'exactly one Settings entry (the soon row is gone)').toHaveLength(1);
  });

  it('NAV_ITEMS labels exactly Centers, Staff, Members, Audit log, Queue, Settings, Credits', () => {
    expect(NAV_ITEMS.map((i) => i.label)).toEqual(PA_LABELS);
  });

  it('Credits is the only "soon" entry, and it is last', () => {
    expect(NAV_ITEMS.filter((i) => i.kind === 'soon').map((i) => i.label)).toEqual(['Credits']);
    expect(NAV_ITEMS[NAV_ITEMS.length - 1]).toEqual({ kind: 'soon', label: 'Credits' });
  });

  for (const hasCenter of [true, false]) {
    it(`center_admin ${hasCenter ? 'with' : 'without'} center → labels exactly ${CA_LABELS.join(', ')} (no Settings, not even disabled)`, () => {
      const nav = navFor('center_admin', hasCenter);
      expect(nav.map((i) => i.label)).toEqual(CA_LABELS);
      expect(byLabel(nav, 'Settings')).toBeUndefined();
      expect(nav.filter((i) => i.kind === 'disabled' && i.hint === 'soon').map((i) => i.label)).toEqual(['Credits']);
    });

    it(`platform_admin ${hasCenter ? 'with' : 'without'} center → labels exactly ${PA_LABELS.join(', ')}; Settings a link to /console/settings directly after Queue`, () => {
      const nav = navFor('platform_admin', hasCenter);
      const labels = nav.map((i) => i.label);
      expect(labels).toEqual(PA_LABELS);
      expect(byLabel(nav, 'Settings')).toEqual({ kind: 'link', label: 'Settings', href: '/console/settings' });
      expect(labels.indexOf('Settings')).toBe(labels.indexOf('Queue') + 1);
      expect(nav.filter((i) => i.kind === 'disabled' && i.hint === 'soon').map((i) => i.label)).toEqual(['Credits']);
      expect(nav[nav.length - 1]).toEqual({ kind: 'disabled', label: 'Credits', hint: 'soon' });
    });
  }
});

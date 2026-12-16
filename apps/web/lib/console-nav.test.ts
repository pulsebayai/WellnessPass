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

// 08-A A5 (spec API §5, FR-8, AC-A20, UX-AC-A1; O-4 #1, owner 16 Dec): Queue and Settings become links after Audit log;
// their two "soon" rows are removed, so Credits is the only "soon" entry and stays last. The O-4 edit above only shrank
// the three characterization loops to ['Credits']; the Queue/Settings assertions live here. Red at the test commit:
// Queue and Settings are still kind `soon` (→ disabled, hint "soon").
describe('console nav: Queue and Settings (08-A, AC-A20, UX-AC-A1)', () => {
  it('config entries: Queue (both roles, needsCenter) and Settings (platform admin only), then Credits soon, last', () => {
    expect(NAV_ITEMS.find((i) => i.label === 'Queue')).toEqual({
      kind: 'link',
      label: 'Queue',
      href: '/console/queue',
      roles: ['platform_admin', 'center_admin'],
      needsCenter: 'Create a center first',
    });
    expect(NAV_ITEMS.find((i) => i.label === 'Settings')).toEqual({
      kind: 'link',
      label: 'Settings',
      href: '/console/settings',
      roles: ['platform_admin'],
    });
    expect(NAV_ITEMS.map((i) => i.label)).toEqual(['Centers', 'Staff', 'Members', 'Audit log', 'Queue', 'Settings', 'Credits']);
    expect(NAV_ITEMS.filter((i) => i.kind === 'soon').map((i) => i.label)).toEqual(['Credits']);
  });

  for (const hasCenter of [true, false]) {
    it(`CA ${hasCenter ? 'with' : 'without'} center → labels exactly Staff, Members, Audit log, Queue, Credits`, () => {
      expect(navFor('center_admin', hasCenter).map((i) => i.label)).toEqual(['Staff', 'Members', 'Audit log', 'Queue', 'Credits']);
    });

    it(`PA ${hasCenter ? 'with' : 'without'} center → labels exactly Centers, Staff, Members, Audit log, Queue, Settings, Credits`, () => {
      expect(navFor('platform_admin', hasCenter).map((i) => i.label)).toEqual([
        'Centers',
        'Staff',
        'Members',
        'Audit log',
        'Queue',
        'Settings',
        'Credits',
      ]);
    });
  }

  it('Queue: link for both roles with a center', () => {
    for (const role of ['center_admin', 'platform_admin'] as const) {
      expect(byLabel(navFor(role, true), 'Queue'), role).toEqual({ kind: 'link', label: 'Queue', href: '/console/queue' });
    }
  });

  it('Queue: disabled "Create a center first" for both roles without a center', () => {
    for (const role of ['center_admin', 'platform_admin'] as const) {
      expect(byLabel(navFor(role, false), 'Queue'), role).toEqual({ kind: 'disabled', label: 'Queue', hint: 'Create a center first' });
    }
  });

  it('Settings: enabled link for PA with or without a center', () => {
    for (const hasCenter of [true, false]) {
      expect(byLabel(navFor('platform_admin', hasCenter), 'Settings'), String(hasCenter)).toEqual({
        kind: 'link',
        label: 'Settings',
        href: '/console/settings',
      });
    }
  });

  it('Settings: absent for CA with or without a center', () => {
    for (const hasCenter of [true, false]) {
      expect(byLabel(navFor('center_admin', hasCenter), 'Settings'), String(hasCenter)).toBeUndefined();
    }
  });

  it('Credits is the only "soon" entry and the last one, for every role and center state', () => {
    for (const role of ['center_admin', 'platform_admin'] as const) {
      for (const hasCenter of [true, false]) {
        const nav = navFor(role, hasCenter);
        expect(nav.filter((i) => i.kind === 'disabled' && i.hint === 'soon').map((i) => i.label), `${role} ${hasCenter}`).toEqual(['Credits']);
        expect(nav[nav.length - 1], `${role} ${hasCenter}`).toEqual({ kind: 'disabled', label: 'Credits', hint: 'soon' });
      }
    }
  });
});

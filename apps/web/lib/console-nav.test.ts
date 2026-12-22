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
  const CA_LABELS = ['Staff', 'Members', 'Audit log', 'Queue', 'Drinks menu', 'Check-in poster', 'Credits'];
  const PA_LABELS = ['Centers', 'Staff', 'Members', 'Audit log', 'Queue', 'Settings', 'Drinks menu', 'Check-in poster', 'Platform admins', 'Credits'];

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

// 08-B B8 (spec-08b Test strategy §3a UX-AC-B1; ux-08b.md §1 end state; decision DB1, owner 16 Dec): one link
// "Drinks menu" → /console/menu for both console roles, `needsCenter` "Create a center first", directly after
// "Settings" (platform admin) / "Queue" (center admin) and before "Credits · soon". The two full-list constants of the
// 08-A describe above are the only edited lines (spec §9 #1, DB1); this describe is an addition.
// Red at the test commit: there is no "Drinks menu" entry in NAV_ITEMS.
describe('console nav: Drinks menu (08-B, DB1)', () => {
  const ENTRY = {
    kind: 'link',
    label: 'Drinks menu',
    href: '/console/menu',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  };

  it('config entry: exactly one "Drinks menu" link to /console/menu, both roles, needsCenter "Create a center first"', () => {
    expect(NAV_ITEMS.filter((i) => i.label === 'Drinks menu'), 'exactly one Drinks menu entry').toHaveLength(1);
    expect(NAV_ITEMS.find((i) => i.label === 'Drinks menu')).toEqual(ENTRY);
  });

  it('NAV_ITEMS: "Drinks menu" directly after "Settings" and directly before "Check-in poster"', () => {
    const labels = NAV_ITEMS.map((i) => i.label);
    expect(labels.indexOf('Drinks menu'), 'after Settings').toBe(labels.indexOf('Settings') + 1);
    expect(labels.indexOf('Check-in poster'), 'before Check-in poster').toBe(labels.indexOf('Drinks menu') + 1);
  });

  it('no entry is named plain "Menu" (the narrow-screen nav button keeps that name, ux-08b §0 1)', () => {
    expect(NAV_ITEMS.map((i) => i.label)).not.toContain('Menu');
  });

  for (const [role, want] of [
    ['center_admin', ['Staff', 'Members', 'Audit log', 'Queue', 'Drinks menu', 'Check-in poster', 'Credits']],
    ['platform_admin', ['Centers', 'Staff', 'Members', 'Audit log', 'Queue', 'Settings', 'Drinks menu', 'Check-in poster', 'Platform admins', 'Credits']],
  ] as const) {
    it(`${role} with center → labels exactly ${want.join(', ')}; "Drinks menu" a link to /console/menu before Credits`, () => {
      const nav = navFor(role, true);
      const labels = nav.map((i) => i.label);
      expect(labels).toEqual(want);
      expect(byLabel(nav, 'Drinks menu')).toEqual({ kind: 'link', label: 'Drinks menu', href: '/console/menu' });
      expect(labels.indexOf('Drinks menu'), role === 'platform_admin' ? 'directly after Settings' : 'directly after Queue').toBe(
        labels.indexOf(role === 'platform_admin' ? 'Settings' : 'Queue') + 1,
      );
      expect(nav[nav.length - 1]).toEqual({ kind: 'disabled', label: 'Credits', hint: 'soon' });
    });

    it(`${role} without center → "Drinks menu" disabled with hint "Create a center first" (not "soon")`, () => {
      const nav = navFor(role, false);
      expect(nav.map((i) => i.label)).toEqual(want);
      expect(byLabel(nav, 'Drinks menu')).toEqual({ kind: 'disabled', label: 'Drinks menu', hint: 'Create a center first' });
    });
  }
});

// 13 W / P4 (spec 13 AC-14, API §5, decision 3; ux.md §1a, C-1/C-2): one link "Check-in poster" → /console/poster for
// both console roles, `needsCenter` "Create a center first", directly after "Drinks menu" and directly before
// "Credits · soon". The six full-list lines above are the only edited lines (spec Test strategy §6 item 2, O-7);
// this describe is an addition. Red at the test commit: there is no "Check-in poster" entry in NAV_ITEMS.
describe('console nav: Check-in poster (13)', () => {
  const ENTRY = {
    kind: 'link',
    label: 'Check-in poster',
    href: '/console/poster',
    roles: ['platform_admin', 'center_admin'],
    needsCenter: 'Create a center first',
  };

  it('config entry: exactly one "Check-in poster" link to /console/poster, both roles, needsCenter "Create a center first"', () => {
    expect(NAV_ITEMS.filter((i) => i.label === 'Check-in poster'), 'exactly one Check-in poster entry').toHaveLength(1);
    expect(NAV_ITEMS.find((i) => i.label === 'Check-in poster')).toEqual(ENTRY);
    expect(NAV_ITEMS.filter((i) => i.kind === 'link' && i.href === '/console/poster'), 'one entry links to /console/poster').toHaveLength(1);
  });

  it('NAV_ITEMS: "Check-in poster" directly after "Drinks menu" and directly before "Credits" (still last)', () => {
    const labels = NAV_ITEMS.map((i) => i.label);
    expect(labels.indexOf('Check-in poster'), 'after Drinks menu').toBe(labels.indexOf('Drinks menu') + 1);
    expect(labels.indexOf('Platform admins'), 'before Platform admins (12)').toBe(labels.indexOf('Check-in poster') + 1);
    expect(labels.indexOf('Credits'), 'Credits directly after Platform admins (12)').toBe(labels.indexOf('Platform admins') + 1);
    expect(labels[labels.length - 1]).toBe('Credits');
  });

  for (const role of ['center_admin', 'platform_admin'] as const) {
    it(`${role} with center → "Check-in poster" a link to /console/poster, directly after "Drinks menu", before Credits`, () => {
      const nav = navFor(role, true);
      const labels = nav.map((i) => i.label);
      expect(byLabel(nav, 'Check-in poster')).toEqual({ kind: 'link', label: 'Check-in poster', href: '/console/poster' });
      expect(labels.indexOf('Check-in poster')).toBe(labels.indexOf('Drinks menu') + 1);
      expect(labels.indexOf(role === 'platform_admin' ? 'Platform admins' : 'Credits')).toBe(labels.indexOf('Check-in poster') + 1);
    });

    it(`${role} without center → "Check-in poster" disabled with hint "Create a center first" (UX-AC-11)`, () => {
      const nav = navFor(role, false);
      expect(byLabel(nav, 'Check-in poster')).toEqual({ kind: 'disabled', label: 'Check-in poster', hint: 'Create a center first' });
    });
  }
});

// 12 S5 (spec 12 Test strategy §6, ux.md §1a, decision 7 (a), UX-AC-1): one link "Platform admins" →
// /console/platform-admins for platform admins only, no `needsCenter` (enabled with no active center), directly after
// "Check-in poster" and directly before "Credits · soon"; absent for center admins. The four lines edited above
// (l.129, l.201, l.244, l.254; approved edits 1–4) are the only changes to earlier describes; this describe is an
// addition. Red at the test commit: there is no "Platform admins" entry in NAV_ITEMS.
describe('Platform admins (12)', () => {
  const ENTRY = {
    kind: 'link',
    label: 'Platform admins',
    href: '/console/platform-admins',
    roles: ['platform_admin'],
  };

  it('config entry: exactly one "Platform admins" link to /console/platform-admins, platform admin only, no needsCenter', () => {
    expect(NAV_ITEMS.filter((i) => i.label === 'Platform admins'), 'exactly one Platform admins entry').toHaveLength(1);
    expect(NAV_ITEMS.find((i) => i.label === 'Platform admins')).toEqual(ENTRY);
    expect(
      NAV_ITEMS.filter((i) => i.kind === 'link' && i.href === '/console/platform-admins'),
      'one entry links to /console/platform-admins',
    ).toHaveLength(1);
  });

  it('NAV_ITEMS: "Platform admins" directly after "Check-in poster" and directly before "Credits" (still last)', () => {
    const labels = NAV_ITEMS.map((i) => i.label);
    expect(labels.indexOf('Platform admins'), 'after Check-in poster').toBe(labels.indexOf('Check-in poster') + 1);
    expect(labels.indexOf('Credits'), 'before Credits').toBe(labels.indexOf('Platform admins') + 1);
    expect(labels[labels.length - 1]).toBe('Credits');
  });

  for (const hasCenter of [true, false]) {
    it(`platform_admin ${hasCenter ? 'with' : 'without'} center → enabled link to /console/platform-admins between Check-in poster and Credits`, () => {
      const nav = navFor('platform_admin', hasCenter);
      const labels = nav.map((i) => i.label);
      expect(byLabel(nav, 'Platform admins')).toEqual({
        kind: 'link',
        label: 'Platform admins',
        href: '/console/platform-admins',
      });
      expect(labels.filter((l) => l === 'Platform admins')).toHaveLength(1);
      expect(labels.indexOf('Platform admins')).toBe(labels.indexOf('Check-in poster') + 1);
      expect(labels.indexOf('Credits')).toBe(labels.indexOf('Platform admins') + 1);
      expect(nav[nav.length - 1]).toEqual({ kind: 'disabled', label: 'Credits', hint: 'soon' });
    });

    it(`center_admin ${hasCenter ? 'with' : 'without'} center → no "Platform admins" item (not even disabled); Credits directly after Check-in poster`, () => {
      const nav = navFor('center_admin', hasCenter);
      const labels = nav.map((i) => i.label);
      expect(byLabel(nav, 'Platform admins')).toBeUndefined();
      expect(nav.some((i) => i.kind === 'link' && i.href === '/console/platform-admins')).toBe(false);
      expect(labels.indexOf('Credits')).toBe(labels.indexOf('Check-in poster') + 1);
    });
  }
});

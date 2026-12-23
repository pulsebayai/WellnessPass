// @vitest-environment jsdom
// 08-B B8 (batch W2; plan B8 "tests first"; spec-08b API §4 (`moveItem` null → no call, F-3), §5 (R-B7A:
// `MenuActionResult` + `menuErrorCopy`); ux-08b.md §0, §2a–§2d, §3c (Reactivate), §3d, §7; Test strategy §3a rows
// UX-AC-B3, B4, B8, B9, B10 (Reactivate half), B11, B12 (move), B13 (offline, move no-answer), B14 (move), B15 (copy),
// B20 (Add disabled at 50); AC-B4 vt, AC-B8 vt).
// The client `MenuEditor` (`apps/web/components/console/MenuEditor.tsx`, props exactly `{centerId, centerName, rows,
// role}`, P-B6) renders the three sections, the active `<ol>`s with Move up / Move down / Rename / Deactivate, the
// inactive `<ul>`s (sorted by `compareInactive`), the not-orderable notice, the empty cards, the offline line, the section
// alert slots and the polite announcer, and writes moves (`reorderMenuItems`) and Reactivate (`setMenuItemActive`)
// itself. Refresh = `router.refresh()`; the harness then re-renders with the rows the next read returns.
// Dialog flows (Add / Rename / Deactivate) are B9: `menu-dialogs.test.ts`.
// Testability IDs (spec §13): `menu-announcer`, `menu-notice`, `menu-inactive-{kind}`, `menu-empty-{kind}`,
// `menu-alert-{kind}`.
// Red at the test commit: `components/console/MenuEditor.tsx` does not exist ("Cannot find module" from load()).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { getRedirectError } from 'next/dist/client/components/redirect';
import {
  CENTER,
  EditorHarness,
  dialogBtn,
  dialogButtons,
  KINDS,
  MCOPY,
  UUID_ANY,
  UUID_RE,
  accName,
  activeList,
  activeNames,
  ariaDisabled,
  bodyText,
  btn,
  byLabel,
  byTestId,
  deferred,
  described,
  dialog,
  goOffline,
  h2Of,
  installDialogPolyfill,
  kindRows,
  maybeBtn,
  norm,
  ofKind,
  placeholder,
  press,
  reordered,
  section,
  setOnline,
  settle,
  spokenText,
  unBang,
  withRole,
  writeControls,
  type Kind,
  type Row,
} from './test-utils/menu-dom';

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/console/menu', useSearchParams: () => new URLSearchParams() }));

vi.mock('@/app/console/actions', () => ({
  addMenuItem: vi.fn(),
  renameMenuItem: vi.fn(),
  setMenuItemActive: vi.fn(),
  reorderMenuItems: vi.fn(),
}));

import * as actions from '@/app/console/actions';

type Reply = Record<string, unknown> | Error | Promise<unknown>;
const reorder = () => vi.mocked(actions.reorderMenuItems);
const setActive = () => vi.mocked(actions.setMenuItemActive);
type ReorderSent = { idempotencyKey: string; centerId: string; kind: Kind; expectedItemIds: string[]; itemIds: string[] };
type ActiveSent = { idempotencyKey: string; centerId: string; itemId: string; active: boolean };
const reorderSent = (): ReorderSent[] => reorder().mock.calls.map((c) => c[0] as unknown as ReorderSent);
const activeSent = (): ActiveSent[] => setActive().mock.calls.map((c) => c[0] as unknown as ActiveSent);
const allCalls = () =>
  reorder().mock.calls.length +
  setActive().mock.calls.length +
  vi.mocked(actions.addMenuItem).mock.calls.length +
  vi.mocked(actions.renameMenuItem).mock.calls.length;

/** Replies handed out in call order (the last one repeats); an Error rejects (no answer); a Promise is awaited. */
function replies(mock: ReturnType<typeof reorder> | ReturnType<typeof setActive>, ...rs: Reply[]) {
  let i = 0;
  (mock as unknown as { mockImplementation: (f: () => Promise<unknown>) => void }).mockImplementation(async () => {
    const r = rs[Math.min(i, rs.length - 1)]!;
    i += 1;
    if (r instanceof Error) throw r;
    return (await r) as never;
  });
}

let h: EditorHarness;
let unhandled: unknown[];
let savedListeners: NodeJS.UnhandledRejectionListener[];
const recordUnhandled: NodeJS.UnhandledRejectionListener = (reason) => {
  unhandled.push(reason);
};

beforeAll(() => {
  installDialogPolyfill();
});

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  unhandled = [];
  savedListeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', recordUnhandled);
  h = new EditorHarness();
});

afterEach(async () => {
  await h.unmount();
  document.body.innerHTML = '';
  setOnline(true);
  process.removeListener('unhandledRejection', recordUnhandled);
  for (const l of savedListeners) process.on('unhandledRejection', l);
});

/** Names of the buttons inside one row (`<li>`), in DOM (= TAB) order. */
const rowButtons = (li: Element) => Array.from(li.querySelectorAll('button')).map(accName);
const rowOf = (name: string): HTMLLIElement => {
  const li = btn(MCOPY.rename(name)).closest('li');
  expect(li, `row of "${name}" is an <li>`).not.toBeNull();
  return li as HTMLLIElement;
};
const alertOf = (kind: Kind) => byTestId(`menu-alert-${kind}`);
const alertText = (kind: Kind) => unBang(alertOf(kind)?.textContent ?? '');

// =====================================================================================================================
describe('MenuEditor: sections and active lists (UX §2a, §2b, UX-AC-B3, UX-AC-B17 vt half)', () => {
  it('four sections in order, each a <section> labelled by its h2 (tabIndex -1): Tea flavors, Tea temperatures, Shakes, Shake ice', async () => {
    await h.render({ rows: placeholder() });
    const h2s = Array.from(document.querySelectorAll('h2')).map((x) => norm(x.textContent));
    expect(h2s).toEqual(['Tea flavors', 'Tea temperatures', 'Shakes', 'Shake ice']);
    for (const kind of KINDS) {
      const s = section(kind);
      const h2 = h2Of(kind);
      expect(h2.id, `${kind}: h2 has an id`).not.toBe('');
      expect(s.getAttribute('aria-labelledby'), `${kind}: section aria-labelledby → its h2`).toBe(h2.id);
      expect(h2.getAttribute('tabindex'), `${kind}: h2 tabIndex -1 (focus target)`).toBe('-1');
      expect(norm(s.textContent), `${kind}: help line`).toContain(MCOPY.help[kind]);
    }
  });

  it('active lists are <ol>s named "Active {kinds}, in the order members see them", items in read order, names verbatim', async () => {
    const rows = placeholder();
    await h.render({ rows });
    for (const kind of KINDS) {
      const ol = activeList(kind);
      expect(ol, `${kind}: <ol aria-label="${MCOPY.activeList(kind)}">`).not.toBeNull();
      expect(ol!.tagName).toBe('OL');
      expect(section(kind).contains(ol), `${kind}: the list sits in its section`).toBe(true);
    }
    expect(activeNames('tea_flavor', rows)).toEqual(['Ginger', 'Lemon', 'Peach']);
    expect(activeNames('tea_temperature', rows)).toEqual(['Hot', 'Cold']);
    expect(activeNames('shake', rows)).toEqual(['Vanilla', 'Chocolate', 'Strawberry']);
  });

  it('each active row: Move up → Move down → Rename → Deactivate with the item name; first up / last down "already first/last" and aria-disabled', async () => {
    await h.render({ rows: placeholder() });
    expect(rowButtons(rowOf('Ginger'))).toEqual([MCOPY.moveUpFirst('Ginger'), MCOPY.moveDown('Ginger'), MCOPY.rename('Ginger'), MCOPY.deactivate('Ginger')]);
    expect(rowButtons(rowOf('Lemon'))).toEqual([MCOPY.moveUp('Lemon'), MCOPY.moveDown('Lemon'), MCOPY.rename('Lemon'), MCOPY.deactivate('Lemon')]);
    expect(rowButtons(rowOf('Peach'))).toEqual([MCOPY.moveUp('Peach'), MCOPY.moveDownLast('Peach'), MCOPY.rename('Peach'), MCOPY.deactivate('Peach')]);
    expect(rowButtons(rowOf('Hot'))).toEqual([MCOPY.moveUpFirst('Hot'), MCOPY.moveDown('Hot'), MCOPY.rename('Hot'), MCOPY.deactivate('Hot')]);
    expect(rowButtons(rowOf('Cold'))).toEqual([MCOPY.moveUp('Cold'), MCOPY.moveDownLast('Cold'), MCOPY.rename('Cold'), MCOPY.deactivate('Cold')]);
    for (const name of [MCOPY.moveUpFirst('Ginger'), MCOPY.moveDownLast('Peach'), MCOPY.moveUpFirst('Vanilla'), MCOPY.moveDownLast('Strawberry')]) {
      const b = btn(name);
      expect(ariaDisabled(b), `${name}: aria-disabled="true"`).toBe(true);
      expect(b.disabled, `${name}: stays focusable (not native disabled)`).toBe(false);
    }
    for (const name of [MCOPY.moveDown('Ginger'), MCOPY.moveUp('Lemon'), MCOPY.moveDown('Lemon'), MCOPY.moveUp('Peach')]) {
      expect(ariaDisabled(btn(name)), `${name}: enabled`).toBe(false);
    }
  });

  it('glyphs ↑ ↓ are aria-hidden; no element is draggable; "Add {kind}" buttons named per kind and enabled', async () => {
    await h.render({ rows: placeholder() });
    const move = btn(MCOPY.moveUp('Lemon'));
    expect(move.textContent).toContain('↑');
    expect(spokenText(move), 'the ↑ glyph is not spoken').not.toContain('↑');
    expect(spokenText(btn(MCOPY.moveDown('Lemon')))).not.toContain('↓');
    expect(document.querySelectorAll('[draggable="true"]'), 'no drag handle (UX-B2)').toHaveLength(0);
    for (const kind of KINDS) {
      const add = btn(MCOPY.add(kind));
      expect(section(kind).contains(add), `${MCOPY.add(kind)} in its section`).toBe(true);
      expect(ariaDisabled(add), `${MCOPY.add(kind)} enabled`).toBe(false);
    }
  });

  it('footer link "Every change is recorded in the Audit log." → /console/audit?category=menu', async () => {
    await h.render({ rows: placeholder() });
    const a = Array.from(document.querySelectorAll('a')).find((x) => norm(x.textContent) === MCOPY.footer);
    expect(a, `link "${MCOPY.footer}"`).toBeDefined();
    expect(a!.getAttribute('href')).toBe(MCOPY.footerHref);
  });

  it('a 40-character name is shown whole (never truncated); no id or code appears in the visible text', async () => {
    const long = 'Ginger lemon honey tulsi and mint blend.';
    expect([...long].length).toBe(40);
    const rows = [...kindRows('tea_flavor', [long, 'Lemon']), ...kindRows('tea_temperature', ['Hot']), ...kindRows('shake', ['Vanilla'])];
    await h.render({ rows });
    expect(bodyText()).toContain(long);
    expect(btn(MCOPY.rename(long))).toBeDefined();
    expect(bodyText(), 'no UUID in the text').not.toMatch(UUID_ANY);
  });
});

describe('MenuEditor: inactive lists (UX §2a 5, §2b, UX-AC-B3, R-T9 compareInactive)', () => {
  it('Peach inactive → under h3 "Inactive tea flavors" in <ul data-testid="menu-inactive-tea_flavor">: "○ Inactive", Rename + Reactivate, no move buttons', async () => {
    const rows = placeholder({ inactive: ['Peach'] });
    await h.render({ rows });
    const ul = byTestId('menu-inactive-tea_flavor');
    expect(ul, 'menu-inactive-tea_flavor').not.toBeNull();
    expect(ul!.tagName).toBe('UL');
    expect(section('tea_flavor').contains(ul)).toBe(true);
    const h3 = Array.from(section('tea_flavor').querySelectorAll('h3')).map((x) => norm(x.textContent));
    expect(h3).toEqual([MCOPY.inactiveH3('tea_flavor')]);
    expect(norm(section('tea_flavor').textContent)).toContain(MCOPY.inactiveLine);
    const li = ul!.querySelector('li')!;
    expect(norm(li.textContent)).toContain('Peach');
    expect(norm(li.textContent)).toContain(MCOPY.inactiveBadge);
    expect(rowButtons(li)).toEqual([MCOPY.rename('Peach'), MCOPY.reactivate('Peach')]);
    expect(maybeBtn(MCOPY.moveUp('Peach')), 'no move for an inactive item').toBeNull();
    expect(maybeBtn(MCOPY.moveDownLast('Peach'))).toBeNull();
    expect(activeNames('tea_flavor', rows), 'active list without Peach').toEqual(['Ginger', 'Lemon']);
    expect(ariaDisabled(btn(MCOPY.moveDownLast('Lemon'))), 'Lemon is now last').toBe(true);
    expect(byTestId('menu-inactive-tea_temperature'), 'no inactive list where none is inactive').toBeNull();
    expect(byTestId('menu-inactive-shake')).toBeNull();
    expect(section('shake').querySelectorAll('h3')).toHaveLength(0);
  });

  it('inactive rows sort by folded name, code units, ties by id (compareInactive), not by sort_order or raw case', async () => {
    // read order (sort_order): Zest, apple, Banana, then two "Mint"/"mint" ties; ids chosen so the tie follows the id.
    const flavors: Row[] = [
      { id: '30000000-0000-4000-8000-00000000a001', kind: 'tea_flavor', label: 'Ginger', sortOrder: 0, isActive: true },
      { id: '30000000-0000-4000-8000-00000000a002', kind: 'tea_flavor', label: 'Zest', sortOrder: 1, isActive: false },
      { id: '30000000-0000-4000-8000-00000000a003', kind: 'tea_flavor', label: 'apple', sortOrder: 2, isActive: false },
      { id: '30000000-0000-4000-8000-00000000a004', kind: 'tea_flavor', label: 'Banana', sortOrder: 3, isActive: false },
      { id: '30000000-0000-4000-8000-00000000a006', kind: 'tea_flavor', label: 'Mint', sortOrder: 4, isActive: false },
      { id: '30000000-0000-4000-8000-00000000a005', kind: 'tea_flavor', label: 'mint', sortOrder: 5, isActive: false },
    ];
    await h.render({ rows: [...flavors, ...kindRows('tea_temperature', ['Hot']), ...kindRows('shake', ['Vanilla'])] });
    const names = Array.from(byTestId('menu-inactive-tea_flavor')!.querySelectorAll(':scope > li')).map((li) =>
      rowButtons(li)[0]!.replace(/^Rename /, ''),
    );
    expect(names).toEqual(['apple', 'Banana', 'mint', 'Mint', 'Zest']);
  });
});

describe('MenuEditor: not-orderable notice and empty cards (UX §2a 3, §2c, UX-AC-B4)', () => {
  it('every kind has an active item → no notice', async () => {
    await h.render({ rows: placeholder() });
    expect(byTestId('menu-notice')).toBeNull();
    for (const kind of KINDS) expect(byTestId(`menu-empty-${kind}`), `${kind}: no empty card`).toBeNull();
  });

  it('shakes all inactive → notice "… Missing: Shakes." (static, names the center) + "No active shakes. …" card; inactive list still shown', async () => {
    const rows = placeholder({ inactive: ['Vanilla', 'Chocolate', 'Strawberry'] });
    await h.render({ rows, centerName: 'E2E Tmp 1234 menu' });
    const notice = byTestId('menu-notice');
    expect(notice, 'menu-notice').not.toBeNull();
    expect(unBang(notice!.textContent ?? '')).toBe(MCOPY.notice('E2E Tmp 1234 menu', 'Shakes'));
    expect(spokenText(notice!), 'the "!" is aria-hidden').not.toMatch(/^\s*!/);
    expect(notice!.getAttribute('role'), 'not a live region').toBeNull();
    expect(notice!.getAttribute('aria-live')).toBeNull();
    expect(norm(byTestId('menu-empty-shake')?.textContent)).toBe(MCOPY.noActive('shake'));
    expect(byTestId('menu-inactive-shake'), 'inactive shakes listed').not.toBeNull();
    expect(byTestId('menu-empty-tea_flavor')).toBeNull();
  });

  it('no temperatures and no shakes at all → "Missing: Tea temperatures and Shakes." + "No {kinds} yet. …" cards', async () => {
    await h.render({ rows: kindRows('tea_flavor', ['Ginger']) });
    expect(unBang(byTestId('menu-notice')!.textContent ?? '')).toBe(MCOPY.notice(CENTER.name, 'Tea temperatures and Shakes'));
    expect(norm(byTestId('menu-empty-tea_temperature')?.textContent)).toBe(MCOPY.emptyKind('tea_temperature'));
    expect(norm(byTestId('menu-empty-shake')?.textContent)).toBe(MCOPY.emptyKind('shake'));
    expect(activeList('shake'), 'no empty <ol> in place of the card').toBeNull();
  });

  it('new center (no rows) → "Missing: Tea flavors, Tea temperatures and Shakes." + three cards; the Add buttons stay', async () => {
    await h.render({ rows: [] });
    expect(unBang(byTestId('menu-notice')!.textContent ?? '')).toBe(MCOPY.notice(CENTER.name, 'Tea flavors, Tea temperatures and Shakes'));
    for (const kind of KINDS) {
      expect(norm(byTestId(`menu-empty-${kind}`)?.textContent), kind).toBe(MCOPY.emptyKind(kind));
      expect(ariaDisabled(btn(MCOPY.add(kind)))).toBe(false);
    }
  });

  it('tea flavors and shakes inactive-only, temperatures fine → "Missing: Tea flavors and Shakes."', async () => {
    await h.render({ rows: placeholder({ inactive: ['Ginger', 'Lemon', 'Peach', 'Vanilla', 'Chocolate', 'Strawberry'] }) });
    expect(unBang(byTestId('menu-notice')!.textContent ?? '')).toBe(MCOPY.notice(CENTER.name, 'Tea flavors and Shakes'));
    expect(norm(byTestId('menu-empty-tea_flavor')?.textContent)).toBe(MCOPY.noActive('tea_flavor'));
  });
});

describe('MenuEditor: last active item (UX §2b, UX-AC-B11, AC-B4 vt)', () => {
  it('Hot the only active temperature → "Deactivate Hot" aria-disabled, focusable, reason line under it; a press sends nothing and opens nothing', async () => {
    await h.render({ rows: placeholder({ inactive: ['Cold'] }) });
    const b = btn(MCOPY.deactivate('Hot'));
    expect(ariaDisabled(b)).toBe(true);
    expect(b.disabled, 'focusable').toBe(false);
    expect(norm(section('tea_temperature').textContent)).toContain(MCOPY.lastActive('tea_temperature'));
    expect(bodyText().split(MCOPY.lastActive('tea_temperature')).length - 1, 'the line shows once').toBe(1);
    await press(b);
    expect(allCalls()).toBe(0);
    expect(dialog(), 'no Deactivate dialog').toBeNull();
    for (const name of ['Ginger', 'Lemon', 'Peach']) expect(ariaDisabled(btn(MCOPY.deactivate(name))), `${name}: enabled`).toBe(false);
    expect(bodyText()).not.toContain(MCOPY.lastActive('tea_flavor'));
  });

  // N-2 (reviewer · 08-B B11; ux-08b §2b: aria-disabled controls stay focusable "so … screen-reader users hear why";
  // the §2a 5 pattern: the disabled control's aria-describedby points at its reason line). Red before the N-2 fix: the
  // reason line is not referenced by "Deactivate Hot" (no aria-describedby).
  /** Elements the button's aria-describedby names (ids that resolve). */
  const describers = (b: Element) =>
    (b.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);

  it('"Deactivate Hot" (only active temperature) → aria-describedby names the element holding the full reason sentence', async () => {
    await h.render({ rows: placeholder({ inactive: ['Cold'] }) });
    const b = btn(MCOPY.deactivate('Hot'));
    const reason = MCOPY.lastActive('tea_temperature');
    const els = describers(b);
    expect(els.map((el) => norm(el.textContent)), `aria-describedby of "Deactivate Hot" → "${reason}"`).toContain(reason);
    const line = els.find((el) => norm(el.textContent) === reason)!;
    expect(rowOf('Hot').contains(line), 'the reason line sits under the Hot row').toBe(true);
    expect(described(b)).toContain(reason);
  });

  it('not the only active item → Deactivate has no aria-describedby to a reason line', async () => {
    await h.render({ rows: placeholder({ inactive: ['Cold'] }) });
    for (const name of ['Ginger', 'Lemon', 'Peach', 'Vanilla', 'Chocolate', 'Strawberry']) {
      const b = btn(MCOPY.deactivate(name));
      expect(ariaDisabled(b), `${name}: enabled`).toBe(false);
      expect(b.getAttribute('aria-describedby'), `${name}: no aria-describedby`).toBeNull();
    }
    await h.rerender(placeholder());
    for (const name of ['Hot', 'Cold']) {
      expect(btn(MCOPY.deactivate(name)).getAttribute('aria-describedby'), `${name}: two active temperatures, no aria-describedby`).toBeNull();
    }
  });
});

describe('MenuEditor: kind full at 50 items, inactive included (UX §2a 5, UX-AC-B20, AC-B8 vt)', () => {
  const shakes = (active: number, inactive: number) =>
    kindRows(
      'shake',
      Array.from({ length: active + inactive }, (_, i) => `Shake ${String(i + 1).padStart(2, '0')}`),
      Array.from({ length: inactive }, (_, i) => `Shake ${String(active + i + 1).padStart(2, '0')}`),
    );

  it('48 active + 2 inactive shakes → "Add shake" aria-disabled, focusable, described by the full sentence; press → no dialog, no call; other kinds unaffected', async () => {
    await h.render({ rows: [...kindRows('tea_flavor', ['Ginger']), ...kindRows('tea_temperature', ['Hot']), ...shakes(48, 2)] });
    const add = btn(MCOPY.add('shake'));
    expect(ariaDisabled(add)).toBe(true);
    expect(add.disabled, 'focusable').toBe(false);
    expect(add.getAttribute('tabindex'), 'not removed from the tab order').not.toBe('-1');
    expect(described(add)).toBe(MCOPY.full('shake'));
    await press(add);
    expect(dialog(), 'nothing opens').toBeNull();
    expect(allCalls()).toBe(0);
    expect(ariaDisabled(btn(MCOPY.add('tea_flavor')))).toBe(false);
    expect(ariaDisabled(btn(MCOPY.add('tea_temperature')))).toBe(false);
    expect(ariaDisabled(btn(MCOPY.rename('Shake 49'))), 'Rename stays available').toBe(false);
    expect(ariaDisabled(btn(MCOPY.reactivate('Shake 50'))), 'Reactivate stays available').toBe(false);
  });

  it('49 shakes → "Add shake" enabled and not described by the full sentence', async () => {
    await h.render({ rows: [...kindRows('tea_flavor', ['Ginger']), ...kindRows('tea_temperature', ['Hot']), ...shakes(47, 2)] });
    const add = btn(MCOPY.add('shake'));
    expect(ariaDisabled(add)).toBe(false);
    expect(bodyText()).not.toContain(MCOPY.full('shake'));
  });

  it('50 tea flavors → the tea flavor sentence ("50 tea flavors")', async () => {
    const flavors = kindRows('tea_flavor', Array.from({ length: 50 }, (_, i) => `Flavor ${i + 1}`));
    await h.render({ rows: [...flavors, ...kindRows('tea_temperature', ['Hot']), ...kindRows('shake', ['Vanilla'])] });
    expect(described(btn(MCOPY.add('tea_flavor')))).toBe(MCOPY.full('tea_flavor'));
    expect(ariaDisabled(btn(MCOPY.add('shake')))).toBe(false);
  });
});

// =====================================================================================================================
describe('MenuEditor: Move up / Move down (UX §2d, UX-AC-B8, B9; API §4 moveItem, F-3)', () => {
  it('"Move Lemon up" → exactly one reorderMenuItems({idempotencyKey, centerId, kind, expectedItemIds: read order, itemIds: one swap})', async () => {
    const rows = placeholder();
    const [g, l, p] = ofKind(rows, 'tea_flavor');
    replies(reorder(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveUp('Lemon')));
    expect(reorder()).toHaveBeenCalledTimes(1);
    const s = reorderSent()[0]!;
    expect(Object.keys(s).sort()).toEqual(['centerId', 'expectedItemIds', 'idempotencyKey', 'itemIds', 'kind']);
    expect(s.idempotencyKey).toMatch(UUID_RE);
    expect(s).toEqual({ idempotencyKey: s.idempotencyKey, centerId: CENTER.id, kind: 'tea_flavor', expectedItemIds: [g!.id, l!.id, p!.id], itemIds: [l!.id, g!.id, p!.id] });
  });

  it('with an inactive item between active ones: expectedItemIds = the read order incl. inactive; itemIds = active swapped, inactive tail', async () => {
    const g = { id: '30000000-0000-4000-8000-00000000b001', kind: 'tea_flavor' as const, label: 'Ginger', sortOrder: 0, isActive: true };
    const old = { id: '30000000-0000-4000-8000-00000000b002', kind: 'tea_flavor' as const, label: 'Old leaf', sortOrder: 1, isActive: false };
    const l = { id: '30000000-0000-4000-8000-00000000b003', kind: 'tea_flavor' as const, label: 'Lemon', sortOrder: 2, isActive: true };
    const p = { id: '30000000-0000-4000-8000-00000000b004', kind: 'tea_flavor' as const, label: 'Peach', sortOrder: 3, isActive: true };
    replies(reorder(), { ok: true });
    await h.render({ rows: [g, old, l, p, ...kindRows('tea_temperature', ['Hot']), ...kindRows('shake', ['Vanilla'])] });
    await press(btn(MCOPY.moveUp('Lemon')));
    const s = reorderSent()[0]!;
    expect(s.expectedItemIds).toEqual([g.id, old.id, l.id, p.id]);
    expect(s.itemIds).toEqual([l.id, g.id, p.id, old.id]);
  });

  it('"Move Ginger down" → itemIds Lemon, Ginger, Peach; "Move Cold up" names kind tea_temperature with only its own ids', async () => {
    const rows = placeholder();
    const [g, l, p] = ofKind(rows, 'tea_flavor');
    const [hot, cold] = ofKind(rows, 'tea_temperature');
    replies(reorder(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveDown('Ginger')));
    expect(reorderSent()[0]!.itemIds).toEqual([l!.id, g!.id, p!.id]);
    await h.rerender(reordered(rows, 'tea_flavor', [l!.id, g!.id, p!.id]));
    await press(btn(MCOPY.moveUp('Cold')));
    const s = reorderSent()[1]!;
    expect(s.kind).toBe('tea_temperature');
    expect(s.expectedItemIds).toEqual([hot!.id, cold!.id]);
    expect(s.itemIds).toEqual([cold!.id, hot!.id]);
  });

  it('first "up" / last "down" (aria-disabled, moveItem null) → no call (UX-AC-B9, F-3)', async () => {
    await h.render({ rows: placeholder() });
    await press(btn(MCOPY.moveUpFirst('Ginger')));
    await press(btn(MCOPY.moveDownLast('Peach')));
    await press(btn(MCOPY.moveUpFirst('Hot')));
    await press(btn(MCOPY.moveDownLast('Strawberry')));
    expect(allCalls()).toBe(0);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('a single active item: both moves aria-disabled ("already first" and "already last"), no call', async () => {
    await h.render({ rows: [...kindRows('tea_flavor', ['Ginger']), ...kindRows('tea_temperature', ['Hot']), ...kindRows('shake', ['Vanilla'])] });
    await press(btn(MCOPY.moveUpFirst('Ginger')));
    await press(btn(MCOPY.moveDownLast('Ginger')));
    expect(allCalls()).toBe(0);
  });

  it('ok → refresh; once the re-read lands, focus is on "Move Lemon up, already first" (aria-disabled, still focused) and the announcer says "Lemon moved to position 1 of 3."', async () => {
    const rows = placeholder();
    const [g, l, p] = ofKind(rows, 'tea_flavor');
    replies(reorder(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveUp('Lemon')));
    expect(router.refresh).toHaveBeenCalled();
    await h.rerender(reordered(rows, 'tea_flavor', [l!.id, g!.id, p!.id]));
    await settle(20);
    const first = btn(MCOPY.moveUpFirst('Lemon'));
    expect(document.activeElement, 'focus on the moved item\'s button').toBe(first);
    expect(ariaDisabled(first)).toBe(true);
    const announcer = byTestId('menu-announcer');
    expect(announcer, 'menu-announcer').not.toBeNull();
    expect(norm(announcer!.textContent)).toBe(MCOPY.announce('Lemon', 1, 3));
    const live = announcer!.getAttribute('aria-live') ?? (announcer!.getAttribute('role') === 'status' ? 'polite' : null);
    expect(live, 'the announcer is polite').toBe('polite');
  });

  it('"Move Peach up" (3 → 2) → focus on "Move Peach up", announcer "Peach moved to position 2 of 3."', async () => {
    const rows = placeholder();
    const [g, l, p] = ofKind(rows, 'tea_flavor');
    replies(reorder(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveUp('Peach')));
    await h.rerender(reordered(rows, 'tea_flavor', [g!.id, p!.id, l!.id]));
    await settle(20);
    expect(document.activeElement).toBe(btn(MCOPY.moveUp('Peach')));
    expect(norm(byTestId('menu-announcer')!.textContent)).toBe(MCOPY.announce('Peach', 2, 3));
  });

  it('one write in flight: the pressed button keeps focus, every write control is aria-disabled, other presses do nothing (UX-AC-B14)', async () => {
    const rows = placeholder({ inactive: ['Cold'] });
    const held = deferred();
    replies(reorder(), held.promise);
    replies(setActive(), { ok: true });
    await h.render({ rows });
    const pressed = btn(MCOPY.moveUp('Lemon'));
    await press(pressed);
    expect(reorder()).toHaveBeenCalledTimes(1);
    expect(document.activeElement, 'focus stays on the pressed button').toBe(pressed);
    const controls = writeControls();
    expect(controls.length, 'write controls found').toBeGreaterThan(10);
    expect(controls.filter((c) => !ariaDisabled(c)).map(accName), 'every write control aria-disabled while a write is out').toEqual([]);
    await press(btn(MCOPY.moveDown('Ginger')));
    await press(btn(MCOPY.reactivate('Cold')));
    await press(btn(MCOPY.add('shake')));
    await press(btn(MCOPY.deactivate('Vanilla')));
    expect(reorder(), 'no second move').toHaveBeenCalledTimes(1);
    expect(setActive(), 'no reactivate').not.toHaveBeenCalled();
    expect(dialog(), 'no dialog opens').toBeNull();
    await act(async () => {
      held.resolve({ ok: true });
    });
    await settle();
  });

  it('a double press sends one request', async () => {
    const held = deferred();
    replies(reorder(), held.promise);
    await h.render({ rows: placeholder() });
    const b = btn(MCOPY.moveUp('Lemon'));
    await act(async () => {
      b.focus();
      b.click();
      b.click();
    });
    await settle();
    expect(reorder()).toHaveBeenCalledTimes(1);
    await act(async () => {
      held.resolve({ ok: true });
    });
    await settle();
  });

  it('two successful moves use two different keys (one key per send attempt, D-48)', async () => {
    const rows = placeholder();
    const [g, l, p] = ofKind(rows, 'tea_flavor');
    replies(reorder(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveUp('Lemon')));
    await h.rerender(reordered(rows, 'tea_flavor', [l!.id, g!.id, p!.id]));
    await press(btn(MCOPY.moveUp('Peach')));
    const [a, b] = reorderSent();
    expect(a!.idempotencyKey).toMatch(UUID_RE);
    expect(b!.idempotencyKey).toMatch(UUID_RE);
    expect(b!.idempotencyKey).not.toBe(a!.idempotencyKey);
    expect(b!.expectedItemIds, 'the second move expects the re-read order').toEqual([l!.id, g!.id, p!.id]);
  });

  for (const code of ['state_changed', 'not_found'] as const) {
    it(`${code} → nothing moved, refresh, the Tea flavors alert (role="alert", focused) reads the "Another admin changed …" copy (UX-AC-B12 vt)`, async () => {
      const rows = placeholder();
      replies(reorder(), { ok: false, code });
      await h.render({ rows });
      await press(btn(MCOPY.moveUp('Lemon')));
      expect(router.refresh).toHaveBeenCalled();
      await h.rerender(rows);
      await settle(20);
      const a = alertOf('tea_flavor');
      expect(a, 'menu-alert-tea_flavor').not.toBeNull();
      expect(a!.getAttribute('role')).toBe('alert');
      expect(section('tea_flavor').contains(a)).toBe(true);
      expect(alertText('tea_flavor')).toContain(MCOPY.stateChanged('tea_flavor'));
      expect(a!.contains(document.activeElement) || document.activeElement === a, 'focus on the alert').toBe(true);
      expect(alertText('shake'), 'other sections untouched').toBe('');
    });
  }

  it('the section alert stays after the re-read and clears at the next write in that section', async () => {
    const rows = placeholder();
    const [g, l, p] = ofKind(rows, 'tea_flavor');
    replies(reorder(), { ok: false, code: 'state_changed' }, { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveUp('Lemon')));
    await h.rerender(rows);
    expect(alertText('tea_flavor')).toContain(MCOPY.stateChanged('tea_flavor'));
    await press(btn(MCOPY.moveUp('Peach')));
    await h.rerender(reordered(rows, 'tea_flavor', [g!.id, p!.id, l!.id]));
    expect(alertText('tea_flavor'), 'cleared by the next write in the section').not.toContain(MCOPY.stateChanged('tea_flavor'));
  });

  for (const [label, reply] of [
    ['the action rejects (no answer)', new Error('e2e transport failure')],
    ["{ok:false, code:'error'} (no answer from console-admin)", { ok: false, code: 'error' }],
  ] as const) {
    it(`${label} → "! We couldn't confirm the move. Check the list and try again." in the section alert, and the list re-reads`, async () => {
      replies(reorder(), reply);
      await h.render({ rows: placeholder() });
      await press(btn(MCOPY.moveUp('Lemon')));
      expect(alertText('tea_flavor')).toContain(MCOPY.moveUnconfirmed);
      expect(alertOf('tea_flavor')!.getAttribute('role')).toBe('alert');
      expect(router.refresh, 'a lost answer may have moved the item: re-read').toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    });
  }

  it('no_change → toast "No change: the menu already shows this." and a re-read; no alert', async () => {
    replies(reorder(), { ok: false, code: 'no_change' });
    await h.render({ rows: placeholder() });
    await press(btn(MCOPY.moveUp('Lemon')));
    expect(withRole('status', MCOPY.noChange), 'toast').not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
    expect(alertText('tea_flavor')).toBe('');
  });

  for (const [code, role, copy] of [
    ['forbidden', 'center_admin', MCOPY.forbidden],
    ['center_inactive', 'center_admin', MCOPY.inactiveCa(CENTER.name)],
    ['center_inactive', 'platform_admin', MCOPY.inactivePa(CENTER.name)],
  ] as const) {
    it(`${code} (${role}) → "${copy}" with "Reload" in the section alert (UX §2c, UX-AC-B15 copy)`, async () => {
      replies(reorder(), { ok: false, code });
      await h.render({ rows: placeholder(), role });
      await press(btn(MCOPY.moveUp('Lemon')));
      const a = alertOf('tea_flavor');
      expect(alertText('tea_flavor')).toContain(copy);
      const reload = Array.from(a!.querySelectorAll('a, button')).find((x) => norm(x.textContent) === MCOPY.reload);
      expect(reload, '"Reload" control in the alert').toBeDefined();
    });
  }

  for (const [code, copy] of [
    ['rate_limited', MCOPY.rateLimited],
    ['idempotency_conflict', MCOPY.conflict],
  ] as const) {
    it(`${code} → "${copy}" in an alert`, async () => {
      replies(reorder(), { ok: false, code });
      await h.render({ rows: placeholder() });
      await press(btn(MCOPY.moveUp('Lemon')));
      expect(withRole('alert', copy)).not.toHaveLength(0);
    });
  }

  it('a Next redirect rejection is rethrown: no failure copy, the redirect error propagates', async () => {
    const e = getRedirectError('/console/access-changed', 'push' as never) as Error & { handled?: boolean };
    e.handled = true;
    reorder().mockRejectedValue(e);
    await h.render({ rows: placeholder() });
    await press(btn(MCOPY.moveUp('Lemon')));
    await settle(20);
    expect(bodyText()).not.toContain(MCOPY.moveUnconfirmed);
    expect(bodyText()).not.toContain(MCOPY.generic);
    expect(unhandled, 'the redirect rejection propagates out of the handler').toContain(e);
  });
});

describe('MenuEditor: Reactivate, one press (UX §3c, UX-AC-B10 second half)', () => {
  it('"Reactivate Peach" → setMenuItemActive({idempotencyKey, centerId, itemId, active:true}), no dialog; ok → toast, refresh, focus on "Move Peach up" once it is last in the active list', async () => {
    const rows = placeholder({ inactive: ['Peach'] });
    const p = byLabel(rows, 'Peach');
    replies(setActive(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.reactivate('Peach')));
    expect(dialog(), 'no dialog for Reactivate (UX-B3)').toBeNull();
    expect(setActive()).toHaveBeenCalledTimes(1);
    const s = activeSent()[0]!;
    expect(Object.keys(s).sort()).toEqual(['active', 'centerId', 'idempotencyKey', 'itemId']);
    expect(s).toEqual({ idempotencyKey: s.idempotencyKey, centerId: CENTER.id, itemId: p.id, active: true });
    expect(s.idempotencyKey).toMatch(UUID_RE);
    expect(withRole('status', MCOPY.reactivated('Peach')), 'toast').not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
    await h.rerender(rows.map((r) => (r.id === p.id ? { ...r, isActive: true, sortOrder: 3 } : r)));
    await settle(20);
    expect(activeNames('tea_flavor', rows)).toEqual(['Ginger', 'Lemon', 'Peach']);
    expect(document.activeElement, 'focus on "Move Peach up"').toBe(btn(MCOPY.moveUp('Peach')));
  });

  it('no_change (another admin already reactivated it) → toast "No change: the menu already shows this.", refresh', async () => {
    replies(setActive(), { ok: false, code: 'no_change' });
    await h.render({ rows: placeholder({ inactive: ['Peach'] }) });
    await press(btn(MCOPY.reactivate('Peach')));
    expect(withRole('status', MCOPY.noChange)).not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
  });

  it('while the reactivate is out, every write control is aria-disabled and a second press sends nothing', async () => {
    const held = deferred();
    replies(setActive(), held.promise);
    await h.render({ rows: placeholder({ inactive: ['Peach', 'Cold'] }) });
    await press(btn(MCOPY.reactivate('Peach')));
    expect(writeControls().filter((c) => !ariaDisabled(c)).map(accName)).toEqual([]);
    await press(btn(MCOPY.reactivate('Cold')));
    await press(btn(MCOPY.moveUp('Lemon')));
    expect(setActive()).toHaveBeenCalledTimes(1);
    expect(reorder()).not.toHaveBeenCalled();
    await act(async () => {
      held.resolve({ ok: true });
    });
    await settle();
  });
});

describe('MenuEditor: offline (UX §2a 4, §2c, UX-AC-B13 vt half)', () => {
  it('offline → "Connect to the internet to change the menu." once; every write control aria-disabled; presses send nothing; online again → enabled', async () => {
    await h.render({ rows: placeholder({ inactive: ['Peach'] }) });
    expect(bodyText()).not.toContain(MCOPY.offlineLine);
    await goOffline();
    expect(bodyText().split(MCOPY.offlineLine).length - 1, 'the line shows once').toBe(1);
    expect(writeControls().filter((c) => !ariaDisabled(c)).map(accName)).toEqual([]);
    await press(btn(MCOPY.moveUp('Lemon')));
    await press(btn(MCOPY.reactivate('Peach')));
    await press(btn(MCOPY.add('tea_flavor')));
    await press(btn(MCOPY.rename('Ginger')));
    await press(btn(MCOPY.deactivate('Ginger')));
    expect(allCalls()).toBe(0);
    expect(dialog()).toBeNull();
    await goOffline(true);
    expect(bodyText()).not.toContain(MCOPY.offlineLine);
    expect(ariaDisabled(btn(MCOPY.moveUp('Lemon')))).toBe(false);
    expect(ariaDisabled(btn(MCOPY.add('tea_flavor')))).toBe(false);
  });
});

// =====================================================================================================================
// 10 S8 (W-CONSOLE): the fourth section "Shake ice" (10 ux.md §5, §6 I13–I18; spec AC-24; UX-AC-18, 19, 20; D-68).
// Ice is optional: no last-active rule, never listed in the missing-kinds notice, its empty card is not a warning.
// The shared harness (`test-utils/menu-dom.ts`, three kinds) is unchanged: the ice kind, its rows and copy live here.
// Copy typed from ux.md §6 (never imported). testIDs (tester list for the builder): `menu-empty-shake_ice` (the dashed
// empty card, existing `menu-empty-{kind}` pattern) and `menu-last-ice-note` (the I18 <p> in the Deactivate dialog).
// Red before S8's code: no "Shake ice" h2 / section (MENU_ITEM_KINDS has three kinds).
// =====================================================================================================================
describe('10 S8 MenuEditor: Shake ice section (ux §5, UX-AC-18, 19, 20)', () => {
  const ICE = 'shake_ice' as unknown as Kind;
  const ICE_COPY = {
    heading: 'Shake ice',
    help: 'Optional. While at least one is active, members and staff choose one with every shake; with one active option it is chosen for them. With none active, nobody is asked about ice.',
    add: 'Add ice option',
    activeList: 'Active ice options, in the order members see them',
    inactiveH3: 'Inactive ice options',
    emptyNone: "No ice options \u2014 members won't be asked.",
    emptyInactive: "No active ice options \u2014 members won't be asked. Reactivate one to ask them again.",
    lastNote: "It is the last active ice option, so members and staff won't be asked about ice.",
    mustStay: /must stay active/,
    added: (n: string) => `${n} added to ice options.`,
    deactivated: (n: string) => `${n} deactivated. Members can no longer choose it.`,
  };
  const iceRows = (labels: string[], inactive: string[] = []) => kindRows(ICE, labels, inactive);
  const iceSection = (): HTMLElement => {
    const h2 = Array.from(document.querySelectorAll('h2')).find((x) => !x.closest('dialog') && norm(x.textContent) === ICE_COPY.heading);
    expect(h2, 'h2 "Shake ice"').toBeDefined();
    const sec = h2!.closest('section');
    expect(sec, 'h2 "Shake ice" sits in a <section>').not.toBeNull();
    return sec as HTMLElement;
  };
  const iceList = () => document.querySelector(`ol[aria-label="${ICE_COPY.activeList}"]`) as HTMLOListElement | null;
  const emptyCard = () => byTestId('menu-empty-shake_ice');

  it('UX-AC-18: the fourth section after Shakes: <section> labelled by its h2 "Shake ice" (tabIndex -1), I14 help, "Add ice option" enabled', async () => {
    await h.render({ rows: placeholder() });
    const sections = Array.from(document.querySelectorAll('section')).filter((x) => !x.closest('dialog'));
    expect(sections.map((x) => norm(x.querySelector('h2')?.textContent))).toEqual(['Tea flavors', 'Tea temperatures', 'Shakes', 'Shake ice']);
    const sec = iceSection();
    const h2 = sec.querySelector('h2')!;
    expect(h2.id).not.toBe('');
    expect(sec.getAttribute('aria-labelledby'), 'section aria-labelledby → its h2').toBe(h2.id);
    expect(h2.getAttribute('tabindex')).toBe('-1');
    expect(norm(sec.textContent)).toContain(ICE_COPY.help);
    const add = btn(ICE_COPY.add);
    expect(sec.contains(add), '"Add ice option" in the Shake ice section').toBe(true);
    expect(ariaDisabled(add)).toBe(false);
    // The section follows Shakes in the DOM (enum order).
    expect(section('shake').compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('UX-AC-19: no ice items → menu-empty-shake_ice is exactly I16 (no "!", no lime), no <ol>; no missing-kinds notice (other kinds active)', async () => {
    await h.render({ rows: placeholder() });
    const card = emptyCard();
    expect(card, 'menu-empty-shake_ice').not.toBeNull();
    expect(iceSection().contains(card)).toBe(true);
    expect(norm(card!.textContent)).toBe(ICE_COPY.emptyNone);
    expect(card!.textContent ?? '').not.toContain('!');
    expect(card!.className, 'not a warning: no lime fill').not.toMatch(/\blime\b|bg-lime/);
    expect(card!.getAttribute('role'), 'not an alert').toBeNull();
    expect(iceList(), 'no empty <ol> in place of the card').toBeNull();
    expect(byTestId('menu-notice'), 'ice is optional: no notice').toBeNull();
    expect(bodyText()).not.toMatch(ICE_COPY.mustStay);
  });

  it('UX-AC-19: only inactive ice items → I17 card; "Inactive ice options" list with Rename + Reactivate; still no notice', async () => {
    const rows = [...placeholder(), ...iceRows(['With ice', 'Without ice'], ['With ice', 'Without ice'])];
    await h.render({ rows });
    expect(norm(emptyCard()?.textContent)).toBe(ICE_COPY.emptyInactive);
    expect(emptyCard()!.textContent ?? '').not.toContain('!');
    const sec = iceSection();
    expect(Array.from(sec.querySelectorAll('h3')).map((x) => norm(x.textContent))).toEqual([ICE_COPY.inactiveH3]);
    const ul = byTestId('menu-inactive-shake_ice');
    expect(ul, 'menu-inactive-shake_ice').not.toBeNull();
    expect(sec.contains(ul)).toBe(true);
    expect(rowButtons(ul!.querySelectorAll('li')[0]!)).toEqual([MCOPY.rename('With ice'), MCOPY.reactivate('With ice')]);
    expect(byTestId('menu-notice')).toBeNull();
  });

  it('UX-AC-19 / ux §5.3: a new center (no rows) → the notice lists only the three required kinds; the ice card shows I16', async () => {
    await h.render({ rows: [] });
    expect(unBang(byTestId('menu-notice')!.textContent ?? '')).toBe(MCOPY.notice(CENTER.name, 'Tea flavors, Tea temperatures and Shakes'));
    expect(norm(emptyCard()?.textContent)).toBe(ICE_COPY.emptyNone);
    expect(ariaDisabled(btn(ICE_COPY.add))).toBe(false);
  });

  it('ux §5.3: three required kinds active and every ice item inactive → no notice', async () => {
    await h.render({ rows: [...placeholder(), ...iceRows(['With ice'], ['With ice'])] });
    expect(byTestId('menu-notice')).toBeNull();
  });

  it('ux §5.1: active ice items in <ol aria-label="Active ice options, …">, rows Move up → Move down → Rename → Deactivate', async () => {
    const rows = [...placeholder(), ...iceRows(['With ice', 'Without ice'])];
    await h.render({ rows });
    const ol = iceList();
    expect(ol, `<ol aria-label="${ICE_COPY.activeList}">`).not.toBeNull();
    expect(iceSection().contains(ol)).toBe(true);
    const lis = Array.from(ol!.querySelectorAll(':scope > li'));
    expect(lis).toHaveLength(2);
    expect(rowButtons(lis[0]!)).toEqual([MCOPY.moveUpFirst('With ice'), MCOPY.moveDown('With ice'), MCOPY.rename('With ice'), MCOPY.deactivate('With ice')]);
    expect(rowButtons(lis[1]!)).toEqual([MCOPY.moveUp('Without ice'), MCOPY.moveDownLast('Without ice'), MCOPY.rename('Without ice'), MCOPY.deactivate('Without ice')]);
    expect(emptyCard(), 'no empty card while ice is active').toBeNull();
  });

  it('UX-AC-20: the only active ice item → "Deactivate Without ice" enabled (no aria-disabled, no aria-describedby), no "must stay active" line', async () => {
    await h.render({ rows: [...placeholder(), ...iceRows(['Without ice'])] });
    const b = btn(MCOPY.deactivate('Without ice'));
    expect(ariaDisabled(b)).toBe(false);
    expect(b.getAttribute('aria-describedby')).toBeNull();
    expect(norm(iceSection().textContent)).not.toMatch(ICE_COPY.mustStay);
    expect(bodyText()).not.toMatch(ICE_COPY.mustStay);
    // The other kinds keep their rule (a one-item kind elsewhere is still aria-disabled).
    await h.rerender([...placeholder({ inactive: ['Cold'] }), ...iceRows(['Without ice'])]);
    expect(ariaDisabled(btn(MCOPY.deactivate('Hot')))).toBe(true);
    expect(ariaDisabled(btn(MCOPY.deactivate('Without ice')))).toBe(false);
  });

  it('UX-AC-20 / I18: Deactivate on the only active ice item → the dialog adds <p data-testid="menu-last-ice-note"> I18 after the consequence; Cancel sends nothing', async () => {
    await h.render({ rows: [...placeholder(), ...iceRows(['Without ice'])] });
    await press(btn(MCOPY.deactivate('Without ice')));
    const d = dialog();
    expect(d, 'the Deactivate dialog opens (no last-active block for ice)').not.toBeNull();
    expect(norm(d!.querySelector('h2')?.textContent)).toBe(MCOPY.deactivateTitle('Without ice'));
    const consequence = MCOPY.deactivateConsequence('Without ice', CENTER.name);
    expect(norm(d!.textContent)).toContain(consequence);
    const note = byTestId('menu-last-ice-note');
    expect(note, 'menu-last-ice-note').not.toBeNull();
    expect(note!.tagName).toBe('P');
    expect(d!.contains(note)).toBe(true);
    expect(norm(note!.textContent)).toBe(ICE_COPY.lastNote);
    const text = norm(d!.textContent);
    expect(text.indexOf(ICE_COPY.lastNote), 'I18 follows the consequence').toBeGreaterThan(text.indexOf(consequence));
    expect(note!.textContent ?? '').not.toContain('!');
    expect(dialogButtons().map((x) => norm(x.textContent))).toEqual([MCOPY.deactivateBtn, MCOPY.cancel]);
    await press(dialogBtn(MCOPY.cancel));
    expect(dialog()).toBeNull();
    expect(allCalls()).toBe(0);
  });

  it('I18 only for the last active ice option: two active ice items, or another kind → no menu-last-ice-note', async () => {
    await h.render({ rows: [...placeholder(), ...iceRows(['With ice', 'Without ice'], [])] });
    await press(btn(MCOPY.deactivate('With ice')));
    expect(dialog()).not.toBeNull();
    expect(byTestId('menu-last-ice-note')).toBeNull();
    expect(norm(dialog()!.textContent)).not.toContain(ICE_COPY.lastNote);
    await press(dialogBtn(MCOPY.cancel));
    await press(btn(MCOPY.deactivate('Lemon')));
    expect(dialog()).not.toBeNull();
    expect(byTestId('menu-last-ice-note')).toBeNull();
    await press(dialogBtn(MCOPY.cancel));
    // One active + one inactive ice item: the active one is the last active → the note shows.
    await h.rerender([...placeholder(), ...iceRows(['With ice', 'Without ice'], ['With ice'])]);
    await press(btn(MCOPY.deactivate('Without ice')));
    expect(norm(byTestId('menu-last-ice-note')?.textContent)).toBe(ICE_COPY.lastNote);
    await press(dialogBtn(MCOPY.cancel));
  });

  it('UX-AC-20: confirming the last ice deactivate → setMenuItemActive({…, active:false}) at the page center; toast; the re-read shows I17 and "Inactive ice options"', async () => {
    const rows = [...placeholder(), ...iceRows(['Without ice'])];
    const ice = byLabel(rows, 'Without ice');
    replies(setActive(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.deactivate('Without ice')));
    await press(dialogBtn(MCOPY.deactivateBtn));
    expect(setActive()).toHaveBeenCalledTimes(1);
    const sent = activeSent()[0]!;
    expect(sent).toEqual({ idempotencyKey: sent.idempotencyKey, centerId: CENTER.id, itemId: ice.id, active: false });
    expect(sent.idempotencyKey).toMatch(UUID_RE);
    expect(dialog()).toBeNull();
    expect(withRole('status', ICE_COPY.deactivated('Without ice'))).not.toHaveLength(0);
    await h.rerender(rows.map((r) => (r.id === ice.id ? { ...r, isActive: false } : r)));
    await settle(20);
    expect(norm(emptyCard()?.textContent)).toBe(ICE_COPY.emptyInactive);
    expect(byTestId('menu-inactive-shake_ice')?.textContent ?? '').toContain('Without ice');
    expect(byTestId('menu-notice')).toBeNull();
  });

  it('ux §5.1: "Move Without ice up" → one reorderMenuItems with kind "shake_ice" and only the ice ids', async () => {
    const rows = [...placeholder(), ...iceRows(['With ice', 'Without ice'])];
    const [w, wo] = [byLabel(rows, 'With ice'), byLabel(rows, 'Without ice')];
    replies(reorder(), { ok: true });
    await h.render({ rows });
    await press(btn(MCOPY.moveUp('Without ice')));
    expect(reorder()).toHaveBeenCalledTimes(1);
    const sent = reorderSent()[0]!;
    expect(sent).toEqual({
      idempotencyKey: sent.idempotencyKey,
      centerId: CENTER.id,
      kind: 'shake_ice',
      expectedItemIds: [w.id, wo.id],
      itemIds: [wo.id, w.id],
    });
  });

  it('UX-AC-26: no colour-only signal or glyph on the ice texts (no "!" or icon in the empty card, the note is plain text)', async () => {
    await h.render({ rows: [...placeholder(), ...iceRows(['With ice'], ['With ice'])] });
    expect(emptyCard(), 'menu-empty-shake_ice').not.toBeNull();
    const card = emptyCard()!;
    expect(norm(card.textContent)).toBe(ICE_COPY.emptyInactive);
    expect(card.querySelectorAll('[aria-hidden="true"]'), 'no hidden glyph in the ice empty card').toHaveLength(0);
    expect(card.querySelectorAll('svg, img')).toHaveLength(0);
  });
});

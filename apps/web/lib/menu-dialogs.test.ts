// @vitest-environment jsdom
// 08-B B9 (batch W2; plan B9 "tests first"; spec-08b API §5 (R-B7A: `MenuActionResult` + `menuErrorCopy`), D-48 as
// 07 amended; ux-08b.md §0 4–6, §3a–§3d, §7; Test strategy §3a UX-AC-B6, B7, B10 (Deactivate half), B12 (rename),
// B13 (keys), B14 (dialogs), B15 (CA/PA copy), B18 (dialog focus), B20 (dialog alert); AC-B7, AC-B8 vt).
// The Add / Rename dialog (`components/console/MenuItemDialog.tsx`, `MenuItemDialog`) and the Deactivate confirm
// (`components/console/DeactivateMenuItemDialog.tsx`, `DeactivateMenuItemDialog`), exercised through the real
// `MenuEditor` that opens them (P-B6 props are the builder's; the editor alone knows the center name and role, so every
// behaviour is asserted from the page the admin sees, never from a hand-built prop set). Server actions and
// next/navigation are mocked; the refresh is simulated by re-rendering the editor with the rows the next read returns.
// Copy typed from ux-08b.md §7 (never imported). Fixture-style ids, the placeholder menu, no phone, no member data.
// Red at the test commit: the dialog modules do not exist ("Cannot find module" from load()), and until B8 the editor
// does not exist either.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { getRedirectError } from 'next/dist/client/components/redirect';
import {
  CENTER,
  EditorHarness,
  MCOPY,
  UUID_RE,
  accName,
  ariaDisabled,
  bodyText,
  btn,
  byLabel,
  byTestId,
  deferred,
  described,
  dialog,
  dialogBtn,
  dialogButtons,
  escape,
  goOffline,
  h2Of,
  installDialogPolyfill,
  kindRows,
  nameInput,
  norm,
  placeholder,
  press,
  setOnline,
  setValue,
  settle,
  tick,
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
const add = () => vi.mocked(actions.addMenuItem);
const rename = () => vi.mocked(actions.renameMenuItem);
const setActive = () => vi.mocked(actions.setMenuItemActive);
type AddSent = { idempotencyKey: string; centerId: string; kind: Kind; label: string };
type RenameSent = { idempotencyKey: string; centerId: string; itemId: string; expectedLabel: string; label: string };
type ActiveSent = { idempotencyKey: string; centerId: string; itemId: string; active: boolean };
const addSent = (): AddSent[] => add().mock.calls.map((c) => c[0] as unknown as AddSent);
const renameSent = (): RenameSent[] => rename().mock.calls.map((c) => c[0] as unknown as RenameSent);
const activeSent = (): ActiveSent[] => setActive().mock.calls.map((c) => c[0] as unknown as ActiveSent);
const allCalls = () =>
  add().mock.calls.length + rename().mock.calls.length + setActive().mock.calls.length + vi.mocked(actions.reorderMenuItems).mock.calls.length;

function replies(mock: ReturnType<typeof add> | ReturnType<typeof rename> | ReturnType<typeof setActive>, ...rs: Reply[]) {
  let i = 0;
  (mock as unknown as { mockImplementation: (f: () => Promise<unknown>) => void }).mockImplementation(async () => {
    const r = rs[Math.min(i, rs.length - 1)]!;
    i += 1;
    if (r instanceof Error) throw r;
    return (await r) as never;
  });
}

const ITEM_DIALOG: string = '@/components/console/MenuItemDialog';
const DEACTIVATE_DIALOG: string = '@/components/console/DeactivateMenuItemDialog';

let h: EditorHarness;
let unhandled: unknown[];
let savedListeners: NodeJS.UnhandledRejectionListener[];
let sawGeneric: boolean;
let observer: MutationObserver;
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
  sawGeneric = false;
  observer = new MutationObserver(() => {
    if (document.body.textContent?.includes(MCOPY.generic)) sawGeneric = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
});

afterEach(async () => {
  observer.disconnect();
  await h.unmount();
  document.body.innerHTML = '';
  setOnline(true);
  process.removeListener('unhandledRejection', recordUnhandled);
  for (const l of savedListeners) process.on('unhandledRejection', l);
});

// ---- helpers ----
const dialogTitle = () => norm(dialog()?.querySelector('h2')?.textContent);
const dialogText = () => norm(dialog()?.textContent);
async function type(value: string) {
  await act(async () => setValue(nameInput(), value));
}
async function openAdd(kind: Kind = 'tea_flavor') {
  await press(btn(MCOPY.add(kind)));
  expect(dialog(), `"${MCOPY.add(kind)}" opens a dialog`).not.toBeNull();
}
async function openRename(name: string) {
  await press(btn(MCOPY.rename(name)));
  expect(dialog(), `"${MCOPY.rename(name)}" opens a dialog`).not.toBeNull();
}
async function openDeactivate(name: string) {
  await press(btn(MCOPY.deactivate(name)));
  expect(dialog(), `"${MCOPY.deactivate(name)}" opens a dialog`).not.toBeNull();
}
/** The field error under the Name input: aria-invalid + the error text in aria-describedby. */
function fieldError(): string {
  const input = nameInput();
  expect(input.getAttribute('aria-invalid'), 'aria-invalid="true"').toBe('true');
  return described(input);
}
const alertOf = (kind: Kind) => byTestId(`menu-alert-${kind}`);
const alertText = (kind: Kind) => unBang(alertOf(kind)?.textContent ?? '');
const dialogAlert = () => Array.from(dialog()?.querySelectorAll('[role="alert"]') ?? []).find((el) => norm(el.textContent) !== '') ?? null;
function keysOf(sent: { idempotencyKey: string }[]): [string, string] {
  expect(sent.length, 'two sends').toBe(2);
  expect(sent[0]!.idempotencyKey).toMatch(UUID_RE);
  expect(sent[1]!.idempotencyKey).toMatch(UUID_RE);
  return [sent[0]!.idempotencyKey, sent[1]!.idempotencyKey];
}

// =====================================================================================================================
describe('dialog modules (P-B6)', () => {
  it('MenuItemDialog and DeactivateMenuItemDialog are exported client components', async () => {
    const a = (await import(/* @vite-ignore */ ITEM_DIALOG)) as Record<string, unknown>;
    const d = (await import(/* @vite-ignore */ DEACTIVATE_DIALOG)) as Record<string, unknown>;
    expect(a.MenuItemDialog ?? a.default, `${ITEM_DIALOG} exports MenuItemDialog`).toBeTypeOf('function');
    expect(d.DeactivateMenuItemDialog ?? d.default, `${DEACTIVATE_DIALOG} exports DeactivateMenuItemDialog`).toBeTypeOf('function');
  });
});

describe('Add dialog: layout and focus (UX §3a, UX-AC-B18 vt half)', () => {
  for (const kind of ['tea_flavor', 'tea_temperature', 'shake'] as const) {
    it(`"${MCOPY.add(kind)}" → title (h2, tabIndex -1) "${MCOPY.add(kind)}", consequence, "Name" with help in aria-describedby, focus on Name; buttons Add then Cancel`, async () => {
      await h.render({ rows: placeholder() });
      await openAdd(kind);
      expect(dialogTitle()).toBe(MCOPY.add(kind));
      expect(dialog()!.querySelector('h2')!.getAttribute('tabindex')).toBe('-1');
      expect(dialog()!.getAttribute('aria-labelledby'), 'the dialog is named by its title').toBe(dialog()!.querySelector('h2')!.id);
      expect(dialogText()).toContain(MCOPY.addConsequence);
      const input = nameInput();
      expect(document.activeElement, 'initial focus on Name').toBe(input);
      expect(input.value).toBe('');
      expect(input.getAttribute('autocomplete')).toBe('off');
      expect(input.hasAttribute('maxlength'), 'no maxLength: pasted text is never cut silently').toBe(false);
      expect(described(input)).toContain(MCOPY.nameHelp);
      expect(dialogButtons().map((b) => norm(b.textContent))).toEqual([MCOPY.addBtn, MCOPY.cancel]);
    });
  }

  it('Cancel closes and sends nothing; Esc closes; focus returns to "Add tea flavor"', async () => {
    await h.render({ rows: placeholder() });
    await openAdd();
    await press(dialogBtn(MCOPY.cancel));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(btn(MCOPY.add('tea_flavor')));
    await openAdd();
    await escape();
    expect(dialog()).toBeNull();
    expect(allCalls()).toBe(0);
  });
});

describe('Add dialog: client checks before any call (UX §3a, UX-AC-B6, AC-B7 vt)', () => {
  const long41 = 'x'.repeat(41);
  for (const [label, typed, want] of [
    ['empty', '', MCOPY.enterName],
    ['spaces only', '    ', MCOPY.enterName],
    ['41 characters', long41, MCOPY.tooLong],
    ['41 emoji (code points, not UTF-16 units)', '😀'.repeat(41), MCOPY.tooLong],
    ['"ginger" (Ginger active)', 'ginger', MCOPY.dupActive('tea_flavor', 'ginger')],
    ['" GINGER " (trimmed, case-folded)', ' GINGER ', MCOPY.dupActive('tea_flavor', 'GINGER')],
    ['"peach" (Peach inactive)', 'peach', MCOPY.dupInactive('peach')],
  ] as const) {
    it(`${label} → "${want}" under the field, aria-invalid, focus stays in the field, nothing sent`, async () => {
      await h.render({ rows: placeholder({ inactive: ['Peach'] }) });
      await openAdd();
      await type(typed);
      await press(dialogBtn(MCOPY.addBtn));
      expect(allCalls(), 'nothing sent').toBe(0);
      expect(dialog(), 'the dialog stays open').not.toBeNull();
      expect(fieldError()).toContain(want);
      expect(document.activeElement).toBe(nameInput());
    });
  }

  it('40 emoji (40 code points) is not "too long"', async () => {
    replies(add(), { ok: true, itemId: '30000000-0000-4000-8000-0000000000f1' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('😀'.repeat(40));
    await press(dialogBtn(MCOPY.addBtn));
    expect(add()).toHaveBeenCalledTimes(1);
  });

  it('a phone-like name → "Use 1 to 40 characters, without phone numbers." under the field (from the client rule or the action\'s invalid_name)', async () => {
    replies(add(), { ok: false, code: 'invalid_name' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Call +919000000999');
    await press(dialogBtn(MCOPY.addBtn));
    expect(fieldError()).toContain(MCOPY.invalidName);
    expect(dialog()).not.toBeNull();
  });

  it('"Ginger" in Shakes is not a duplicate (the check is per kind)', async () => {
    replies(add(), { ok: true, itemId: '30000000-0000-4000-8000-0000000000f2' });
    await h.render({ rows: placeholder() });
    await openAdd('shake');
    await type('Ginger');
    await press(dialogBtn(MCOPY.addBtn));
    expect(add()).toHaveBeenCalledTimes(1);
    expect(addSent()[0]!.kind).toBe('shake');
  });

  it('"Café" with "CAFÉ" in the list is not flagged (ASCII fold only, R-T5); the server decides', async () => {
    replies(add(), { ok: true, itemId: '30000000-0000-4000-8000-0000000000f3' });
    await h.render({ rows: [...kindRows('tea_flavor', ['CAFÉ']), ...kindRows('tea_temperature', ['Hot']), ...kindRows('shake', ['Vanilla'])] });
    await openAdd();
    await type('Café');
    await press(dialogBtn(MCOPY.addBtn));
    expect(add()).toHaveBeenCalledTimes(1);
  });
});

describe('Add dialog: send and results (UX §3a, §3d, UX-AC-B5 vt half, B20)', () => {
  it('"  Mint " → one addMenuItem({idempotencyKey, centerId, kind, label}); ok → closes, toast "Mint added to tea flavors.", refresh, focus on "Add tea flavor"', async () => {
    replies(add(), { ok: true, itemId: '30000000-0000-4000-8000-0000000000f4' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('  Mint ');
    await press(dialogBtn(MCOPY.addBtn));
    expect(add()).toHaveBeenCalledTimes(1);
    const s = addSent()[0]!;
    expect(Object.keys(s).sort()).toEqual(['centerId', 'idempotencyKey', 'kind', 'label']);
    expect(s.idempotencyKey).toMatch(UUID_RE);
    expect(s.centerId, 'the page\'s center, explicitly (D-30)').toBe(CENTER.id);
    expect(s.kind).toBe('tea_flavor');
    expect(s.label.trim(), 'the typed name (the action trims it)').toBe('Mint');
    expect(dialog(), 'closed').toBeNull();
    expect(withRole('status', MCOPY.added('Mint', 'tea_flavor')), 'toast').not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
    expect(document.activeElement).toBe(btn(MCOPY.add('tea_flavor')));
  });

  it('busy: "Saving…", Cancel disabled, Esc ignored; a double click sends one request; every page write control aria-disabled (UX-AC-B14)', async () => {
    const held = deferred();
    replies(add(), held.promise);
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    const primary = dialogBtn(MCOPY.addBtn);
    await act(async () => {
      primary.click();
      primary.click();
      await tick();
    });
    await settle();
    expect(add(), 'one request for a double click').toHaveBeenCalledTimes(1);
    expect(dialogText()).toContain(MCOPY.saving);
    expect(dialogBtn(MCOPY.cancel).disabled, 'Cancel disabled while saving').toBe(true);
    await escape();
    expect(dialog(), 'Esc does not close while saving').not.toBeNull();
    const saving = dialogButtons().find((b) => norm(b.textContent) === MCOPY.saving);
    if (saving) await press(saving);
    expect(add()).toHaveBeenCalledTimes(1);
    expect(writeControls().filter((c) => !ariaDisabled(c)).map(accName), 'page write controls aria-disabled').toEqual([]);
    await act(async () => {
      held.resolve({ ok: true, itemId: '30000000-0000-4000-8000-0000000000f5' });
    });
    await settle();
  });

  it('server name_taken (a race) → the duplicate copy under the field, focus on the field; dialog stays', async () => {
    replies(add(), { ok: false, code: 'name_taken', itemId: '30000000-0000-4000-8000-0000000000f6' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    expect(dialog()).not.toBeNull();
    expect(fieldError()).toMatch(/There is already a tea flavor called Mint\.|Mint is already on the list but inactive\. Reactivate it instead\./);
    expect(document.activeElement).toBe(nameInput());
  });

  // N-1 (reviewer · 08-B B11; ux-08b §3d `name_taken` → the §3a duplicate copy for the clashing item; spec AC-B6
  // `{itemId}` of the clashing item). The page read Peach (inactive) / Ginger (active); another admin then renamed it to
  // "Mango", so the client check passes and the server answers name_taken naming that item. Pins at the dialog level
  // (the action is mocked here, so these pass once `itemId` is in the mocked reply); the red half of N-1 is
  // `console-admin-menu-codes.test.ts` and `menu-name-taken-chain.test.ts` (the id never reached the dialog).
  for (const [who, inactive, want] of [
    ['Peach (inactive on the page)', ['Peach'], MCOPY.dupInactive('Mango')],
    ['Ginger (active on the page)', [], MCOPY.dupActive('tea_flavor', 'Mango')],
  ] as const) {
    it(`server name_taken {itemId} of ${who}, renamed "Mango" elsewhere → "${want}" under the field, focus on the field; dialog stays`, async () => {
      const rows = placeholder({ inactive: [...inactive] });
      const clash = rows.find((r) => r.kind === 'tea_flavor' && r.label === who.split(' ')[0])!;
      replies(add(), { ok: false, code: 'name_taken', itemId: clash.id });
      await h.render({ rows });
      await openAdd();
      await type('Mango');
      await press(dialogBtn(MCOPY.addBtn));
      expect(add(), 'the client check let it through').toHaveBeenCalledTimes(1);
      expect(dialog()).not.toBeNull();
      expect(fieldError()).toContain(want);
      expect(document.activeElement).toBe(nameInput());
    });
  }

  it('server invalid_name → "Use 1 to 40 characters, without phone numbers." under the field', async () => {
    replies(add(), { ok: false, code: 'invalid_name' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    expect(fieldError()).toContain(MCOPY.invalidName);
  });

  it('menu_full → dialog alert (focused) "This list is full: 50 shakes, …"; primary stays aria-disabled and sends nothing; Cancel closes and re-reads (UX-AC-B20)', async () => {
    replies(add(), { ok: false, code: 'menu_full', kind: 'shake', limit: 50 });
    await h.render({ rows: placeholder() });
    await openAdd('shake');
    await type('Mango');
    await press(dialogBtn(MCOPY.addBtn));
    const a = dialogAlert();
    expect(a, 'a dialog alert').not.toBeNull();
    expect(unBang(a!.textContent ?? '')).toContain(MCOPY.full('shake'));
    expect(a!.contains(document.activeElement) || document.activeElement === a, 'focus on the alert').toBe(true);
    const primary = dialogButtons()[0]!;
    expect(ariaDisabled(primary) || primary.disabled, 'primary disabled').toBe(true);
    await press(primary);
    expect(add()).toHaveBeenCalledTimes(1);
    vi.mocked(router.refresh).mockClear();
    await press(dialogBtn(MCOPY.cancel));
    expect(dialog()).toBeNull();
    expect(router.refresh, 'the page re-reads on close').toHaveBeenCalled();
  });

  for (const [code, copy] of [
    ['rate_limited', MCOPY.rateLimited],
    ['idempotency_conflict', MCOPY.conflict],
  ] as const) {
    it(`${code} → "${copy}" in an alert`, async () => {
      replies(add(), { ok: false, code });
      await h.render({ rows: placeholder() });
      await openAdd();
      await type('Mint');
      await press(dialogBtn(MCOPY.addBtn));
      expect(withRole('alert', copy)).not.toHaveLength(0);
    });
  }

  for (const [code, role, copy] of [
    ['forbidden', 'center_admin', MCOPY.forbidden],
    ['center_inactive', 'center_admin', MCOPY.inactiveCa(CENTER.name)],
    ['center_inactive', 'platform_admin', MCOPY.inactivePa(CENTER.name)],
  ] as const) {
    it(`${code} (${role}) → "${copy}" with "Reload" (UX §2c, UX-AC-B15)`, async () => {
      replies(add(), { ok: false, code });
      await h.render({ rows: placeholder(), role });
      await openAdd();
      await type('Mint');
      await press(dialogBtn(MCOPY.addBtn));
      const alerts = withRole('alert', copy);
      expect(alerts, `"${copy}" in an alert`).not.toHaveLength(0);
      const reload = alerts.flatMap((a) => Array.from(a.querySelectorAll('a, button'))).find((x) => norm(x.textContent) === MCOPY.reload);
      expect(reload, '"Reload" with it').toBeDefined();
      expect(sawGeneric).toBe(false);
    });
  }

  it("{ok:false, code:'error'} → \"Something went wrong. Try again.\" in the dialog; pressing Add again re-sends the SAME key (no answer, D-48)", async () => {
    replies(add(), { ok: false, code: 'error' }, { ok: true, itemId: '30000000-0000-4000-8000-0000000000f7' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    expect(unBang(dialogAlert()?.textContent ?? '')).toContain(MCOPY.generic);
    await press(dialogBtn(MCOPY.addBtn));
    const [a, b] = keysOf(addSent());
    expect(b, 'same key after no answer').toBe(a);
  });

  it('the action rejects (network) → generic error; the unchanged retry sends the SAME key', async () => {
    replies(add(), new Error('e2e transport failure'), { ok: true, itemId: '30000000-0000-4000-8000-0000000000f8' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    expect(bodyText()).toContain(MCOPY.generic);
    await press(dialogBtn(MCOPY.addBtn));
    const [a, b] = keysOf(addSent());
    expect(b).toBe(a);
    expect(unhandled).toEqual([]);
  });

  it('no answer, then an edited name → a NEW key (UX-AC-B13)', async () => {
    replies(add(), new Error('e2e transport failure'), { ok: true, itemId: '30000000-0000-4000-8000-0000000000f9' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    await type('Mint leaf');
    await press(dialogBtn(MCOPY.addBtn));
    const [a, b] = keysOf(addSent());
    expect(b, 'new key once the value changed').not.toBe(a);
  });

  it('a definite answer (name_taken), then an edited name → a NEW key', async () => {
    replies(add(), { ok: false, code: 'name_taken', itemId: '30000000-0000-4000-8000-0000000000fa' }, { ok: true, itemId: '30000000-0000-4000-8000-0000000000fb' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    await type('Mint leaf');
    await press(dialogBtn(MCOPY.addBtn));
    const [a, b] = keysOf(addSent());
    expect(b).not.toBe(a);
  });

  it('after a success, the next Add uses a new key', async () => {
    replies(add(), { ok: true, itemId: '30000000-0000-4000-8000-0000000000fc' });
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    const [a, b] = keysOf(addSent());
    expect(b).not.toBe(a);
  });

  it('offline → "Add" disabled with "Connect to the internet to save." under it; nothing sent', async () => {
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await goOffline();
    const primary = dialogBtn(MCOPY.addBtn);
    expect(primary.disabled || ariaDisabled(primary), 'primary disabled').toBe(true);
    expect(dialogText()).toContain(MCOPY.offlineSave);
    await press(primary);
    expect(allCalls()).toBe(0);
  });

  it('a Next redirect rejection is rethrown: no generic error, the redirect propagates', async () => {
    const e = getRedirectError('/console/access-changed', 'push' as never) as Error & { handled?: boolean };
    e.handled = true;
    add().mockRejectedValue(e);
    await h.render({ rows: placeholder() });
    await openAdd();
    await type('Mint');
    await press(dialogBtn(MCOPY.addBtn));
    await settle(20);
    expect(sawGeneric, 'generic error rendered at some point').toBe(false);
    expect(unhandled).toContain(e);
  });
});

// =====================================================================================================================
describe('Rename dialog (UX §3b, UX-AC-B6, B7, B12 vt half)', () => {
  it('"Rename Ginger" → title "Rename Ginger", consequence with “Ginger”, Name prefilled and selected, focused; buttons Save name then Cancel', async () => {
    await h.render({ rows: placeholder() });
    await openRename('Ginger');
    expect(dialogTitle()).toBe(MCOPY.renameTitle('Ginger'));
    expect(dialogText()).toContain(MCOPY.renameConsequence('Ginger'));
    const input = nameInput();
    expect(input.value).toBe('Ginger');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd], 'text selected on open').toEqual([0, 6]);
    expect(described(input)).toContain(MCOPY.nameHelp);
    expect(dialogButtons().map((b) => norm(b.textContent))).toEqual([MCOPY.saveName, MCOPY.cancel]);
  });

  for (const typed of ['Ginger', '  Ginger ']) {
    it(`unchanged name ${JSON.stringify(typed)} → "Nothing changed. Edit the name first." (role="status"); nothing sent`, async () => {
      await h.render({ rows: placeholder() });
      await openRename('Ginger');
      await type(typed);
      await press(dialogBtn(MCOPY.saveName));
      expect(allCalls()).toBe(0);
      expect(withRole('status', MCOPY.nothingChanged), 'status line').not.toHaveLength(0);
      expect(dialog()).not.toBeNull();
    });
  }

  it('duplicates ignore the item itself: "lemon" → active copy, "peach" (inactive) → inactive copy; nothing sent', async () => {
    await h.render({ rows: placeholder({ inactive: ['Peach'] }) });
    await openRename('Ginger');
    await type('lemon');
    await press(dialogBtn(MCOPY.saveName));
    expect(fieldError()).toContain(MCOPY.dupActive('tea_flavor', 'lemon'));
    await type('peach');
    await press(dialogBtn(MCOPY.saveName));
    expect(fieldError()).toContain(MCOPY.dupInactive('peach'));
    await type('');
    await press(dialogBtn(MCOPY.saveName));
    expect(fieldError()).toContain(MCOPY.enterName);
    expect(allCalls()).toBe(0);
  });

  it('case-only "ginger" is a rename: renameMenuItem({idempotencyKey, centerId, itemId, expectedLabel: "Ginger" (as shown), label})', async () => {
    const rows = placeholder();
    const g = byLabel(rows, 'Ginger');
    replies(rename(), { ok: true });
    await h.render({ rows });
    await openRename('Ginger');
    await type('ginger');
    await press(dialogBtn(MCOPY.saveName));
    expect(rename()).toHaveBeenCalledTimes(1);
    const s = renameSent()[0]!;
    expect(Object.keys(s).sort()).toEqual(['centerId', 'expectedLabel', 'idempotencyKey', 'itemId', 'label']);
    expect(s).toEqual({ idempotencyKey: s.idempotencyKey, centerId: CENTER.id, itemId: g.id, expectedLabel: 'Ginger', label: s.label });
    expect(s.label.trim()).toBe('ginger');
  });

  it('ok → closes, toast "Renamed to Ginger lemon.", refresh; once re-read, focus on "Rename Ginger lemon" (UX-AC-B7)', async () => {
    const rows = placeholder();
    const g = byLabel(rows, 'Ginger');
    replies(rename(), { ok: true });
    await h.render({ rows });
    await openRename('Ginger');
    await type('Ginger lemon');
    await press(dialogBtn(MCOPY.saveName));
    expect(dialog()).toBeNull();
    expect(withRole('status', MCOPY.renamed('Ginger lemon'))).not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
    await h.rerender(rows.map((r) => (r.id === g.id ? { ...r, label: 'Ginger lemon' } : r)));
    await settle(20);
    expect(document.activeElement).toBe(btn(MCOPY.rename('Ginger lemon')));
  });

  it('an inactive item can be renamed: "Rename Peach" from the inactive list', async () => {
    replies(rename(), { ok: true });
    const rows = placeholder({ inactive: ['Peach'] });
    await h.render({ rows });
    await openRename('Peach');
    await type('Peach melba');
    await press(dialogBtn(MCOPY.saveName));
    expect(renameSent()[0]!.itemId).toBe(byLabel(rows, 'Peach').id);
  });

  for (const code of ['state_changed', 'not_found'] as const) {
    it(`${code} → nothing written, the dialog closes, refresh, the Tea flavors alert (focused) "Another admin changed the tea flavors. …" (UX-AC-B12)`, async () => {
      const rows = placeholder();
      replies(rename(), { ok: false, code });
      await h.render({ rows });
      await openRename('Ginger');
      await type('Ginger lemon');
      await press(dialogBtn(MCOPY.saveName));
      expect(dialog(), 'the dialog closes').toBeNull();
      expect(router.refresh).toHaveBeenCalled();
      const g = byLabel(rows, 'Ginger');
      await h.rerender(rows.map((r) => (r.id === g.id ? { ...r, label: 'Zingy ginger' } : r)));
      await settle(20);
      expect(alertText('tea_flavor')).toContain(MCOPY.stateChanged('tea_flavor'));
      expect(alertOf('tea_flavor')!.getAttribute('role')).toBe('alert');
      const a = alertOf('tea_flavor')!;
      expect(a.contains(document.activeElement) || document.activeElement === a, 'focus on the alert').toBe(true);
      expect(btn(MCOPY.rename('Zingy ginger')), 'the list shows the other admin\'s name').toBeDefined();
    });
  }

  it('no_change → the dialog closes, toast "No change: the menu already shows this.", refresh', async () => {
    replies(rename(), { ok: false, code: 'no_change' });
    await h.render({ rows: placeholder() });
    await openRename('Ginger');
    await type('Ginger lemon');
    await press(dialogBtn(MCOPY.saveName));
    expect(dialog()).toBeNull();
    expect(withRole('status', MCOPY.noChange)).not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
  });

  it('center_inactive as a center admin (e.g. the center lock race) → "E2E Center is inactive. Menu changes are not possible." + "Reload"; nothing else written', async () => {
    replies(rename(), { ok: false, code: 'center_inactive' });
    await h.render({ rows: placeholder(), role: 'center_admin' });
    await openRename('Ginger');
    await type('Ginger lemon');
    await press(dialogBtn(MCOPY.saveName));
    const alerts = withRole('alert', MCOPY.inactiveCa(CENTER.name));
    expect(alerts).not.toHaveLength(0);
    expect(alerts.flatMap((a) => Array.from(a.querySelectorAll('a, button'))).some((x) => norm(x.textContent) === MCOPY.reload)).toBe(true);
    expect(rename()).toHaveBeenCalledTimes(1);
  });

  it('rename keys: no answer → same key on retry; a definite answer (state_changed) then a new rename → a new key', async () => {
    replies(rename(), new Error('e2e transport failure'), { ok: false, code: 'state_changed' }, { ok: true });
    await h.render({ rows: placeholder() });
    await openRename('Ginger');
    await type('Ginger lemon');
    await press(dialogBtn(MCOPY.saveName));
    await press(dialogBtn(MCOPY.saveName));
    const [a, b] = keysOf(renameSent());
    expect(b, 'same key after no answer').toBe(a);
    await openRename('Lemon');
    await type('Lemon zest');
    await press(dialogBtn(MCOPY.saveName));
    expect(renameSent()[2]!.idempotencyKey).not.toBe(a);
  });
});

// =====================================================================================================================
describe('Deactivate dialog (UX §3c, UX-AC-B10 vt half, B11 server half)', () => {
  it('"Deactivate Lemon" → title "Deactivate Lemon?" focused; consequence names Lemon and the center; buttons Deactivate then Cancel', async () => {
    await h.render({ rows: placeholder() });
    await openDeactivate('Lemon');
    expect(dialogTitle()).toBe(MCOPY.deactivateTitle('Lemon'));
    expect(document.activeElement, 'initial focus on the title').toBe(dialog()!.querySelector('h2'));
    expect(dialogText()).toContain(MCOPY.deactivateConsequence('Lemon', CENTER.name));
    expect(dialogButtons().map((b) => norm(b.textContent))).toEqual([MCOPY.deactivateBtn, MCOPY.cancel]);
    await press(dialogBtn(MCOPY.cancel));
    expect(dialog()).toBeNull();
    expect(allCalls()).toBe(0);
    expect(document.activeElement, 'focus back on the trigger').toBe(btn(MCOPY.deactivate('Lemon')));
  });

  it('Deactivate → setMenuItemActive({idempotencyKey, centerId, itemId, active:false}); ok → closes, toast, refresh; once re-read focus on h2 "Tea flavors"', async () => {
    const rows = placeholder();
    const l = byLabel(rows, 'Lemon');
    replies(setActive(), { ok: true });
    await h.render({ rows });
    await openDeactivate('Lemon');
    await press(dialogBtn(MCOPY.deactivateBtn));
    expect(setActive()).toHaveBeenCalledTimes(1);
    const s = activeSent()[0]!;
    expect(Object.keys(s).sort()).toEqual(['active', 'centerId', 'idempotencyKey', 'itemId']);
    expect(s).toEqual({ idempotencyKey: s.idempotencyKey, centerId: CENTER.id, itemId: l.id, active: false });
    expect(s.idempotencyKey).toMatch(UUID_RE);
    expect(dialog()).toBeNull();
    expect(withRole('status', MCOPY.deactivated('Lemon'))).not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
    await h.rerender(rows.map((r) => (r.id === l.id ? { ...r, isActive: false } : r)));
    await settle(20);
    expect(document.activeElement, 'focus on the section h2').toBe(h2Of('tea_flavor'));
    expect(byTestId('menu-inactive-tea_flavor')?.textContent ?? '').toContain('Lemon');
  });

  it('last_active_item (a race) → dialog alert "At least one tea flavor must stay active. Add or reactivate another first."; refresh', async () => {
    replies(setActive(), { ok: false, code: 'last_active_item', kind: 'tea_flavor' });
    await h.render({ rows: placeholder() });
    await openDeactivate('Lemon');
    await press(dialogBtn(MCOPY.deactivateBtn));
    expect(withRole('alert', MCOPY.lastActive('tea_flavor'))).not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
  });

  it('no_change (another admin already deactivated it) → closes, toast "No change: …", refresh', async () => {
    replies(setActive(), { ok: false, code: 'no_change' });
    await h.render({ rows: placeholder() });
    await openDeactivate('Lemon');
    await press(dialogBtn(MCOPY.deactivateBtn));
    expect(dialog()).toBeNull();
    expect(withRole('status', MCOPY.noChange)).not.toHaveLength(0);
  });

  it('busy: "Saving…", Cancel disabled, Esc ignored, one request for a double click', async () => {
    const held = deferred();
    replies(setActive(), held.promise);
    await h.render({ rows: placeholder() });
    await openDeactivate('Lemon');
    const primary = dialogBtn(MCOPY.deactivateBtn);
    await act(async () => {
      primary.click();
      primary.click();
      await tick();
    });
    await settle();
    expect(setActive()).toHaveBeenCalledTimes(1);
    expect(dialogText()).toContain(MCOPY.saving);
    expect(dialogBtn(MCOPY.cancel).disabled).toBe(true);
    await escape();
    expect(dialog()).not.toBeNull();
    await act(async () => {
      held.resolve({ ok: true });
    });
    await settle();
  });

  it('no answer → generic error in the dialog; the retry sends the SAME key', async () => {
    replies(setActive(), new Error('e2e transport failure'), { ok: true });
    await h.render({ rows: placeholder() });
    await openDeactivate('Lemon');
    await press(dialogBtn(MCOPY.deactivateBtn));
    expect(bodyText()).toContain(MCOPY.generic);
    await press(dialogBtn(MCOPY.deactivateBtn));
    const [a, b] = keysOf(activeSent());
    expect(b).toBe(a);
  });
});

describe('Section alert lifetime (UX §3d state_changed)', () => {
  it('a rename state_changed alert clears at the next write in that section (a move)', async () => {
    const rows: Row[] = placeholder();
    replies(rename(), { ok: false, code: 'state_changed' });
    vi.mocked(actions.reorderMenuItems).mockResolvedValue({ ok: true } as never);
    await h.render({ rows });
    await openRename('Ginger');
    await type('Ginger lemon');
    await press(dialogBtn(MCOPY.saveName));
    await h.rerender(rows);
    expect(alertText('tea_flavor')).toContain(MCOPY.stateChanged('tea_flavor'));
    await press(btn(MCOPY.moveUp('Lemon')));
    expect(alertText('tea_flavor')).not.toContain(MCOPY.stateChanged('tea_flavor'));
  });
});

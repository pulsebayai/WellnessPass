// 08-B W2 (B8, B9) — shared jsdom harness for `menu-editor.test.ts` and `menu-dialogs.test.ts` (tester-owned; not a
// test file itself). Same pattern as `settings-form.test.ts` / `adjust-dialog-keys.test.ts`: react-dom/client + act()
// in vitest's jsdom environment, elements built with createElement, the real ToastProvider around the editor (the
// console shell's toast lives there), the server actions and next/navigation mocked by the test file (vi.mock is
// hoisted per file, so the mocks stay in each test file). The editor is loaded with a non-literal specifier so
// `typecheck` and `next build` stay green before `components/console/MenuEditor.tsx` exists.
// Copy is typed from ux-08b.md §7 (never imported from source). Fixture-style ids and the placeholder menu only; no
// phone, no member data.
import { expect } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ToastProvider } from '@/components/ui/Toast';

export type Kind = 'tea_flavor' | 'tea_temperature' | 'shake';
export type Row = { id: string; kind: Kind; label: string; sortOrder: number; isActive: boolean };
export type Role = 'center_admin' | 'platform_admin';
export type EditorProps = { centerId: string; centerName: string; rows: Row[]; role: Role };

export const CENTER = { id: '10000000-0000-4000-8000-0000000000e1', name: 'E2E Center' } as const;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UUID_ANY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export const KINDS: Kind[] = ['tea_flavor', 'tea_temperature', 'shake'];

let idSeq = 0;
/** A fresh fixture-style item id (hex tail, sorted by creation). */
export function itemId(): string {
  idSeq += 1;
  return `30000000-0000-4000-8000-${idSeq.toString(16).padStart(12, '0')}`;
}

/** One kind's rows in read order (sort_order = position); `inactive` labels are inactive. */
export function kindRows(kind: Kind, labels: string[], inactive: string[] = []): Row[] {
  return labels.map((label, i) => ({ id: itemId(), kind, label, sortOrder: i, isActive: !inactive.includes(label) }));
}

/** The placeholder menu (scripts/menu-default.ts words, typed here), read order kind → sort_order. */
export function placeholder(o: { inactive?: string[] } = {}): Row[] {
  const inactive = o.inactive ?? [];
  return [
    ...kindRows('tea_flavor', ['Ginger', 'Lemon', 'Peach'], inactive),
    ...kindRows('tea_temperature', ['Hot', 'Cold'], inactive),
    ...kindRows('shake', ['Vanilla', 'Chocolate', 'Strawberry'], inactive),
  ];
}

export const byLabel = (rows: Row[], label: string): Row => {
  const r = rows.find((x) => x.label === label);
  expect(r, `row "${label}"`).toBeDefined();
  return r!;
};

/** Rows of one kind in read order. */
export const ofKind = (rows: Row[], kind: Kind) => rows.filter((r) => r.kind === kind);

/** The rows after a successful move, as the next read returns them (sort_order renumbered 0…n−1 in `ids` order). */
export function reordered(rows: Row[], kind: Kind, ids: string[]): Row[] {
  const others = rows.filter((r) => r.kind !== kind);
  const mine = ids.map((id, i) => ({ ...rows.find((r) => r.id === id)!, sortOrder: i }));
  return KINDS.flatMap((k) => (k === kind ? mine : others.filter((r) => r.kind === k)));
}

// ---- copy (ux-08b.md §7) ----
export const MCOPY = {
  heading: { tea_flavor: 'Tea flavors', tea_temperature: 'Tea temperatures', shake: 'Shakes' } as Record<Kind, string>,
  singular: { tea_flavor: 'tea flavor', tea_temperature: 'tea temperature', shake: 'shake' } as Record<Kind, string>,
  plural: { tea_flavor: 'tea flavors', tea_temperature: 'tea temperatures', shake: 'shakes' } as Record<Kind, string>,
  help: {
    tea_flavor: 'Members choose one flavor. They can also pick “Surprise me”, which chooses one of the active flavors.',
    tea_temperature: 'Members choose one temperature for their tea. With one active temperature it is chosen for them.',
    shake: 'Members choose one shake. With one active shake it is chosen for them.',
  } as Record<Kind, string>,
  activeList: (k: Kind) => `Active ${MCOPY.plural[k]}, in the order members see them`,
  inactiveH3: (k: Kind) => `Inactive ${MCOPY.plural[k]}`,
  inactiveLine: 'Not offered to members or staff. Reactivate to offer again.',
  inactiveBadge: '○ Inactive',
  add: (k: Kind) => `Add ${MCOPY.singular[k]}`,
  moveUp: (n: string) => `Move ${n} up`,
  moveUpFirst: (n: string) => `Move ${n} up, already first`,
  moveDown: (n: string) => `Move ${n} down`,
  moveDownLast: (n: string) => `Move ${n} down, already last`,
  rename: (n: string) => `Rename ${n}`,
  deactivate: (n: string) => `Deactivate ${n}`,
  reactivate: (n: string) => `Reactivate ${n}`,
  lastActive: (k: Kind) => `At least one ${MCOPY.singular[k]} must stay active. Add or reactivate another first.`,
  emptyKind: (k: Kind) => `No ${MCOPY.plural[k]} yet. Add one so members can order.`,
  noActive: (k: Kind) => `No active ${MCOPY.plural[k]}. Reactivate one or add a new one so members can order.`,
  notice: (center: string, list: string) =>
    `Members can't check in and staff can't add guests at ${center} until each list has at least one active item. Missing: ${list}.`,
  offlineLine: 'Connect to the internet to change the menu.',
  footer: 'Every change is recorded in the Audit log.',
  footerHref: '/console/audit?category=menu',
  announce: (n: string, pos: number, total: number) => `${n} moved to position ${pos} of ${total}.`,
  full: (k: Kind) =>
    `This list is full: 50 ${MCOPY.plural[k]}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead.`,
  // dialogs
  addConsequence: 'Members and staff can choose it as soon as it is added. It goes at the end of the list; move it after.',
  name: 'Name',
  nameHelp: '1 to 40 characters. Members see this name in the app.',
  addBtn: 'Add',
  cancel: 'Cancel',
  saving: 'Saving…',
  added: (n: string, k: Kind) => `${n} added to ${MCOPY.plural[k]}.`,
  renameTitle: (n: string) => `Rename ${n}`,
  renameConsequence: (n: string) => `New orders show the new name. Orders already placed keep “${n}”.`,
  saveName: 'Save name',
  nothingChanged: 'Nothing changed. Edit the name first.',
  renamed: (n: string) => `Renamed to ${n}.`,
  deactivateTitle: (n: string) => `Deactivate ${n}?`,
  deactivateConsequence: (n: string, center: string) =>
    `Members and staff can no longer choose ${n} at ${center}. Orders already placed are not changed. You can reactivate it later.`,
  deactivateBtn: 'Deactivate',
  deactivated: (n: string) => `${n} deactivated. Members can no longer choose it.`,
  reactivated: (n: string) => `${n} reactivated. Members can choose it again.`,
  // errors
  enterName: 'Enter a name.',
  tooLong: 'Use 40 characters or fewer.',
  dupActive: (k: Kind, n: string) => `There is already a ${MCOPY.singular[k]} called ${n}.`,
  dupInactive: (n: string) => `${n} is already on the list but inactive. Reactivate it instead.`,
  invalidName: 'Use 1 to 40 characters, without phone numbers.',
  stateChanged: (k: Kind) => `Another admin changed the ${MCOPY.plural[k]}. The current list is shown; check it and try again.`,
  noChange: 'No change: the menu already shows this.',
  moveUnconfirmed: "We couldn't confirm the move. Check the list and try again.",
  generic: 'Something went wrong. Try again.',
  offlineSave: 'Connect to the internet to save.',
  reload: 'Reload',
  inactiveCa: (c: string) => `${c} is inactive. Menu changes are not possible.`,
  inactivePa: (c: string) => `${c} is inactive. Reactivate it before changing its menu.`,
  forbidden: "You don't have permission to do this. Reload the page to see your current access.",
  rateLimited: 'Too many changes in a short time. Wait a minute and try again.',
  conflict: 'This form changed after it was sent. Close it and try again.',
} as const;

// ---- DOM helpers ----
export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** Text without a leading aria-hidden "!" glyph. */
export const unBang = (s: string) => norm(s).replace(/^!\s*/, '');

/** Text of a node, skipping aria-hidden subtrees (what a screen reader reads as its content). */
export function spokenText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element)) return '';
  if (node.getAttribute('aria-hidden') === 'true') return '';
  return Array.from(node.childNodes).map(spokenText).join('');
}

/** Accessible name (subset): aria-label, aria-labelledby, else the spoken text content. */
export function accName(el: Element): string {
  const label = el.getAttribute('aria-label');
  if (label) return norm(label);
  const by = el.getAttribute('aria-labelledby');
  if (by) return norm(by.split(/\s+/).map((id) => spokenText(document.getElementById(id) ?? document.createTextNode(''))).join(' '));
  return norm(spokenText(el));
}

/** Text of the elements named by aria-describedby. */
export function described(el: Element): string {
  const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => norm(document.getElementById(id)?.textContent)).join(' | ');
}

export const dialog = (): HTMLDialogElement | null => document.querySelector('dialog');
const outsideDialog = (el: Element) => !el.closest('dialog');

/** Page buttons (outside any dialog). */
export const pageButtons = (): HTMLButtonElement[] => Array.from(document.querySelectorAll('button')).filter(outsideDialog);

/** The page button whose accessible name is exactly `name`. */
export function btn(name: string): HTMLButtonElement {
  const b = pageButtons().find((x) => accName(x) === name);
  expect(b, `page button named "${name}" (have: ${pageButtons().map(accName).join(' · ')})`).toBeDefined();
  return b!;
}
export const maybeBtn = (name: string) => pageButtons().find((x) => accName(x) === name) ?? null;

/** Dialog buttons in DOM order, by visible text. */
export const dialogButtons = (): HTMLButtonElement[] => Array.from(document.querySelectorAll('dialog button'));
export function dialogBtn(text: string): HTMLButtonElement {
  const b = dialogButtons().find((x) => norm(x.textContent) === text);
  expect(b, `dialog button "${text}" (have: ${dialogButtons().map((x) => norm(x.textContent)).join(' · ')})`).toBeDefined();
  return b!;
}

const WRITE_NAME = /^(Add (tea flavor|tea temperature|shake)|Move .+ (up|down)(, already (first|last))?|Rename .+|Deactivate .+|Reactivate .+)$/;
/** Every menu write control on the page (outside dialogs). */
export const writeControls = (): HTMLButtonElement[] => pageButtons().filter((b) => WRITE_NAME.test(accName(b)));
export const ariaDisabled = (el: Element) => el.getAttribute('aria-disabled') === 'true';

/** The section (region) of a kind: the `<section>` labelled by the h2 with the kind's heading. */
export function section(kind: Kind): HTMLElement {
  const h2 = Array.from(document.querySelectorAll('h2')).find((h) => outsideDialog(h) && norm(h.textContent) === MCOPY.heading[kind]);
  expect(h2, `h2 "${MCOPY.heading[kind]}"`).toBeDefined();
  const s = h2!.closest('section');
  expect(s, `h2 "${MCOPY.heading[kind]}" sits in a <section>`).not.toBeNull();
  return s as HTMLElement;
}
export const h2Of = (kind: Kind) => section(kind).querySelector('h2') as HTMLHeadingElement;

/** The active `<ol>` of a kind, found by its accessible name. */
export function activeList(kind: Kind): HTMLOListElement | null {
  return (Array.from(document.querySelectorAll('ol')).find((o) => o.getAttribute('aria-label') === MCOPY.activeList(kind)) ??
    null) as HTMLOListElement | null;
}
/** Item names of a kind's active list, in DOM order (first spoken text of each row = the name). */
export function activeNames(kind: Kind, rows: Row[]): string[] {
  const ol = activeList(kind);
  if (!ol) return [];
  const known = rows.map((r) => r.label).sort((a, b) => b.length - a.length);
  return Array.from(ol.querySelectorAll(':scope > li')).map((li) => known.find((l) => norm(spokenText(li)).startsWith(l)) ?? norm(li.textContent));
}

export const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
export const bodyText = () => norm(document.body.textContent);
/** Elements with `role` whose text (without a leading "!") includes `text`. */
export function withRole(role: string, text: string): Element[] {
  return Array.from(document.querySelectorAll(`[role="${role}"]`)).filter((el) => unBang(el.textContent ?? '').includes(text));
}

export function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
}

export function setValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The dialog's input labelled exactly "Name". */
export function nameInput(): HTMLInputElement {
  const d = dialog();
  expect(d, 'a dialog is open').not.toBeNull();
  const label = Array.from(d!.querySelectorAll('label')).find((l) => norm(l.textContent) === MCOPY.name);
  expect(label, 'dialog label "Name"').toBeDefined();
  const input = (label!.control ?? label!.querySelector('input')) as HTMLInputElement | null;
  expect(input, 'the input for "Name"').not.toBeNull();
  return input!;
}

/** jsdom has HTMLDialogElement but no modal behaviour; Modal only needs open/close (adjust-dialog-keys pattern). */
export function installDialogPolyfill() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
  if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  if (typeof proto.close !== 'function') proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
}

// ---- editor mount ----
const EDITOR_MODULE: string = '@/components/console/MenuEditor';
export async function loadEditor(): Promise<(p: EditorProps) => unknown> {
  const m = (await import(/* @vite-ignore */ EDITOR_MODULE)) as Record<string, unknown>;
  const c = m.MenuEditor ?? m.default;
  expect(c, `${EDITOR_MODULE} exports MenuEditor`).toBeTypeOf('function');
  return c as (p: EditorProps) => unknown;
}

/** One mounted editor (inside the real ToastProvider); `rerender` = the props after `router.refresh()` landed. */
export class EditorHarness {
  container: HTMLDivElement;
  root: Root;
  props: EditorProps | null = null;
  constructor() {
    this.container = document.createElement('div');
    document.body.appendChild(this.container);
    this.root = createRoot(this.container);
  }
  async render(p: Partial<EditorProps> & { rows: Row[] }) {
    const MenuEditor = await loadEditor();
    this.props = { centerId: CENTER.id, centerName: CENTER.name, role: 'center_admin', ...p };
    const props = this.props;
    await act(async () => {
      this.root.render(createElement(ToastProvider, null, createElement(MenuEditor as never, props)));
    });
    await act(async () => {
      await tick(5);
    });
  }
  /** Re-renders with new rows (what the refresh returns), keeping the tree, so component state survives. */
  async rerender(rows: Row[]) {
    expect(this.props, 'rendered first').not.toBeNull();
    await this.render({ ...this.props!, rows });
  }
  async unmount() {
    await act(async () => this.root.unmount());
    this.container.remove();
  }
}

/** Focus then click, inside act, letting the handler and its promise settle. */
export async function press(el: HTMLElement) {
  await act(async () => {
    el.focus();
    el.click();
    await tick();
  });
  await act(async () => {
    await tick(10);
  });
}

export async function settle(ms = 10) {
  await act(async () => {
    await tick(ms);
  });
}

export async function goOffline(online = false) {
  await act(async () => {
    setOnline(online);
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    await tick();
  });
}

/** Fires the dialog's `cancel` event (what Esc does on a native modal dialog). */
export async function escape() {
  const d = dialog();
  expect(d, 'a dialog is open').not.toBeNull();
  await act(async () => {
    d!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await tick();
  });
}

/** A promise the test resolves later (a held server action). */
export function deferred<T = unknown>() {
  let resolve: (v: T) => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

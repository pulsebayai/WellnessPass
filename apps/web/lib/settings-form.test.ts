// @vitest-environment jsdom
// 08-A A13 (plan A13 "tests first"; spec-08a.md API §3 Units, FR-6, AC-A14..A16; ux-08a.md §3a–§3c, §7 "settings" and
// "settings.dialog"; UX-AC-A24, A25 (vt half), A27, A31 (vt half); Test strategy §3 rows A14, A15, A16 and §3a A27).
// The client `SettingsForm` (`apps/web/components/console/SettingsForm.tsx`, props exactly `{ initial }`, the stored
// values in ms/ms/s) and its confirm dialog:
// - whole-second fields: intervals shown ÷1000 and sent ×1000, linger in seconds; help "Current: {v} s." linked by
//   aria-describedby; client checks on "Review changes" (whole numbers, 1–30 / 0–600, no blank) with per-field errors,
//   aria-invalid, focus on the first invalid field, "Fix {n} field(s) to continue." (singular for 1, UX §10 5);
//   unchanged values → "Nothing changed. Edit a value first." and no dialog;
// - the dialog lists only changed rows with the audit labels (owner default D6), "0 s (not shown)" for linger 0;
//   Save sends `savePlatformSettings({idempotencyKey, expected: <values the form holds as current>, next})`;
// - results: saved / noop toasts, `settings_changed` alert with focus and the returned current values, refusal copies;
// - D-48 (as 07 amended 13 Dec): the same key only after no answer (rejection, `{ok:false, code:'error'}`), a new key
//   after any definite answer or a changed value; one request in flight (double click → one call);
// - offline: "Review changes" and "Save settings" disabled with "Connect to the internet to save.";
// - a Next redirect rejection is rethrown, never shown as the generic error.
// Copy typed from ux-08a.md §3/§7 (never imported). Harness as adjust-dialog-keys.test.ts and
// console-dialogs-redirect.test.ts: react-dom/client + act() in jsdom, createElement; the server action and
// next/navigation are mocked; the real ToastProvider wraps the form so the toast text is observable.
// Red at the test commit: `components/console/SettingsForm.tsx` does not exist ("Cannot find module" from load()).
// No phone, no member data; keys are random UUIDs made by the component.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getRedirectError } from 'next/dist/client/components/redirect';

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/console/settings', useSearchParams: () => new URLSearchParams() }));

vi.mock('@/app/console/actions', () => ({
  savePlatformSettings: vi.fn(),
}));

import * as actionsModule from '@/app/console/actions';
import { ToastProvider } from '@/components/ui/Toast';

type Settings = { staffPollIntervalMs: number; tvPollIntervalMs: number; tvServedLingerS: number };
type Sent = { idempotencyKey: string; expected: Settings; next: Settings };
type Reply = Record<string, unknown> | Error;

const save = () => (actionsModule as unknown as { savePlatformSettings: Mock }).savePlatformSettings;
const sent = (): Sent[] => save().mock.calls.map((c) => c[0] as Sent);

const FORM_MODULE: string = '@/components/console/SettingsForm';
async function load(): Promise<(p: { initial: Settings }) => unknown> {
  const m = (await import(/* @vite-ignore */ FORM_MODULE)) as Record<string, unknown>;
  const c = m.SettingsForm ?? m.default;
  expect(c, `${FORM_MODULE} exports SettingsForm`).toBeTypeOf('function');
  return c as (p: { initial: Settings }) => unknown;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULTS: Settings = { staffPollIntervalMs: 2000, tvPollIntervalMs: 2000, tvServedLingerS: 60 };

const COPY = {
  staff: 'Staff refresh',
  tv: 'TV refresh',
  linger: 'TV keeps served orders',
  unit: 'seconds',
  helpStaff: (v: string) => `How often staff phones check for new orders. 1 to 30 seconds. Default 2. Current: ${v} s.`,
  helpTv: (v: string) => `How often TV boards check for changes. 1 to 30 seconds. Default 2. Current: ${v} s.`,
  helpLinger: (v: string) =>
    `How long a served order stays on the TV board. 0 to 600 seconds; 0 removes it as soon as it is served. Default 60. Current: ${v} s.`,
  errInterval: 'Enter a whole number from 1 to 30.',
  errLinger: 'Enter a whole number from 0 to 600.',
  fix: (n: number) => (n === 1 ? 'Fix 1 field to continue.' : `Fix ${n} fields to continue.`),
  review: 'Review changes',
  nothing: 'Nothing changed. Edit a value first.',
  title: 'Save settings?',
  consequence: 'These apply to every center. Phones and TVs pick up the change within 10 minutes.',
  saveBtn: 'Save settings',
  saving: 'Saving…',
  cancel: 'Cancel',
  saved: 'Settings saved. Phones and TVs pick them up within 10 minutes.',
  noop: 'No change: the settings already had these values.',
  changed: 'Another admin changed these settings. The current values are shown; review and save again.',
  outOfRange: 'A value is outside its allowed range. Check the numbers and try again.',
  offline: 'Connect to the internet to save.',
  generic: 'Something went wrong. Try again.',
  forbidden: "You don't have permission to do this. Reload the page to see your current access.",
  rateLimited: 'Too many changes in a short time. Wait a minute and try again.',
  conflict: 'This form changed after it was sent. Close it and try again.',
} as const;

// ---- harness ----
let container: HTMLDivElement;
let root: Root;
let unhandled: unknown[];
let savedListeners: NodeJS.UnhandledRejectionListener[];
let sawGeneric: boolean;
let observer: MutationObserver;
const recordUnhandled: NodeJS.UnhandledRejectionListener = (reason) => {
  unhandled.push(reason);
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has HTMLDialogElement but no modal behaviour; Modal only needs open/close.
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
  if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  if (typeof proto.close !== 'function') proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
});

beforeEach(() => {
  vi.clearAllMocks();
  setOnline(true);
  unhandled = [];
  savedListeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', recordUnhandled);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  sawGeneric = false;
  observer = new MutationObserver(() => {
    if (document.body.textContent?.includes(COPY.generic)) sawGeneric = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
});

afterEach(async () => {
  observer.disconnect();
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  setOnline(true);
  process.removeListener('unhandledRejection', recordUnhandled);
  for (const l of savedListeners) process.on('unhandledRejection', l);
});

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => online });
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Replies handed out in call order (the last one repeats); an Error rejects (no answer). */
function replies(...rs: Reply[]) {
  let i = 0;
  save().mockImplementation(async () => {
    const r = rs[Math.min(i, rs.length - 1)]!;
    i += 1;
    if (r instanceof Error) throw r;
    return r as never;
  });
}

async function render(initial: Settings = DEFAULTS) {
  const SettingsForm = await load();
  await act(async () => {
    root.render(createElement(ToastProvider, null, createElement(SettingsForm as never, { initial })));
  });
  await act(async () => {
    await tick(5);
  });
}

function setValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The input labelled exactly `label` (a <label> whose own text is the label; its control). */
function field(label: string): HTMLInputElement {
  const labels = Array.from(document.querySelectorAll('label')).filter((l) => !l.closest('dialog'));
  const l = labels.find((x) => norm(x.textContent) === label) ?? labels.find((x) => norm(x.textContent).startsWith(label));
  expect(l, `label "${label}"`).toBeDefined();
  const input = (l!.control ?? l!.querySelector('input')) as HTMLInputElement | null;
  expect(input, `input for "${label}"`).not.toBeNull();
  return input!;
}

async function type(label: string, value: string) {
  await act(async () => setValue(field(label), value));
}

/** Text of the elements named by aria-describedby. */
function described(el: Element): string {
  const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => norm(document.getElementById(id)?.textContent)).join(' | ');
}

const dialog = () => document.querySelector('dialog');

function pageButton(text: string): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => !b.closest('dialog') && norm(b.textContent) === text);
  expect(btn, `button "${text}" (outside the dialog)`).toBeDefined();
  return btn as HTMLButtonElement;
}

function dialogButton(text: string): HTMLButtonElement {
  const btn = Array.from(document.querySelectorAll('dialog button')).find((b) => norm(b.textContent) === text);
  expect(btn, `dialog button "${text}"`).toBeDefined();
  return btn as HTMLButtonElement;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
    await tick();
  });
  await act(async () => {
    await tick(10);
  });
}

async function review() {
  await click(pageButton(COPY.review));
}

/** Review changes → the dialog opens. */
async function openDialog() {
  await review();
  expect(dialog(), 'the confirm dialog is open').not.toBeNull();
}

/** Presses "Save settings" and waits until the answer has been handled. */
async function pressSave() {
  const before = save().mock.calls.length;
  await click(dialogButton(COPY.saveBtn));
  expect(save().mock.calls.length, 'one more send after "Save settings"').toBe(before + 1);
}

/** Sends again with unchanged values: from the open dialog, or through "Review changes" when it closed. */
async function resend() {
  if (!dialog()) await openDialog();
  await pressSave();
}

function keysOf(): [string, string] {
  const s = sent();
  expect(s.length, 'two sends').toBe(2);
  expect(s[0]!.idempotencyKey, 'first key is a UUID').toMatch(UUID_RE);
  expect(s[1]!.idempotencyKey, 'second key is a UUID').toMatch(UUID_RE);
  return [s[0]!.idempotencyKey, s[1]!.idempotencyKey];
}

const bodyText = () => norm(document.body.textContent);
/** Elements whose role is `role` and whose text is exactly `text` (role on the element itself or an ancestor). */
function withRole(role: string, text: string): Element[] {
  return Array.from(document.querySelectorAll(`[role="${role}"]`)).filter((el) => norm(el.textContent).includes(text));
}

// =====================================================================================================================
describe('SettingsForm: fields, units, help (row A14, UX §3a, UX-AC-A23 vt half)', () => {
  it('prefilled in whole seconds (2000 ms → "2", linger 60 s → "60"); labels, inputmode numeric, visible unit "seconds"', async () => {
    await render();
    expect(field(COPY.staff).value).toBe('2');
    expect(field(COPY.tv).value).toBe('2');
    expect(field(COPY.linger).value).toBe('60');
    for (const label of [COPY.staff, COPY.tv, COPY.linger]) {
      expect(field(label).getAttribute('inputmode'), `${label}: inputmode`).toBe('numeric');
    }
    expect(bodyText().split(COPY.unit).length - 1, 'the unit "seconds" is visible for each of the three fields').toBeGreaterThanOrEqual(3);
  });

  it('help texts exact with "Current: {v} s.", tied to each input by aria-describedby', async () => {
    await render();
    expect(described(field(COPY.staff))).toContain(COPY.helpStaff('2'));
    expect(described(field(COPY.tv))).toContain(COPY.helpTv('2'));
    expect(described(field(COPY.linger))).toContain(COPY.helpLinger('60'));
  });

  it('other stored values: 5000 ms → "5" and "Current: 5 s."; linger 0 → "0" and "Current: 0 s."', async () => {
    await render({ staffPollIntervalMs: 30000, tvPollIntervalMs: 5000, tvServedLingerS: 0 });
    expect(field(COPY.staff).value).toBe('30');
    expect(field(COPY.tv).value).toBe('5');
    expect(field(COPY.linger).value).toBe('0');
    expect(described(field(COPY.staff))).toContain(COPY.helpStaff('30'));
    expect(described(field(COPY.tv))).toContain(COPY.helpTv('5'));
    expect(described(field(COPY.linger))).toContain(COPY.helpLinger('0'));
  });
});

describe('SettingsForm: error summary copy (R2 N-9, ux-08a.md §14 3)', () => {
  for (const [label, staff, tv, linger, want] of [
    ['one invalid field', '0', '2', '60', 'Fix 1 field to continue.'],
    ['two invalid fields', '0', '31', '60', 'Fix 2 fields to continue.'],
  ] as const) {
    it(`${label} → the alert reads exactly "${want}"; "field(s)" never appears`, async () => {
      await render();
      await type(COPY.staff, staff);
      await type(COPY.tv, tv);
      await type(COPY.linger, linger);
      await review();
      expect(save()).not.toHaveBeenCalled();
      const alerts = Array.from(document.querySelectorAll('[role="alert"]')).map((el) => norm(el.textContent)).filter(Boolean);
      expect(alerts, `an alert reads exactly "${want}"`).toContain(want);
      expect(bodyText()).not.toContain('field(s)');
    });
  }
});

describe('SettingsForm: client checks before any call (row A15, UX-AC-A24)', () => {
  it('"0", "31", "2.5" → "Fix 3 fields to continue." (alert), each range error, aria-invalid + aria-describedby, focus on "Staff refresh"; no dialog, no call', async () => {
    await render();
    await type(COPY.staff, '0');
    await type(COPY.tv, '31');
    await type(COPY.linger, '2.5');
    await review();
    expect(dialog(), 'no dialog').toBeNull();
    expect(save()).not.toHaveBeenCalled();
    expect(withRole('alert', COPY.fix(3)), '"Fix 3 fields to continue." in a role="alert"').not.toHaveLength(0);
    for (const [label, err] of [
      [COPY.staff, COPY.errInterval],
      [COPY.tv, COPY.errInterval],
      [COPY.linger, COPY.errLinger],
    ] as const) {
      const input = field(label);
      expect(input.getAttribute('aria-invalid'), `${label}: aria-invalid`).toBe('true');
      expect(described(input), `${label}: the error is in aria-describedby`).toContain(err);
    }
    expect(document.activeElement, 'focus on the first invalid field').toBe(field(COPY.staff));
  });

  for (const [label, staff, tv, linger, focus, invalid] of [
    ['linger 601', '2', '2', '601', COPY.linger, [COPY.linger]],
    ['linger −1', '2', '2', '-1', COPY.linger, [COPY.linger]],
    ['staff blank', '', '2', '60', COPY.staff, [COPY.staff]],
    ['tv "abc" and linger "1e2"', '2', 'abc', '1e2', COPY.tv, [COPY.tv, COPY.linger]],
  ] as const) {
    it(`${label} → "${COPY.fix(invalid.length)}", focus on "${focus}", only the invalid fields marked; no dialog, no call`, async () => {
      await render();
      await type(COPY.staff, staff);
      await type(COPY.tv, tv);
      await type(COPY.linger, linger);
      await review();
      expect(dialog()).toBeNull();
      expect(save()).not.toHaveBeenCalled();
      expect(withRole('alert', COPY.fix(invalid.length))).not.toHaveLength(0);
      expect(document.activeElement).toBe(field(focus));
      for (const l of [COPY.staff, COPY.tv, COPY.linger]) {
        const bad = (invalid as readonly string[]).includes(l);
        expect(field(l).getAttribute('aria-invalid') === 'true', `${l}: aria-invalid ${bad}`).toBe(bad);
      }
    });
  }

  it('limits are accepted: 1, 30 and 0 open the dialog', async () => {
    await render();
    await type(COPY.staff, '1');
    await type(COPY.tv, '30');
    await type(COPY.linger, '0');
    await openDialog();
    expect(bodyText()).not.toContain(COPY.fix(1));
  });

  it('unchanged values → "Nothing changed. Edit a value first." (role="status"); no dialog, no call', async () => {
    await render();
    await review();
    expect(dialog()).toBeNull();
    expect(save()).not.toHaveBeenCalled();
    expect(withRole('status', COPY.nothing), 'in a role="status"').not.toHaveLength(0);
  });

  it('typing back the stored value ("2" → "3" → "2") counts as unchanged', async () => {
    await render();
    await type(COPY.staff, '3');
    await type(COPY.staff, '2');
    await review();
    expect(dialog()).toBeNull();
    expect(bodyText()).toContain(COPY.nothing);
  });
});

describe('SettingsForm: confirm dialog (UX §3b, UX-AC-A25 vt half, UX-AC-A26)', () => {
  it('staff 3 → title "Save settings?" (focused), consequence line, only "Staff refresh: 2 s → 3 s"; buttons "Save settings" then "Cancel"', async () => {
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    const d = dialog()!;
    const text = norm(d.textContent);
    expect(text).toContain(COPY.title);
    expect(text).toContain(COPY.consequence);
    expect(text).toContain('Staff refresh: 2 s → 3 s');
    expect(text, 'unchanged rows are not listed').not.toContain('TV refresh:');
    expect(text).not.toContain('TV keeps served orders:');
    expect(norm(document.activeElement?.textContent), 'initial focus on the title').toBe(COPY.title);
    const labels = Array.from(d.querySelectorAll('button')).map((b) => norm(b.textContent));
    expect(labels.indexOf(COPY.saveBtn)).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf(COPY.saveBtn), '"Save settings" before "Cancel"').toBeLessThan(labels.indexOf(COPY.cancel));
    expect(save(), 'nothing sent before "Save settings"').not.toHaveBeenCalled();
  });

  it('tv 5 and linger 0 → "TV refresh: 2 s → 5 s" and "TV keeps served orders: 60 s → 0 s (not shown)"; no staff row', async () => {
    await render();
    await type(COPY.tv, '5');
    await type(COPY.linger, '0');
    await openDialog();
    const text = norm(dialog()!.textContent);
    expect(text).toContain('TV refresh: 2 s → 5 s');
    expect(text).toContain('TV keeps served orders: 60 s → 0 s (not shown)');
    expect(text).not.toContain('Staff refresh:');
  });

  it('Cancel closes the dialog and sends nothing', async () => {
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await click(dialogButton(COPY.cancel));
    expect(dialog()).toBeNull();
    expect(save()).not.toHaveBeenCalled();
  });
});

describe('SettingsForm: save (row A14, AC-A14)', () => {
  it('Save → exactly one call {idempotencyKey: UUID, expected: the stored values, next: ms/ms/s}', async () => {
    replies({ ok: true, noop: false, saved: { staffPollIntervalMs: 3000, tvPollIntervalMs: 5000, tvServedLingerS: 0 } });
    await render();
    await type(COPY.staff, '3');
    await type(COPY.tv, '5');
    await type(COPY.linger, '0');
    await openDialog();
    await pressSave();
    const s = sent();
    expect(s).toHaveLength(1);
    expect(Object.keys(s[0]!).sort()).toEqual(['expected', 'idempotencyKey', 'next']);
    expect(s[0]!.idempotencyKey).toMatch(UUID_RE);
    expect(s[0]!.expected).toEqual(DEFAULTS);
    expect(s[0]!.next).toEqual({ staffPollIntervalMs: 3000, tvPollIntervalMs: 5000, tvServedLingerS: 0 });
  });

  it('saved → dialog closes, toast "Settings saved. Phones and TVs pick them up within 10 minutes.", page refreshed', async () => {
    replies({ ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    expect(dialog()).toBeNull();
    expect(withRole('status', COPY.saved), 'the toast (role="status")').not.toHaveLength(0);
    expect(router.refresh).toHaveBeenCalled();
  });

  it('noop → dialog closes, toast "No change: the settings already had these values."', async () => {
    replies({ ok: true, noop: true, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    expect(dialog()).toBeNull();
    expect(bodyText()).toContain(COPY.noop);
    expect(bodyText()).not.toContain(COPY.saved);
  });

  it('busy: "Saving…", Cancel disabled; a double click sends exactly one request (one in flight)', async () => {
    let finish: (v: unknown) => void = () => undefined;
    save().mockImplementation(() => new Promise((r) => (finish = r)));
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    const btn = dialogButton(COPY.saveBtn);
    await act(async () => {
      btn.click();
      btn.click();
      await tick();
    });
    await act(async () => {
      await tick(10);
    });
    expect(save(), 'one request for a double click').toHaveBeenCalledTimes(1);
    expect(norm(dialog()!.textContent)).toContain(COPY.saving);
    expect(dialogButton(COPY.cancel).disabled, 'Cancel disabled while saving').toBe(true);
    const busy = Array.from(dialog()!.querySelectorAll('button')).find((b) => norm(b.textContent) === COPY.saving);
    if (busy) {
      await click(busy);
      expect(save(), 'a press on "Saving…" sends nothing').toHaveBeenCalledTimes(1);
    }
    await act(async () => {
      finish({ ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
      await tick(10);
    });
    expect(save()).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsForm: settings_changed (row A16, UX §3c, UX-AC-A31 vt half)', () => {
  const CURRENT: Settings = { staffPollIntervalMs: 4000, tvPollIntervalMs: 2000, tvServedLingerS: 60 };

  it('→ dialog closes, alert (focused) with the exact copy, fields and help show the returned current values, no saved toast', async () => {
    replies({ ok: false, code: 'settings_changed', current: CURRENT });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    expect(dialog()).toBeNull();
    const alerts = withRole('alert', COPY.changed);
    expect(alerts, 'the alert (role="alert")').not.toHaveLength(0);
    const active = document.activeElement;
    expect(alerts.some((a) => a === active || a.contains(active)), 'the alert has focus').toBe(true);
    expect(field(COPY.staff).value, 'the edit is replaced by the stored value').toBe('4');
    expect(described(field(COPY.staff))).toContain(COPY.helpStaff('4'));
    expect(field(COPY.tv).value).toBe('2');
    expect(field(COPY.linger).value).toBe('60');
    expect(bodyText()).not.toContain(COPY.saved);
  });

  it('the next send uses the returned current values as `expected` and a NEW key; the alert stays until the next "Review changes" press', async () => {
    replies({ ok: false, code: 'settings_changed', current: CURRENT }, { ok: true, noop: false, saved: { ...CURRENT, staffPollIntervalMs: 3000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    await type(COPY.staff, '3');
    expect(bodyText(), 'the alert stays while editing').toContain(COPY.changed);
    await openDialog();
    expect(bodyText(), 'gone after the next "Review changes" press').not.toContain(COPY.changed);
    expect(norm(dialog()!.textContent)).toContain('Staff refresh: 4 s → 3 s');
    await pressSave();
    const [k1, k2] = keysOf();
    expect(k2, 'settings_changed is a definite answer → a new key').not.toBe(k1);
    expect(sent()[1]!.expected, 'expected = the current values now shown').toEqual(CURRENT);
    expect(sent()[1]!.next).toEqual({ ...CURRENT, staffPollIntervalMs: 3000 });
  });
});

describe('SettingsForm: refusals and failures (UX §3c)', () => {
  for (const [code, copy] of [
    ['invalid_value', COPY.outOfRange],
    ['forbidden', COPY.forbidden],
    ['rate_limited', COPY.rateLimited],
    ['idempotency_conflict', COPY.conflict],
  ] as const) {
    it(`${code} → "${copy}"; no saved toast`, async () => {
      replies({ ok: false, code });
      await render();
      await type(COPY.staff, '3');
      await openDialog();
      await pressSave();
      expect(bodyText()).toContain(copy);
      expect(bodyText()).not.toContain(COPY.saved);
    });
  }

  it('invalid_value → the alert is inside the dialog', async () => {
    replies({ ok: false, code: 'invalid_value' });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    expect(dialog(), 'the dialog stays open').not.toBeNull();
    expect(norm(dialog()!.textContent)).toContain(COPY.outOfRange);
  });

  it('{ok:false, code:"error"} (no answer from console-admin) → "Something went wrong. Try again."', async () => {
    replies({ ok: false, code: 'error' });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    expect(bodyText()).toContain(COPY.generic);
  });
});

describe('SettingsForm: idempotency keys (D-48 as amended 13 Dec, UX §3b, UX-AC-A27)', () => {
  for (const definite of [
    { ok: false, code: 'forbidden' },
    { ok: false, code: 'rate_limited' },
    { ok: false, code: 'idempotency_conflict' },
    { ok: false, code: 'invalid_value' },
  ]) {
    it(`definite answer ${String(definite.code)} → the unchanged retry sends a NEW key`, async () => {
      replies(definite, { ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
      await render();
      await type(COPY.staff, '3');
      await openDialog();
      await pressSave();
      await resend();
      const [k1, k2] = keysOf();
      expect(k2).not.toBe(k1);
      expect(sent()[1]!.next).toEqual(sent()[0]!.next);
    });
  }

  it('after a success, a later save uses a new key', async () => {
    replies({ ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    await type(COPY.staff, '4');
    await openDialog();
    await pressSave();
    const [k1, k2] = keysOf();
    expect(k2).not.toBe(k1);
  });

  it('the action rejects (network, request lost) → the unchanged retry sends the SAME key', async () => {
    replies(new TypeError('Failed to fetch'), { ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    expect(bodyText()).toContain(COPY.generic);
    await resend();
    const [k1, k2] = keysOf();
    expect(k2, 'no answer → same key').toBe(k1);
  });

  it("{ok:false, code:'error'} (fetch failure, timeout, 5xx) → the unchanged retry sends the SAME key", async () => {
    replies({ ok: false, code: 'error' }, { ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 3000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    await resend();
    const [k1, k2] = keysOf();
    expect(k2, 'no answer → same key').toBe(k1);
  });

  it('no answer, then Cancel + a changed value → a NEW key', async () => {
    replies(new TypeError('Failed to fetch'), { ok: true, noop: false, saved: { ...DEFAULTS, staffPollIntervalMs: 4000 } });
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    if (dialog()) await click(dialogButton(COPY.cancel));
    await type(COPY.staff, '4');
    await openDialog();
    await pressSave();
    const s = sent();
    expect(s).toHaveLength(2);
    expect(s[1]!.next.staffPollIntervalMs).toBe(4000);
    expect(s[1]!.idempotencyKey, 'a changed value → a new key').not.toBe(s[0]!.idempotencyKey);
  });
});

describe('SettingsForm: offline (UX §3c, UX-AC-A27)', () => {
  it('offline → "Review changes" disabled with "Connect to the internet to save."; online again → enabled', async () => {
    await render();
    await act(async () => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
      await tick();
    });
    expect(pageButton(COPY.review).disabled).toBe(true);
    expect(bodyText()).toContain(COPY.offline);
    await type(COPY.staff, '3');
    await click(pageButton(COPY.review));
    expect(dialog(), 'no dialog while offline').toBeNull();
    await act(async () => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
      await tick();
    });
    expect(pageButton(COPY.review).disabled).toBe(false);
    expect(bodyText()).not.toContain(COPY.offline);
  });

  it('offline while the dialog is open → "Save settings" disabled with the reason; nothing sent', async () => {
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await act(async () => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
      await tick();
    });
    expect(dialogButton(COPY.saveBtn).disabled).toBe(true);
    expect(bodyText()).toContain(COPY.offline);
    await click(dialogButton(COPY.saveBtn));
    expect(save()).not.toHaveBeenCalled();
  });
});

describe('SettingsForm: a Next redirect rejection is rethrown (console-dialogs-redirect rule)', () => {
  it(`Next redirect rejection → no "${COPY.generic}", the same redirect error is rethrown`, async () => {
    const e = getRedirectError('/console/access-changed', 'push' as never) as Error & { handled?: boolean };
    e.handled = true;
    save().mockRejectedValue(e);
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    await act(async () => {
      await tick(20);
    });
    expect(sawGeneric, 'generic error rendered at some point').toBe(false);
    expect(unhandled, 'the redirect rejection propagates out of the handler').toContain(e);
  });

  it(`any other rejection still shows "${COPY.generic}" and is not rethrown [guard]`, async () => {
    save().mockRejectedValue(new Error('e2e transport failure'));
    await render();
    await type(COPY.staff, '3');
    await openDialog();
    await pressSave();
    await act(async () => {
      await tick(20);
    });
    expect(bodyText()).toContain(COPY.generic);
    expect(unhandled).toEqual([]);
  });
});

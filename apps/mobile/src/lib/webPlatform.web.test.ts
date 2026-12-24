// 14 S6 (batch W-SHIM; spec §3.5, §4.2a, AC-13, AC-14, T6 "Live region"; ux §0.3): boot + live region + focus
// ring of `webPlatform.web.ts` `installWebPlatform()`. (S10 adds the idle-sign-out describe to this file.)
// Contract (plan S6):
//   - first of all sets `window.__wpBooted = true` (before any DOM work), then removes `#wp-fallback` (the watchdog's
//     unsupported-browser card) and un-hides the app root `#root` (`style.display` no longer 'none') if they exist;
//   - one visually hidden `<div aria-live="polite" aria-atomic="true">` (attributes via setAttribute) in the
//     document; `AccessibilityInfo.announceForAccessibility(text)` is replaced: it clears the region's
//     `textContent` at once and sets `text` in the next `requestAnimationFrame`, so the same text twice is
//     announced twice;
//   - one `<style>` with the `:focus-visible` ring `outline: 2px solid #245c48`, `outline-offset: 2px`, and
//     `cursor: pointer` on `[role=button],[role=link],[role=radio]`;
//   - idempotent: a second call adds no second region or style; returns undefined.
// jest-expo resolves native files, so the `.web` file is loaded by its explicit path. DOM = webGlobals `dom: true`.
import { AccessibilityInfo } from 'react-native';
import { installWebGlobals, type MiniDocument, type MiniElement, type WebGlobals } from '../test-utils/webGlobals';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type Mod = { installWebPlatform: () => unknown };
function loadWeb(): Mod {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./webPlatform.web');
  });
  return mod as unknown as Mod;
}

const g = globalThis as Record<string, unknown>;
let web: WebGlobals;
let doc: MiniDocument;
let savedAnnounce: typeof AccessibilityInfo.announceForAccessibility;

/** Elements in the document tree (attached), not merely created. */
const attached = () => doc.all();
const liveRegions = () => attached().filter((e) => e.getAttribute('aria-live') !== null);
const styleSheets = () => attached().filter((e) => e.tagName === 'STYLE');
const norm = (css: string) => css.replace(/\s+/g, ' ').replace(/["']/g, '').toLowerCase();

/** Declarations of every rule whose selector list contains `needle`, merged. */
function declsFor(css: string, needle: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of norm(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]!.split(',').map((s) => s.trim());
    if (!selectors.some((s) => s.includes(needle))) continue;
    for (const d of m[2]!.split(';')) {
      const i = d.indexOf(':');
      if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim().replace(/\s*!important$/, '');
    }
  }
  return out;
}
function selectorsWith(css: string, decl: RegExp): string[] {
  const out: string[] = [];
  for (const m of norm(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (decl.test(m[2]!)) out.push(...m[1]!.split(',').map((s) => s.trim()));
  }
  return out;
}

function addBootDom(opts: { fallback: boolean; rootHidden: boolean }): { root: MiniElement; fallback: MiniElement | null } {
  const root = doc.createElement('div');
  root.id = 'root';
  if (opts.rootHidden) root.style.display = 'none';
  doc.body.appendChild(root);
  let fallback: MiniElement | null = null;
  if (opts.fallback) {
    fallback = doc.createElement('div');
    fallback.id = 'wp-fallback';
    fallback.setAttribute('data-testid', 'unsupported-browser');
    fallback.setAttribute('role', 'alert');
    fallback.textContent = 'unsupported';
    doc.body.appendChild(fallback);
  }
  return { root, fallback };
}

beforeEach(() => {
  jest.clearAllMocks();
  savedAnnounce = AccessibilityInfo.announceForAccessibility;
  delete g.__wpBooted;
  web = installWebGlobals({ dom: true });
  doc = web.dom!.document;
});
afterEach(() => {
  web.restore();
  AccessibilityInfo.announceForAccessibility = savedAnnounce;
  delete g.__wpBooted;
});

describe('14 S6 webPlatform.web — boot (spec §3.5 (c), §4.2a)', () => {
  it('installWebPlatform() returns undefined and sets window.__wpBooted = true', () => {
    const { installWebPlatform } = loadWeb();
    expect(g.__wpBooted).toBeUndefined();
    expect(installWebPlatform()).toBeUndefined();
    expect(g.__wpBooted).toBe(true);
  });

  it('sets __wpBooted before any DOM work (first of all)', () => {
    const seen: unknown[] = [];
    const create = doc.createElement.bind(doc);
    doc.createElement = (tag: string) => {
      seen.push(g.__wpBooted);
      return create(tag);
    };
    const byId = doc.getElementById.bind(doc);
    doc.getElementById = (id: string) => {
      seen.push(g.__wpBooted);
      return byId(id);
    };
    loadWeb().installWebPlatform();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((v) => v === true)).toBe(true);
  });

  it('a late boot wins: removes #wp-fallback and un-hides #root', () => {
    const { root } = addBootDom({ fallback: true, rootHidden: true });
    loadWeb().installWebPlatform();
    expect(doc.getElementById('wp-fallback')).toBeNull();
    expect(doc.querySelector('[data-testid="unsupported-browser"]')).toBeNull();
    expect(root.parentNode).toBe(doc.body);
    expect(root.style.display).not.toBe('none');
  });

  it('with no fallback showing, the root is left as it is and nothing throws', () => {
    const { root } = addBootDom({ fallback: false, rootHidden: false });
    expect(() => loadWeb().installWebPlatform()).not.toThrow();
    expect(root.parentNode).toBe(doc.body);
    expect(root.style.display ?? '').not.toBe('none');
    expect(doc.getElementById('wp-fallback')).toBeNull();
  });

  it('with no #root at all, nothing throws', () => {
    expect(() => loadWeb().installWebPlatform()).not.toThrow();
    expect(g.__wpBooted).toBe(true);
  });
});

describe('14 S6 webPlatform.web — live region (spec §3.5 (a), AC-13)', () => {
  it('creates exactly one polite, atomic live region attached to the document', () => {
    addBootDom({ fallback: false, rootHidden: false });
    loadWeb().installWebPlatform();
    const regions = liveRegions();
    expect(regions).toHaveLength(1);
    const r = regions[0]!;
    expect(r.tagName).toBe('DIV');
    expect(r.getAttribute('aria-live')).toBe('polite');
    expect(r.getAttribute('aria-atomic')).toBe('true');
  });

  it('the region is visually hidden but not hidden from assistive technology', () => {
    loadWeb().installWebPlatform();
    const r = liveRegions()[0]!;
    expect(r.hidden).toBe(false);
    expect(r.getAttribute('aria-hidden')).toBeNull();
    expect(r.hasAttribute('hidden')).toBe(false);
    const styleAttr = norm(r.getAttribute('style') ?? '');
    const display = r.style.display ?? '';
    const visibility = r.style.visibility ?? '';
    expect(display).not.toBe('none');
    expect(visibility).not.toBe('hidden');
    expect(styleAttr).not.toMatch(/display: ?none|visibility: ?hidden/);
    expect(r.textContent).toBe('');
  });

  it('announceForAccessibility clears the region at once and sets the text on the next frame', () => {
    loadWeb().installWebPlatform();
    const r = liveRegions()[0]!;
    AccessibilityInfo.announceForAccessibility('Order placed. Token 012.');
    expect(r.textContent).toBe('');
    expect(web.dom!.pendingFrames()).toBeGreaterThan(0);
    web.dom!.flushFrames();
    expect(r.textContent).toBe('Order placed. Token 012.');
  });

  it('the same text twice is announced twice (cleared, then set again)', () => {
    loadWeb().installWebPlatform();
    const r = liveRegions()[0]!;
    AccessibilityInfo.announceForAccessibility('Camera is on.');
    web.dom!.flushFrames();
    expect(r.textContent).toBe('Camera is on.');
    AccessibilityInfo.announceForAccessibility('Camera is on.');
    expect(r.textContent).toBe('');
    web.dom!.flushFrames();
    expect(r.textContent).toBe('Camera is on.');
  });

  it('two announcements before a frame end with the latest text', () => {
    loadWeb().installWebPlatform();
    const r = liveRegions()[0]!;
    AccessibilityInfo.announceForAccessibility('first');
    AccessibilityInfo.announceForAccessibility('second');
    while (web.dom!.pendingFrames() > 0) web.dom!.flushFrames();
    expect(r.textContent).toBe('second');
  });
});

describe('14 S6 webPlatform.web — focus ring and pointer stylesheet (ux §0.3, UX-AC-W5)', () => {
  it('adds exactly one <style> with the :focus-visible ring 2px solid #245c48, offset 2px', () => {
    loadWeb().installWebPlatform();
    const sheets = styleSheets().filter((s) => s.textContent.includes(':focus-visible'));
    expect(sheets).toHaveLength(1);
    const d = declsFor(sheets[0]!.textContent, ':focus-visible');
    const shorthand = d.outline ? d.outline.split(' ').sort().join(' ') : '';
    const longhand = [d['outline-width'], d['outline-style'], d['outline-color']].filter(Boolean).sort().join(' ');
    expect(shorthand || longhand).toBe(['#245c48', '2px', 'solid'].sort().join(' '));
    expect(d['outline-offset']).toBe('2px');
  });

  it('sets cursor: pointer on [role=button], [role=link] and [role=radio]', () => {
    loadWeb().installWebPlatform();
    const css = styleSheets()
      .map((s) => s.textContent)
      .join('\n');
    const sel = selectorsWith(css, /cursor: ?pointer/);
    for (const want of ['[role=button]', '[role=link]', '[role=radio]']) expect(sel).toContain(want);
  });
});

describe('14 S6 webPlatform.web — idempotent', () => {
  it('a second call adds no second live region or stylesheet and announcing still works', () => {
    const { installWebPlatform } = loadWeb();
    installWebPlatform();
    installWebPlatform();
    expect(liveRegions()).toHaveLength(1);
    expect(styleSheets().filter((s) => s.textContent.includes(':focus-visible'))).toHaveLength(1);
    expect(g.__wpBooted).toBe(true);
    AccessibilityInfo.announceForAccessibility('Done with tea');
    while (web.dom!.pendingFrames() > 0) web.dom!.flushFrames();
    expect(liveRegions()[0]!.textContent).toBe('Done with tea');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 S9 addendum (architect rulings R7, R8; spec §3.5 (c)/(d), §4.2a, T6). Cases added only; the S6 cases above are
// unchanged (their "a late boot wins" case sets no __wpUnsupported flag and still holds).
// MiniElement has no `tabIndex` property, so each case sets the DOM value a browser would report (div/h1 −1,
// input 0, an element with tabindex="0" → 0).
// ---------------------------------------------------------------------------------------------------------------
type Sendable = { sendAccessibilityEvent?: (handle: unknown, eventType: string) => void };
const ai = AccessibilityInfo as unknown as Sendable;

describe('14 S9 webPlatform.web — R7: a missing feature is final (window.__wpUnsupported === true)', () => {
  let savedSend: Sendable['sendAccessibilityEvent'];
  beforeEach(() => {
    savedSend = ai.sendAccessibilityEvent;
    delete ai.sendAccessibilityEvent; // as in react-native-web 0.21.4
    delete g.__wpUnsupported;
  });
  afterEach(() => {
    ai.sendAccessibilityEvent = savedSend;
    delete g.__wpUnsupported;
  });

  it('flag true: __wpBooted true, #wp-fallback kept, #root stays hidden; live region and the R8 shim still installed', () => {
    g.__wpUnsupported = true;
    const { root, fallback } = addBootDom({ fallback: true, rootHidden: true });
    expect(() => loadWeb().installWebPlatform()).not.toThrow();
    expect(g.__wpBooted).toBe(true);
    expect(doc.getElementById('wp-fallback') === fallback).toBe(true); // kept (not removed)
    expect(fallback!.parentNode).toBe(doc.body);
    expect(root.style.display).toBe('none');
    expect(liveRegions()).toHaveLength(1);
    expect(typeof ai.sendAccessibilityEvent).toBe('function');
    AccessibilityInfo.announceForAccessibility('Still announced');
    while (web.dom!.pendingFrames() > 0) web.dom!.flushFrames();
    expect(liveRegions()[0]!.textContent).toBe('Still announced');
  });

  it('flag true still sets __wpBooted first (before any DOM work)', () => {
    g.__wpUnsupported = true;
    addBootDom({ fallback: true, rootHidden: true });
    const seen: unknown[] = [];
    const byId = doc.getElementById.bind(doc);
    doc.getElementById = (id: string) => {
      seen.push(g.__wpBooted);
      return byId(id);
    };
    loadWeb().installWebPlatform();
    expect(seen.every((v) => v === true)).toBe(true);
  });

  it("only the strict value true counts: __wpUnsupported = 'true' (string) → late boot wins as today", () => {
    g.__wpUnsupported = 'true';
    const { root } = addBootDom({ fallback: true, rootHidden: true });
    loadWeb().installWebPlatform();
    expect(doc.getElementById('wp-fallback')).toBeNull();
    expect(root.style.display).not.toBe('none');
  });
});

describe('14 S9 webPlatform.web — R8: AccessibilityInfo.sendAccessibilityEvent focus shim', () => {
  let savedSend: Sendable['sendAccessibilityEvent'];
  beforeEach(() => {
    savedSend = ai.sendAccessibilityEvent;
    // react-native-web 0.21.4 has no sendAccessibilityEvent; the jest preset's native mock has one, so remove it.
    delete ai.sendAccessibilityEvent;
  });
  afterEach(() => {
    ai.sendAccessibilityEvent = savedSend;
  });

  const el = (tag: string, tabIndex: number, attr?: string): MiniElement => {
    const e = doc.createElement(tag);
    if (attr !== undefined) e.setAttribute('tabindex', attr);
    (e as unknown as { tabIndex: number }).tabIndex = tabIndex;
    doc.body.appendChild(e);
    return e;
  };
  const send = (handle: unknown, type: string) => ai.sendAccessibilityEvent!(handle, type);

  it('is a function after installWebPlatform()', () => {
    loadWeb().installWebPlatform();
    expect(typeof ai.sendAccessibilityEvent).toBe('function');
  });

  it("'focus' on a div without tabindex (tabIndex −1): sets tabindex=\"-1\" and focuses it once", () => {
    loadWeb().installWebPlatform();
    const h = el('div', -1);
    expect(() => send(h, 'focus')).not.toThrow();
    expect(h.getAttribute('tabindex')).toBe('-1');
    expect(h.focusCalls).toBe(1);
    expect(doc.activeElement).toBe(h);
  });

  it("'focus' on an h1 Text without tabindex: tabindex=\"-1\" + focus", () => {
    loadWeb().installWebPlatform();
    const h = el('h1', -1);
    send(h, 'focus');
    expect(h.getAttribute('tabindex')).toBe('-1');
    expect(h.focusCalls).toBe(1);
  });

  it("'focus' on an element with tabindex=\"0\" (RNW Pressable): attribute unchanged, focused", () => {
    loadWeb().installWebPlatform();
    const b = el('div', 0, '0');
    send(b, 'focus');
    expect(b.getAttribute('tabindex')).toBe('0');
    expect(b.focusCalls).toBe(1);
  });

  it("'focus' on an input (natively focusable, no tabindex attribute): no attribute added, focused", () => {
    loadWeb().installWebPlatform();
    const i = el('input', 0);
    send(i, 'focus');
    expect(i.hasAttribute('tabindex')).toBe(false);
    expect(i.focusCalls).toBe(1);
  });

  it('any other event type → no focus, no attribute, no throw', () => {
    loadWeb().installWebPlatform();
    const h = el('div', -1);
    for (const t of ['click', 'viewHoverEnter', 'windowStateChange', '']) expect(() => send(h, t)).not.toThrow();
    expect(h.focusCalls).toBe(0);
    expect(h.hasAttribute('tabindex')).toBe(false);
  });

  it('null, undefined, a number (native tag) or an object without focus → no call, no throw', () => {
    loadWeb().installWebPlatform();
    for (const handle of [null, undefined, 42, {}, { focus: 'not a function' }]) {
      expect(() => send(handle, 'focus')).not.toThrow();
    }
  });

  it('a focus() that throws does not escape', () => {
    loadWeb().installWebPlatform();
    const h = el('div', -1);
    (h as unknown as { focus: () => void }).focus = () => {
      throw new Error('focus failed');
    };
    expect(() => send(h, 'focus')).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 S10 (single: session; spec §6.3, T6; ux §2; OD-2; plan S10 incl. architect review I-4). Idle sign-out watcher of
// `webPlatform.web.ts`, appended describe only: the S6/S9 cases above are unchanged. The two `jest.mock` calls below
// are hoisted by babel-jest to the top of the file, so every describe loads the web file against this supabase/auth
// stand-in (the S6/S9 cases never touch it).
// Contract (plan S10):
//   - `installWebPlatform()` subscribes to `supabase.auth.onAuthStateChange`; on INITIAL_SESSION / SIGNED_IN for a
//     user id other than the last resolved one it reads, once,
//     `supabase.from('my_role_assignments').select('role').in('role', ['staff','center_admin','platform_admin']).limit(1)`
//     → scope `staff` (≥ 1 row) or `member` (0 rows); a failed read = `unknown`, retried at the next 30 s check;
//     `unknown` and `member` never warn or sign out; SIGNED_OUT → no scope (a later sign-in resolves again);
//   - `pointerdown` / `keydown` / `touchstart` (passive, capture) write localStorage `wp_last_input_at` (epoch ms) at
//     most once per 15 s; a `storage` event with a newer value (another tab) resets the timer;
//   - a check every 30 s (wall time, `Date.now()`) and on `visibilitychange` → visible, registered at install, runs
//     before any poll listener of that event: staff scope + session + ≥ 28 min since the last input → warning,
//     ≥ 30 min → `signOutLocal()` once, after the reason is set (`takeSignOutReason()` → 'idle' once, then null);
//   - `subscribeIdle(cb)` notifies `{ warning, deadline }` on change (deadline = last input + 30 min while warning) and
//     returns an unsubscribe. Polling is not input. (The in-flight queue action case is 14-B, P-10.)
// Clock: jest modern fake timers (`now`, `setSystemTime`); rAF stays the webGlobals queue.
// ---------------------------------------------------------------------------------------------------------------
type MockSession = { user: { id: string }; access_token: string };
type MockAuthCb = (event: string, session: MockSession | null) => void;
type MockRead = { table: string; calls: { method: string; args: unknown[] }[] };
type MockResult = { data: unknown; error: unknown };

const mockAuthState: { subs: MockAuthCb[]; session: MockSession | null } = { subs: [], session: null };
const mockReads: MockRead[] = [];
/** The next role reads, in order; when empty the last one repeats. */
const mockRoleAnswers: (() => Promise<MockResult>)[] = [];
let mockLastAnswer: () => Promise<MockResult> = async () => ({ data: [], error: null });

function mockEmit(event: string, session: MockSession | null): void {
  mockAuthState.session = session;
  for (const cb of [...mockAuthState.subs]) cb(event, session);
}

function mockFrom(table: string) {
  const read: MockRead = { table, calls: [] };
  mockReads.push(read);
  const answer = mockRoleAnswers.length > 0 ? mockRoleAnswers.shift()! : mockLastAnswer;
  if (mockRoleAnswers.length === 0) mockLastAnswer = answer;
  // One request per from() (postgrest builders re-send on every `.then`, so the result is created once, pitfall rule).
  let result: Promise<MockResult> | null = null;
  const run = () => (result ??= answer());
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'in', 'limit', 'eq', 'order', 'abortSignal']) {
    q[method] = (...args: unknown[]) => {
      read.calls.push({ method, args });
      return q;
    };
  }
  q.maybeSingle = () => {
    read.calls.push({ method: 'maybeSingle', args: [] });
    return q;
  };
  q.then = (ok: (v: MockResult) => unknown, bad?: (e: unknown) => unknown) => run().then(ok, bad);
  return q;
}

const mockSignOutLocal = jest.fn(async () => {
  await Promise.resolve();
  mockEmit('SIGNED_OUT', null);
});
const mockDirectSignOut = jest.fn(async () => ({ error: null }));

jest.mock('./supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (cb: MockAuthCb) => {
        mockAuthState.subs.push(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                mockAuthState.subs = mockAuthState.subs.filter((f) => f !== cb);
              },
            },
          },
        };
      },
      getSession: async () => ({ data: { session: mockAuthState.session }, error: null }),
      signOut: (...a: unknown[]) => mockDirectSignOut(...(a as [])),
    },
    from: (table: string) => mockFrom(table),
  },
}));
jest.mock('./auth', () => ({ signOutLocal: () => mockSignOutLocal() }));

type IdleState = { warning: boolean; deadline: number | null };
type IdleMod = {
  installWebPlatform: () => unknown;
  takeSignOutReason: () => 'idle' | null;
  subscribeIdle: (cb: (s: IdleState) => void) => () => void;
};
const loadIdle = (): IdleMod => loadWeb() as unknown as IdleMod;

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 24, 4, 30, 0); // 10:00 IST
const STAFF_A: MockSession = { user: { id: '00000000-0000-4000-8000-0000000000a1' }, access_token: 'test-token-a' };
const STAFF_B: MockSession = { user: { id: '00000000-0000-4000-8000-0000000000b2' }, access_token: 'test-token-b' };
const LAST_INPUT_KEY = 'wp_last_input_at';

const staffRows = (role = 'staff') => async (): Promise<MockResult> => ({ data: [{ role }], error: null });
const memberRows = async (): Promise<MockResult> => ({ data: [], error: null });
const failedRead = async (): Promise<MockResult> => ({ data: null, error: { message: 'read failed', code: 'PGRST000' } });
const rejectedRead = async (): Promise<MockResult> => {
  const e = new Error('The operation was aborted.');
  e.name = 'AbortError';
  throw e;
};

/** A registered DOM listener (window or document), with its options as passed. */
type Reg = { target: 'window' | 'document'; type: string; fn: (ev: unknown) => void; opts: unknown };

describe('14 S10 webPlatform.web — idle sign-out (spec §6.3, T6; ux §2; OD-2; I-4)', () => {
  let regs: Reg[];
  let states: IdleState[];

  const capture = (o: unknown) => o === true || (typeof o === 'object' && o !== null && (o as { capture?: unknown }).capture === true);
  const passive = (o: unknown) => typeof o === 'object' && o !== null && (o as { passive?: unknown }).passive === true;

  /** Dispatches one event along window (capture) → document (at target, or on the way) → window (bubble), honouring
   *  stopPropagation / stopImmediatePropagation like a browser. `target: 'document'` for document-targeted events. */
  function fire(type: string, extra: Record<string, unknown> = {}, on: 'window' | 'document' | 'element' = 'element'): void {
    let stop = false;
    let stopNow = false;
    const ev = {
      type,
      bubbles: true,
      cancelable: true,
      isTrusted: true,
      defaultPrevented: false,
      timeStamp: Date.now(),
      target: on === 'window' ? g : doc,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        stop = true;
      },
      stopImmediatePropagation() {
        stop = true;
        stopNow = true;
      },
      ...extra,
    };
    const run = (list: Reg[]) => {
      for (const r of list) {
        if (stopNow) return;
        if (!regs.includes(r)) continue; // removed meanwhile
        r.fn.call(r.target === 'window' ? g : doc, ev);
      }
    };
    const of = (t: 'window' | 'document', cap: boolean | null) =>
      regs.filter((r) => r.target === t && r.type === type && (cap === null || capture(r.opts) === cap));
    if (on === 'window') {
      run(of('window', null));
      return;
    }
    run(of('window', true));
    if (stop) return;
    run(on === 'document' ? of('document', null) : [...of('document', true), ...of('document', false)]);
    if (stop) return;
    run(of('window', false));
  }
  const input = (type: 'pointerdown' | 'keydown' | 'touchstart' = 'pointerdown') => fire(type, { key: 'a' });
  const setVisible = (v: boolean) => {
    doc.visibilityState = v ? 'visible' : 'hidden';
    (doc as unknown as { hidden: boolean }).hidden = !v;
    fire('visibilitychange', {}, 'document');
  };
  const otherTabInput = (at: number, key = LAST_INPUT_KEY) => {
    web.storage.map.set(key, String(at));
    fire('storage', { key, newValue: String(at), oldValue: null, storageArea: web.storage, url: 'http://127.0.0.1:8081/' }, 'window');
  };
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const advance = async (ms: number) => {
    await jest.advanceTimersByTimeAsync(ms);
    await flush();
  };
  const warnings = () => states.filter((s) => s.warning === true).length;
  const roleReads = () => mockReads.filter((r) => r.table === 'my_role_assignments');

  /** Install, subscribe, one pointerdown at T0, then the auth event for `session` and the role read settled. */
  async function start(answer: () => Promise<MockResult>, session: MockSession | null = STAFF_A, event = 'INITIAL_SESSION'): Promise<IdleMod> {
    mockLastAnswer = answer;
    const mod = loadIdle();
    mod.installWebPlatform();
    mod.subscribeIdle((s) => states.push(s));
    input('pointerdown');
    mockEmit(event, session);
    await flush();
    return mod;
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    mockAuthState.subs = [];
    mockAuthState.session = null;
    mockReads.length = 0;
    mockRoleAnswers.length = 0;
    mockLastAnswer = memberRows;
    states = [];
    regs = [];
    const rec =
      (target: 'window' | 'document') =>
      (type: string, fn: (ev: unknown) => void, opts?: unknown): void => {
        if (regs.some((r) => r.target === target && r.type === type && r.fn === fn && capture(r.opts) === capture(opts))) return;
        regs.push({ target, type, fn, opts });
      };
    const unrec =
      (target: 'window' | 'document') =>
      (type: string, fn: (ev: unknown) => void, opts?: unknown): void => {
        regs = regs.filter((r) => !(r.target === target && r.type === type && r.fn === fn && capture(r.opts) === capture(opts)));
      };
    g.addEventListener = rec('window');
    g.removeEventListener = unrec('window');
    (doc as unknown as Record<string, unknown>).addEventListener = rec('document');
    (doc as unknown as Record<string, unknown>).removeEventListener = unrec('document');
    (doc as unknown as { hidden: boolean }).hidden = false;
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockAuthState.subs = [];
  });

  describe('exports and input', () => {
    it('exports takeSignOutReason (null before any sign-out) and subscribeIdle (returns an unsubscribe)', () => {
      const mod = loadIdle();
      expect(typeof mod.takeSignOutReason).toBe('function');
      expect(typeof mod.subscribeIdle).toBe('function');
      mod.installWebPlatform();
      expect(mod.takeSignOutReason()).toBeNull();
      const off = mod.subscribeIdle(() => undefined);
      expect(typeof off).toBe('function');
      expect(() => off()).not.toThrow();
    });

    it('pointerdown, keydown and touchstart listeners are registered at install, passive and capture', () => {
      loadIdle().installWebPlatform();
      for (const type of ['pointerdown', 'keydown', 'touchstart']) {
        const r = regs.filter((x) => x.type === type);
        expect(r.length).toBeGreaterThanOrEqual(1);
        expect(r.every((x) => capture(x.opts) && passive(x.opts))).toBe(true);
      }
    });

    it.each(['pointerdown', 'keydown', 'touchstart'] as const)('%s writes wp_last_input_at = Date.now() (epoch ms)', async (type) => {
      loadIdle().installWebPlatform();
      jest.setSystemTime(T0 + 21_234);
      input(type);
      await flush();
      expect(web.storage.map.get(LAST_INPUT_KEY)).toBe(String(T0 + 21_234));
    });

    it('writes at most once per 15 s', async () => {
      loadIdle().installWebPlatform();
      const writes = () => web.storage.calls.filter((c) => c.op === 'setItem' && c.key === LAST_INPUT_KEY).length;
      input('pointerdown');
      await flush();
      expect(writes()).toBe(1);
      expect(web.storage.map.get(LAST_INPUT_KEY)).toBe(String(T0));
      for (const [at, type] of [
        [1_000, 'keydown'],
        [5_000, 'touchstart'],
        [14_000, 'pointerdown'],
      ] as const) {
        jest.setSystemTime(T0 + at);
        input(type);
        await flush();
      }
      expect(writes()).toBe(1);
      expect(web.storage.map.get(LAST_INPUT_KEY)).toBe(String(T0));
      jest.setSystemTime(T0 + 16_000);
      input('keydown');
      await flush();
      expect(writes()).toBe(2);
      expect(web.storage.map.get(LAST_INPUT_KEY)).toBe(String(T0 + 16_000));
    });

    it('other events and polling are not input: no write, and the idle sign-out still happens on time', async () => {
      const mod = await start(staffRows());
      const fetchSpy = jest.fn(async () => ({ ok: true }));
      const savedFetch = g.fetch;
      g.fetch = fetchSpy;
      try {
        const before = web.storage.calls.filter((c) => c.op === 'setItem' && c.key === LAST_INPUT_KEY).length;
        for (let m = 1; m <= 29; m++) {
          await advance(MIN);
          void (g.fetch as () => Promise<unknown>)(); // a poll every minute
          fire('focus', {}, 'window');
          fire('online', {}, 'window');
          fire('scroll');
          fire('visibilitychange', {}, 'document');
        }
        expect(web.storage.calls.filter((c) => c.op === 'setItem' && c.key === LAST_INPUT_KEY).length).toBe(before);
        await advance(MIN + 30_000);
        expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
        expect(mod.takeSignOutReason()).toBe('idle');
      } finally {
        g.fetch = savedFetch;
      }
    });
  });

  describe('scope (I-4: own role read in webPlatform.web, never index.tsx)', () => {
    it('reads my_role_assignments once per user id with the exact select', async () => {
      await start(staffRows());
      expect(roleReads()).toHaveLength(1);
      const calls = roleReads()[0]!.calls;
      const sel = calls.filter((c) => c.method === 'select');
      const inn = calls.filter((c) => c.method === 'in');
      const lim = calls.filter((c) => c.method === 'limit');
      expect(sel).toHaveLength(1);
      expect(sel[0]!.args[0]).toBe('role');
      expect(inn).toHaveLength(1);
      expect(inn[0]!.args[0]).toBe('role');
      expect([...(inn[0]!.args[1] as string[])].sort()).toEqual(['center_admin', 'platform_admin', 'staff']);
      expect(lim).toHaveLength(1);
      expect(lim[0]!.args[0]).toBe(1);
      expect(mockReads.every((r) => r.table === 'my_role_assignments')).toBe(true);

      for (const ev of ['TOKEN_REFRESHED', 'SIGNED_IN', 'USER_UPDATED', 'INITIAL_SESSION']) {
        mockEmit(ev, STAFF_A);
        await flush();
      }
      await advance(2 * MIN);
      expect(roleReads()).toHaveLength(1);

      mockEmit('SIGNED_IN', STAFF_B);
      await flush();
      expect(roleReads()).toHaveLength(2);
    });

    it('no session → no role read, no warning, no sign-out', async () => {
      const mod = await start(staffRows(), null);
      await advance(31 * MIN);
      expect(roleReads()).toHaveLength(0);
      expect(warnings()).toBe(0);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      expect(mockDirectSignOut).not.toHaveBeenCalled();
      expect(mod.takeSignOutReason()).toBeNull();
    });

    it.each(['staff', 'center_admin', 'platform_admin'])('a %s row qualifies: warned, then signed out', async (role) => {
      const mod = await start(staffRows(role));
      await advance(30 * MIN + 30_000);
      expect(warnings()).toBeGreaterThanOrEqual(1);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(mod.takeSignOutReason()).toBe('idle');
    });

    it('member-only (0 rows) is never warned or signed out (OD-2)', async () => {
      const mod = await start(memberRows);
      await advance(61 * MIN);
      setVisible(false);
      jest.setSystemTime(Date.now() + 40 * MIN);
      setVisible(true);
      await advance(MIN);
      expect(warnings()).toBe(0);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      expect(mockDirectSignOut).not.toHaveBeenCalled();
      expect(mod.takeSignOutReason()).toBeNull();
    });

    it.each([
      ['an error answer', failedRead],
      ['a rejected read (network)', rejectedRead],
    ])('%s leaves the scope unknown: never warns or signs out, and is retried at the next 30 s check', async (_n, bad) => {
      const mod = await start(bad);
      expect(roleReads()).toHaveLength(1);
      await advance(30_000);
      expect(roleReads().length).toBeGreaterThanOrEqual(2);
      await advance(31 * MIN);
      expect(warnings()).toBe(0);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      expect(mod.takeSignOutReason()).toBeNull();
    });

    it('a failed read that succeeds on the retry (staff) then signs out on time', async () => {
      mockRoleAnswers.push(failedRead, staffRows());
      const mod = await start(memberRows);
      expect(roleReads()).toHaveLength(1);
      await advance(30_000);
      expect(roleReads()).toHaveLength(2);
      await advance(29 * MIN);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      await advance(MIN + 30_000);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(mod.takeSignOutReason()).toBe('idle');
    });

    it('SIGNED_OUT clears the scope; a later sign-in of the same user resolves it again', async () => {
      const mod = await start(staffRows());
      mockEmit('SIGNED_OUT', null);
      await flush();
      await advance(31 * MIN);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      expect(mod.takeSignOutReason()).toBeNull();

      input('pointerdown');
      mockEmit('SIGNED_IN', STAFF_A);
      await flush();
      expect(roleReads()).toHaveLength(2);
      await advance(30 * MIN + 30_000);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(mod.takeSignOutReason()).toBe('idle');
    });
  });

  describe('warning and sign-out timing', () => {
    it('28 min: one warning notification with deadline = last input + 30 min; 30 min: signOutLocal once, reason idle once', async () => {
      const mod = await start(staffRows());
      const last = Number(web.storage.map.get(LAST_INPUT_KEY));
      expect(last).toBe(T0);

      await advance(28 * MIN - 1);
      expect(warnings()).toBe(0);
      await advance(30_000 + 1);
      expect(warnings()).toBe(1);
      const w = states.find((s) => s.warning)!;
      expect(w.deadline).toBe(last + 30 * MIN);
      expect(mockSignOutLocal).not.toHaveBeenCalled();

      await advance(90_000 - 1); // 28:30 → 29:59.999 (checks at 29:00 and 29:30)
      expect(warnings()).toBe(1);
      expect(mockSignOutLocal).not.toHaveBeenCalled();

      await advance(30_000 + 1); // by 30:30
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(mockDirectSignOut).not.toHaveBeenCalled(); // through signOutLocal (scope 'local') only
      await advance(5 * MIN);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(warnings()).toBe(1);

      expect(mod.takeSignOutReason()).toBe('idle');
      expect(mod.takeSignOutReason()).toBeNull();
    });

    it('the reason is set before signOutLocal runs (index reads it on the SIGNED_OUT that follows)', async () => {
      let seen: 'idle' | null | undefined;
      let mod: IdleMod | null = null;
      mockSignOutLocal.mockImplementationOnce(async () => {
        seen = mod!.takeSignOutReason();
        mockEmit('SIGNED_OUT', null);
      });
      mod = await start(staffRows());
      await advance(30 * MIN + 30_000);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(seen).toBe('idle');
    });

    it('a non-idle sign-out (SIGNED_OUT from elsewhere) leaves no reason', async () => {
      const mod = await start(staffRows());
      await advance(10 * MIN);
      mockEmit('SIGNED_OUT', null);
      await flush();
      expect(mod.takeSignOutReason()).toBeNull();
    });

    it('wall time: a clock jump past 30 min with no timer fired signs out at the next 30 s check', async () => {
      const mod = await start(staffRows());
      jest.setSystemTime(T0 + 31 * MIN);
      await flush();
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      await advance(30_000);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      expect(mod.takeSignOutReason()).toBe('idle');
    });

    it('input after the warning (Stay / Esc / any key) resets: warning cleared by the next check, no sign-out at 30 min', async () => {
      await start(staffRows());
      await advance(28 * MIN + 30_000);
      expect(warnings()).toBe(1);
      jest.setSystemTime(T0 + 29 * MIN);
      input('keydown');
      await advance(30_000);
      expect(states[states.length - 1]!.warning).toBe(false);
      await advance(5 * MIN);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      await advance(26 * MIN); // 30 min after the 29-min input (≈ 59:00 + one check)
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    });

    it('subscribeIdle: an unsubscribed callback is not called', async () => {
      const mod = await start(staffRows());
      const late = jest.fn();
      const off = mod.subscribeIdle(late);
      off();
      await advance(29 * MIN);
      expect(warnings()).toBe(1);
      expect(late).not.toHaveBeenCalledWith(expect.objectContaining({ warning: true }));
    });

    it('a second installWebPlatform() adds no second watcher: one read, one warning, one sign-out', async () => {
      const mod = await start(staffRows());
      mod.installWebPlatform();
      mockEmit('INITIAL_SESSION', STAFF_A);
      await flush();
      expect(roleReads()).toHaveLength(1);
      await advance(30 * MIN + 30_000);
      expect(warnings()).toBe(1);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    });
  });

  describe('other tabs (storage event)', () => {
    it('a newer wp_last_input_at from another tab resets the timer', async () => {
      await start(staffRows());
      await advance(20 * MIN);
      otherTabInput(T0 + 20 * MIN);
      await advance(10 * MIN + 30_000); // 30:30 after this tab's own input
      expect(warnings()).toBe(0);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      await advance(20 * MIN); // 50:30 = 30:30 after the other tab's input
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    });

    it('a newer value during the warning clears it by the next check and prevents the sign-out', async () => {
      await start(staffRows());
      await advance(28 * MIN + 30_000);
      expect(warnings()).toBe(1);
      otherTabInput(T0 + 28 * MIN + 30_000); // = now
      await advance(30_000);
      expect(states[states.length - 1]!.warning).toBe(false);
      await advance(2 * MIN);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
    });

    it('an older value or another key does not reset the timer', async () => {
      await start(staffRows());
      await advance(10 * MIN);
      otherTabInput(T0 - MIN);
      otherTabInput(T0 + 10 * MIN, 'wp_member_center_x');
      await advance(20 * MIN + 30_000);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    });
  });

  describe('hidden tab returning (visibilitychange → visible)', () => {
    it('after 31 min hidden: signs out during the visibility event, before a poll listener of the same event', async () => {
      const mod = await start(staffRows());
      // A poll listener as the app registers it after install (react-native-web AppState: document, bubble).
      let signOutsSeenByPoll: number | null = null;
      const poll = jest.fn(() => {
        signOutsSeenByPoll = mockSignOutLocal.mock.calls.length;
      });
      (doc as unknown as { addEventListener: (t: string, f: () => void) => void }).addEventListener('visibilitychange', poll);

      await advance(MIN);
      setVisible(false);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      poll.mockClear();
      signOutsSeenByPoll = null;

      jest.setSystemTime(T0 + 31 * MIN); // the tab slept: no timer fired
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      setVisible(true);
      // Synchronously, inside the event: no await, no timer.
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
      if (poll.mock.calls.length > 0) expect(signOutsSeenByPoll).toBe(1);
      await flush();
      expect(mod.takeSignOutReason()).toBe('idle');
      await advance(MIN);
      expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    });

    it('a visible return within the limit does not sign out and lets the poll listener run', async () => {
      await start(staffRows());
      const poll = jest.fn();
      (doc as unknown as { addEventListener: (t: string, f: () => void) => void }).addEventListener('visibilitychange', poll);
      setVisible(false);
      jest.setSystemTime(T0 + 10 * MIN);
      setVisible(true);
      expect(mockSignOutLocal).not.toHaveBeenCalled();
      expect(poll).toHaveBeenCalled();
    });

    it('a member returning after 31 min is not signed out', async () => {
      await start(memberRows);
      setVisible(false);
      jest.setSystemTime(T0 + 31 * MIN);
      setVisible(true);
      await flush();
      expect(mockSignOutLocal).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 S15a (single: session; ruling R32, reviewer S15 N-3; spec §6.3 "R32 shared reason", T6 "S15 ruling tests").
// Appended describe only: the S6/S9/S10 cases and the supabase/auth stand-in above are unchanged (it is reused here).
// Contract: localStorage `wp_sign_out_reason` = JSON.stringify({ r: 'idle' | 'user', at: Date.now() }), exactly these
// two keys (no user id, no token); writes in try/catch. `noteUserSignOut()` writes 'user'; the idle sign-out in check()
// writes 'idle' right after `reason = 'idle'` (so before signOutLocal runs). In the SIGNED_OUT branch, before the S10
// heuristic: if `reason === null` and the record parses with r ∈ {'idle','user'} and 0 ≤ Date.now() − at ≤ 10 000,
// reason = r; otherwise the S10 heuristic is unchanged and a malformed, stale or future record is ignored.
// ---------------------------------------------------------------------------------------------------------------
describe('14 S15a webPlatform.web — S15 R32 shared sign-out reason (spec §6.3, T6)', () => {
  const REASON_KEY = 'wp_sign_out_reason';
  type R32Mod = IdleMod & { noteUserSignOut: () => void; takeSignOutReason: () => 'idle' | 'user' | null };

  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** A fresh module (isolateModules), installed, with `session` signed in and its role read settled. */
  async function boot(answer: () => Promise<MockResult>, session: MockSession | null = STAFF_A): Promise<R32Mod> {
    jest.clearAllTimers();
    mockAuthState.subs = [];
    mockLastAnswer = answer;
    const mod = loadWeb() as unknown as R32Mod;
    mod.installWebPlatform();
    mockEmit('INITIAL_SESSION', session);
    await flush();
    return mod;
  }
  /** The stored record, parsed (throws on a missing or malformed value so the assertion names it). */
  const stored = (): Record<string, unknown> => {
    const raw = web.storage.map.get(REASON_KEY);
    if (raw === undefined) throw new Error(`${REASON_KEY} not written`);
    return JSON.parse(raw) as Record<string, unknown>;
  };
  /** Another tab's record (the storage map only: localStorage writes of other tabs are not events here). */
  const otherTab = (value: string) => web.storage.map.set(REASON_KEY, value);

  beforeEach(() => {
    jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    mockAuthState.subs = [];
    mockAuthState.session = null;
    mockReads.length = 0;
    mockRoleAnswers.length = 0;
    mockLastAnswer = memberRows;
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockAuthState.subs = [];
  });

  it("(1) noteUserSignOut() writes wp_sign_out_reason = exactly {r:'user', at: now}; takeSignOutReason() → 'user' once", async () => {
    const mod = await boot(memberRows);
    jest.setSystemTime(T0 + 5_000);
    mod.noteUserSignOut();
    const rec = stored();
    expect(Object.keys(rec).sort()).toEqual(['at', 'r']);
    expect(rec).toEqual({ r: 'user', at: T0 + 5_000 });
    mockEmit('SIGNED_OUT', null);
    await flush();
    expect(mod.takeSignOutReason()).toBe('user');
    expect(mod.takeSignOutReason()).toBeNull();
  });

  it("(2) the idle sign-out writes exactly {r:'idle', at: now}, before signOutLocal runs", async () => {
    let seenBefore: Record<string, unknown> | 'missing' | null = null;
    mockSignOutLocal.mockImplementationOnce(async () => {
      const raw = web.storage.map.get(REASON_KEY);
      seenBefore = raw === undefined ? 'missing' : (JSON.parse(raw) as Record<string, unknown>);
      mockEmit('SIGNED_OUT', null);
    });
    const mod = await boot(staffRows());
    await jest.advanceTimersByTimeAsync(30 * MIN + 30_000);
    await flush();
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    expect(seenBefore).not.toBe('missing'); // the record exists when signOutLocal starts
    const rec = stored();
    expect(Object.keys(rec).sort()).toEqual(['at', 'r']);
    expect(rec.r).toBe('idle');
    expect(typeof rec.at).toBe('number');
    expect(rec.at as number).toBeGreaterThanOrEqual(T0 + 30 * MIN);
    expect(rec.at as number).toBeLessThanOrEqual(T0 + 30 * MIN + 30_000);
    expect(seenBefore).toEqual(rec);
    expect(mod.takeSignOutReason()).toBe('idle');
  });

  it("(3) another tab's {r:'user', at: now − 2 s} then SIGNED_OUT → 'user' once, then null", async () => {
    // Staff 10 min after its last input: the S10 heuristic alone would give null (and never 'user').
    const mod = await boot(staffRows());
    jest.setSystemTime(T0 + 10 * MIN);
    otherTab(JSON.stringify({ r: 'user', at: T0 + 10 * MIN - 2_000 }));
    mockEmit('SIGNED_OUT', null);
    await flush();
    expect(mod.takeSignOutReason()).toBe('user');
    expect(mod.takeSignOutReason()).toBeNull();
    expect(mockSignOutLocal).not.toHaveBeenCalled();

    // The same with another tab's 'idle' at a member tab (the S10 heuristic never applies to a member).
    const member = await boot(memberRows);
    otherTab(JSON.stringify({ r: 'idle', at: Date.now() - 2_000 }));
    mockEmit('SIGNED_OUT', null);
    await flush();
    expect(member.takeSignOutReason()).toBe('idle');
    expect(member.takeSignOutReason()).toBeNull();
  });

  it('(4) a record at now − 11 s is not used: staff past 30 min → S10 heuristic idle; otherwise null', async () => {
    // Staff whose last input is 31 min old (the tab slept: no 30 s check ran), another tab's stale 'user' record.
    const staff = await boot(staffRows());
    jest.setSystemTime(T0 + 31 * MIN);
    otherTab(JSON.stringify({ r: 'user', at: Date.now() - 11_000 }));
    mockEmit('SIGNED_OUT', null);
    await flush();
    expect(staff.takeSignOutReason()).toBe('idle');

    // Member: a stale 'user' or 'idle' record → null.
    for (const r of ['user', 'idle']) {
      const member = await boot(memberRows);
      otherTab(JSON.stringify({ r, at: Date.now() - 11_000 }));
      mockEmit('SIGNED_OUT', null);
      await flush();
      expect(member.takeSignOutReason()).toBeNull();
    }
  });

  it('(5) future at, unknown r, malformed JSON or a throwing getItem → null, no throw; a throwing setItem never throws', async () => {
    const bad = [
      JSON.stringify({ r: 'user', at: T0 + 60_000 }), // future
      JSON.stringify({ r: 'admin', at: T0 - 1_000 }), // unknown r
      JSON.stringify({ r: 'user', at: String(T0 - 1_000) }), // at not a number
      JSON.stringify({ at: T0 - 1_000 }), // no r
      '{not json',
      'null',
      '42',
    ];
    for (const value of bad) {
      const member = await boot(memberRows);
      otherTab(value);
      expect(() => mockEmit('SIGNED_OUT', null)).not.toThrow();
      await flush();
      expect(member.takeSignOutReason()).toBeNull();
    }

    const blocked = await boot(memberRows);
    otherTab(JSON.stringify({ r: 'user', at: Date.now() - 1_000 }));
    web.storage.setFailure('get');
    expect(() => mockEmit('SIGNED_OUT', null)).not.toThrow();
    await flush();
    expect(blocked.takeSignOutReason()).toBeNull();

    web.storage.setFailure('set');
    const full = await boot(memberRows);
    expect(() => full.noteUserSignOut()).not.toThrow();
    expect(full.takeSignOutReason()).toBe('user'); // the in-tab reason still holds (S10 contract)
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 S15b (single: session, idle watcher; ruling R34, reviewer S15 N-2; spec §6.3 "R34 future last-input", T6 "S15
// ruling tests"). Appended describe only: the S6/S9/S10/S15a cases and the supabase/auth stand-in above are unchanged
// (it is reused here). Contract: `storedLastInput()` returns 0 when the stored `wp_last_input_at` is > Date.now()
// (besides non-finite and ≤ 0); `onStorage` ignores a value > Date.now(); a value equal to now is accepted. Not clamped:
// a clamp re-read every 30 s would defer the sign-out indefinitely.
// ---------------------------------------------------------------------------------------------------------------
describe('14 S15b webPlatform.web — S15 R34 future last-input (spec §6.3, T6)', () => {
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const advance = async (ms: number) => {
    await jest.advanceTimersByTimeAsync(ms);
    await flush();
  };
  let states: IdleState[];
  const warnings = () => states.filter((s) => s.warning === true);
  const input = () => web.windowEvents.dispatch('pointerdown', { key: 'a' });
  /** Another tab wrote `at`: the shared storage holds it and this tab gets the `storage` event. */
  const otherTabInput = (at: number) => {
    web.storage.map.set(LAST_INPUT_KEY, String(at));
    web.windowEvents.dispatch('storage', { key: LAST_INPUT_KEY, newValue: String(at), oldValue: null });
  };
  /** A fresh module, installed at the current time, subscribed, then INITIAL_SESSION staff with the role read settled. */
  async function boot(): Promise<IdleMod> {
    mockLastAnswer = staffRows();
    const mod = loadIdle();
    mod.installWebPlatform();
    mod.subscribeIdle((s) => states.push(s));
    mockEmit('INITIAL_SESSION', STAFF_A);
    await flush();
    return mod;
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    mockAuthState.subs = [];
    mockAuthState.session = null;
    mockReads.length = 0;
    mockRoleAnswers.length = 0;
    mockLastAnswer = memberRows;
    states = [];
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockAuthState.subs = [];
  });

  it('(1) a stored now + 2 h at install, staff, no input → warning at 28 min and sign-out at 30 min after install', async () => {
    web.storage.map.set(LAST_INPUT_KEY, String(T0 + 2 * 60 * MIN));
    const mod = await boot();
    await advance(28 * MIN - 30_000);
    expect(warnings()).toHaveLength(0);
    await advance(30_000); // the 28:00 check
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.deadline).toBe(T0 + 30 * MIN);
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    await advance(2 * MIN - 1); // 28:00 → 29:59.999
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    await advance(1); // the 30:00 check
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    expect(mod.takeSignOutReason()).toBe('idle');
  });

  it('(2) a storage event with now + 1 h is ignored: sign-out 30 min after the last real input', async () => {
    const mod = await boot();
    input(); // real input at T0
    await flush();
    await advance(5 * MIN);
    otherTabInput(Date.now() + 60 * MIN);
    await advance(25 * MIN - 1); // up to 29:59.999 after the real input
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]!.deadline).toBe(T0 + 30 * MIN);
    await advance(30_000 + 1); // by 30:30
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    expect(mod.takeSignOutReason()).toBe('idle');
  });

  it('(3) a value exactly now is accepted (storage event, and the stored value read by the check)', async () => {
    await boot();
    input();
    await flush();
    await advance(10 * MIN);
    otherTabInput(Date.now()); // exactly now: T0 + 10 min
    await advance(20 * MIN + 30_000); // 30:30 after the own input, 20:30 after the other tab's
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    expect(warnings()).toHaveLength(0);

    // Stored only (no event), equal to the time of the next 30 s check: read by storedLastInput() at that check.
    const nextCheck = Date.now() + 30_000;
    web.storage.map.set(LAST_INPUT_KEY, String(nextCheck));
    await advance(30_000);
    await advance(29 * MIN); // 29:00 after nextCheck; 39:00+ after the storage event's value
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    await advance(MIN + 30_000);
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14-B B4 (single: session, idle input; architect ruling R26 (DC-8): no `holdIdle`, a bare `click` counts as input;
// plan-14B B4 "Tests first"). Appended describe only: the S6/S9/S10/S15a/S15b cases and the supabase/auth stand-in above
// are unchanged (reused here). Contract: `installIdle()` registers `click` beside pointerdown/keydown/touchstart with the
// same window, capture + passive options; a bare `click` (no pointerdown, e.g. a screen-reader activation) writes
// `wp_last_input_at` and so restarts the 30-min clock.
// ---------------------------------------------------------------------------------------------------------------
describe('14-B B4 webPlatform.web — R26 a bare click is idle input (spec §6.3, T6; ux §2)', () => {
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const advance = async (ms: number) => {
    await jest.advanceTimersByTimeAsync(ms);
    await flush();
  };
  let states: IdleState[];
  let regs: { type: string; opts: unknown }[];
  const warnings = () => states.filter((s) => s.warning === true);
  const capture = (o: unknown) =>
    o === true ||
    (typeof o === 'object' && o !== null && (o as { capture?: unknown }).capture === true);
  const passive = (o: unknown) =>
    typeof o === 'object' && o !== null && (o as { passive?: unknown }).passive === true;
  const lastInputWrites = () =>
    web.storage.calls.filter((c) => c.op === 'setItem' && c.key === LAST_INPUT_KEY).length;

  async function boot(): Promise<IdleMod> {
    mockLastAnswer = staffRows();
    const mod = loadIdle();
    mod.installWebPlatform();
    mod.subscribeIdle((s) => states.push(s));
    mockEmit('INITIAL_SESSION', STAFF_A);
    await flush();
    return mod;
  }

  beforeEach(() => {
    jest.useFakeTimers({
      now: T0,
      doNotFake: ['nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    mockAuthState.subs = [];
    mockAuthState.session = null;
    mockReads.length = 0;
    mockRoleAnswers.length = 0;
    mockLastAnswer = memberRows;
    states = [];
    regs = [];
    // Record the options of every window listener, then forward to the webGlobals event hub (dispatch still works).
    const add = web.windowEvents.addEventListener as (
      type: string,
      fn: (ev: unknown) => void,
      opts?: unknown,
    ) => void;
    g.addEventListener = (type: string, fn: (ev: unknown) => void, opts?: unknown) => {
      regs.push({ type, opts });
      add(type, fn, opts);
    };
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockAuthState.subs = [];
  });

  it('a click listener is registered on window at install, capture + passive (same options as pointerdown)', () => {
    loadIdle().installWebPlatform();
    const clicks = regs.filter((r) => r.type === 'click');
    expect(clicks.length).toBeGreaterThanOrEqual(1);
    expect(clicks.some((r) => capture(r.opts) && passive(r.opts))).toBe(true);
    const pd = regs.filter((r) => r.type === 'pointerdown');
    expect(pd.length).toBeGreaterThanOrEqual(1);
  });

  it('a bare click (no pointerdown) writes wp_last_input_at = Date.now() (epoch ms)', async () => {
    loadIdle().installWebPlatform();
    expect(lastInputWrites()).toBe(0);
    jest.setSystemTime(T0 + 21_234);
    web.windowEvents.dispatch('click', {});
    await flush();
    expect(lastInputWrites()).toBe(1);
    expect(web.storage.map.get(LAST_INPUT_KEY)).toBe(String(T0 + 21_234));
  });

  it('staff: a bare click at 29 min → no sign-out at 30 min; sign-out at click + 30 min with reason idle', async () => {
    const mod = await boot();
    web.windowEvents.dispatch('pointerdown', { key: 'a' }); // last real input at T0
    await flush();
    await advance(29 * MIN);
    expect(warnings().length).toBeGreaterThanOrEqual(1); // warned at 28 min
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    const clickAt = Date.now(); // T0 + 29 min
    web.windowEvents.dispatch('click', {});
    await flush();
    expect(web.storage.map.get(LAST_INPUT_KEY)).toBe(String(clickAt));
    await advance(MIN + 30_000); // T0 + 30:30, past the old deadline
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    expect(states[states.length - 1]!.warning).toBe(false);
    await advance(28 * MIN); // click + 29:30
    expect(mockSignOutLocal).not.toHaveBeenCalled();
    await advance(MIN); // by click + 30:30
    expect(mockSignOutLocal).toHaveBeenCalledTimes(1);
    expect(mod.takeSignOutReason()).toBe('idle');
  });
});

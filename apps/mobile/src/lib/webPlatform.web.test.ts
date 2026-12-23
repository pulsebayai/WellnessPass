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

// Web build only (14 spec §3.5, §4.2a; ux §0.3): installWebPlatform() runs once at module load of _layout.tsx.
// (c) first of all marks the app as booted for the watchdog and, if its fallback is already showing, removes it and
//     un-hides the app root (a late boot wins over the 20 s timer fallback only); when the watchdog found a missing
//     feature (window.__wpUnsupported === true, ruling R7) the fallback and the hidden root stay as they are;
// (d) AccessibilityInfo.sendAccessibilityEvent (absent in react-native-web) as a focus shim (ruling R8): 'focus' on a
//     DOM node makes a non-focusable node script-focusable (tabindex="-1") and focuses it; anything else is a no-op;
//     it never throws;
// (a) one visually hidden polite live region; AccessibilityInfo.announceForAccessibility (a no-op in
//     react-native-web) clears it now and sets the text on the next frame, so the same message twice is announced;
// plus one stylesheet: the :focus-visible ring and the pointer cursor on pressables. Idempotent.
import { AccessibilityInfo } from 'react-native';

type El = {
  id: string;
  textContent: string | null;
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  appendChild(child: El): unknown;
  remove(): void;
};
type Doc = {
  head?: El | null;
  body?: El | null;
  createElement(tag: string): El;
  getElementById(id: string): El | null;
};
type FocusHandle = {
  focus?: unknown;
  tabIndex?: unknown;
  hasAttribute?: (name: string) => boolean;
  setAttribute?: (name: string, value: string) => void;
};
type WebGlobal = {
  __wpBooted?: boolean;
  __wpUnsupported?: unknown;
  document?: Doc;
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
};

const LIVE_ID = 'wp-live-region';
const STYLE_ID = 'wp-web-style';
const VISUALLY_HIDDEN =
  'position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
const CSS =
  ':focus-visible{outline:2px solid #245c48;outline-offset:2px}' + '[role=button],[role=link],[role=radio]{cursor:pointer}';

function sendAccessibilityEvent(handle: unknown, eventType: string): void {
  try {
    if (eventType !== 'focus') return;
    if (handle === null || typeof handle !== 'object') return;
    const h = handle as FocusHandle;
    if (typeof h.focus !== 'function') return;
    if (
      typeof h.hasAttribute === 'function' &&
      !h.hasAttribute('tabindex') &&
      typeof h.tabIndex === 'number' &&
      h.tabIndex < 0
    ) {
      h.setAttribute?.('tabindex', '-1');
    }
    (h.focus as () => void).call(h);
  } catch {
    /* ignore */
  }
}

export function installWebPlatform(): void {
  const g = globalThis as unknown as WebGlobal;
  g.__wpBooted = true;
  (AccessibilityInfo as unknown as { sendAccessibilityEvent: (handle: unknown, eventType: string) => void }).sendAccessibilityEvent =
    sendAccessibilityEvent;
  const doc = g.document;
  if (!doc) return;

  if (g.__wpUnsupported !== true) {
    doc.getElementById('wp-fallback')?.remove();
    const root = doc.getElementById('root');
    if (root && root.style.display === 'none') root.style.display = '';
  }

  const parent = doc.body ?? doc.head;
  let region = doc.getElementById(LIVE_ID);
  if (!region && parent) {
    region = doc.createElement('div');
    region.id = LIVE_ID;
    region.setAttribute('aria-live', 'polite');
    region.setAttribute('aria-atomic', 'true');
    region.setAttribute('style', VISUALLY_HIDDEN);
    parent.appendChild(region);
  }
  if (region) {
    const live = region;
    let frame: number | null = null;
    AccessibilityInfo.announceForAccessibility = (text: string) => {
      live.textContent = '';
      if (frame !== null) g.cancelAnimationFrame?.(frame);
      const set = () => {
        frame = null;
        live.textContent = text;
      };
      if (g.requestAnimationFrame) frame = g.requestAnimationFrame(set);
      else set();
    };
  }

  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (doc.head ?? parent)?.appendChild(style);
  }
}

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
// (S10, spec §6.3, OD-2, plan I-4) the idle sign-out watcher: input listeners, a 30 s check and a visibility check,
// with its own role-scope read; see installIdle() below.
import { AccessibilityInfo } from 'react-native';

export type SignOutReason = 'idle' | 'user';
export type IdleState = { warning: boolean; deadline: number | null };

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

  installIdle();
}

// ---------------------------------------------------------------------------------------------------------------
// S10 idle sign-out (spec §6.3; ux §2; OD-2: accounts with a staff/center_admin/platform_admin role only; I-4: the
// scope is read here, once per user id, so every route is covered, not only `/`).
// - pointerdown/keydown/touchstart (window, capture, passive) are input; `wp_last_input_at` (epoch ms) is written at
//   most once per 15 s and shared with other tabs through the `storage` event. Polling and other events are not input.
// - A check every 30 s while a session exists (wall time) and on visibilitychange → visible (window, capture: before react-native-web's
//   AppState listener on document and auth-js's on window). ≥ 28 min → warning; ≥ 30 min → reason 'idle', then
//   signOutLocal() (scope 'local'). A visibility check that signs out stops the event, so no screen re-reads with
//   the old session on return.
// - Scope: unknown (failed read, retried at the next check) and member never warn or sign out.
const IDLE_SIGN_OUT_MS = 30 * 60_000;
const IDLE_WARN_MS = 28 * 60_000;
const INPUT_WRITE_THROTTLE_MS = 15_000;
const IDLE_CHECK_MS = 30_000;
const LAST_INPUT_KEY = 'wp_last_input_at';
// R32 (S15a, spec §6.3): the reason of an app-started sign-out, shared with other tabs: exactly { r, at }.
const SIGN_OUT_REASON_KEY = 'wp_sign_out_reason';
const SIGN_OUT_REASON_MAX_AGE_MS = 10_000;
const STAFF_ROLES = ['staff', 'center_admin', 'platform_admin'];

type IdleEvent = { type?: string; key?: string | null; newValue?: string | null; stopImmediatePropagation?: () => void };
type IdleGlobal = {
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  addEventListener?: (type: string, fn: (ev: IdleEvent) => void, opts?: unknown) => void;
  document?: { visibilityState?: string };
};

type Deps = { supabase: typeof import('./supabase').supabase; signOutLocal: typeof import('./auth').signOutLocal };

/** The Supabase client and signOutLocal, loaded at install (not at module load): this module is also loaded by the
 *  stylesheet-only checks, where no client can be built; there the watcher stays off. The app always has a client
 *  (index.tsx imports the same module, and the build refuses a missing key, D-71). */
function loadDeps(): Deps | null {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports -- lazy load at install, see above */
    const { supabase } = require('./supabase') as typeof import('./supabase');
    const { signOutLocal } = require('./auth') as typeof import('./auth');
    /* eslint-enable @typescript-eslint/no-require-imports */
    return { supabase, signOutLocal };
  } catch {
    return null;
  }
}

let deps: Deps | null = null;
let idleInstalled = false;
let sessionUserId: string | null = null;
let scopeUserId: string | null = null;
let scope: 'pending' | 'unknown' | 'member' | 'staff' | null = null;
let scopeSeq = 0;
let lastInput = 0;
let lastWrite: number | null = null;
let signingOut = false;
let timer: ReturnType<typeof setInterval> | null = null;
// R33 (S15b): true once a visibility sign-out stopped the event, so auth-js missed it and its ticker stays stopped;
// from then on the watcher starts/stops auto-refresh itself (SIGNED_IN while visible, hide/show).
let refreshOwned = false;
let reason: SignOutReason | null = null;
let state: IdleState = { warning: false, deadline: null };
const listeners = new Set<(s: IdleState) => void>();

function setState(next: IdleState): void {
  if (next.warning === state.warning && next.deadline === state.deadline) return;
  state = next;
  for (const cb of [...listeners]) cb(next);
}

function storedLastInput(): number {
  try {
    const v = Number((globalThis as unknown as IdleGlobal).localStorage?.getItem(LAST_INPUT_KEY));
    // R34: a future value is ignored, not clamped (clamping would defer the idle sign-out indefinitely).
    return Number.isFinite(v) && v > 0 && v <= Date.now() ? v : 0;
  } catch {
    return 0;
  }
}

/** R32: writes { r, at: now } for other tabs; blocked storage is ignored. */
function writeSignOutReason(r: SignOutReason): void {
  try {
    (globalThis as unknown as IdleGlobal).localStorage?.setItem(SIGN_OUT_REASON_KEY, JSON.stringify({ r, at: Date.now() }));
  } catch {
    /* storage blocked: ignored */
  }
}

/** R32: another tab's reason, only when it is 'idle' or 'user' and 0 ≤ now − at ≤ 10 s; anything else → null. */
function readSignOutReason(): SignOutReason | null {
  try {
    const raw = (globalThis as unknown as IdleGlobal).localStorage?.getItem(SIGN_OUT_REASON_KEY);
    if (typeof raw !== 'string') return null;
    const rec = JSON.parse(raw) as unknown;
    if (rec === null || typeof rec !== 'object') return null;
    const { r, at } = rec as { r?: unknown; at?: unknown };
    if (r !== 'idle' && r !== 'user') return null;
    if (typeof at !== 'number' || !Number.isFinite(at)) return null;
    const age = Date.now() - at;
    return age >= 0 && age <= SIGN_OUT_REASON_MAX_AGE_MS ? r : null;
  } catch {
    return null;
  }
}

function onInput(): void {
  const now = Date.now();
  lastInput = Math.max(lastInput, now);
  if (lastWrite !== null && now - lastWrite < INPUT_WRITE_THROTTLE_MS) return;
  lastWrite = now;
  try {
    (globalThis as unknown as IdleGlobal).localStorage?.setItem(LAST_INPUT_KEY, String(now));
  } catch {
    /* storage blocked: BrowserGate shows its screen */
  }
}

function onStorage(ev: IdleEvent): void {
  if (ev.key !== LAST_INPUT_KEY) return;
  const v = Number(ev.newValue);
  if (Number.isFinite(v) && v <= Date.now() && v > lastInput) lastInput = v;
}

function readScope(userId: string): void {
  const seq = ++scopeSeq;
  scopeUserId = userId;
  scope = 'pending';
  const done = (next: 'unknown' | 'member' | 'staff') => {
    if (seq === scopeSeq && scopeUserId === userId) scope = next;
  };
  try {
    Promise.resolve(deps!.supabase.from('my_role_assignments').select('role').in('role', STAFF_ROLES).limit(1)).then(
      ({ data, error }) => done(error || !Array.isArray(data) ? 'unknown' : data.length > 0 ? 'staff' : 'member'),
      () => done('unknown'),
    );
  } catch {
    done('unknown');
  }
}

/** Runs the idle rule now; returns true when it started the sign-out. */
function check(): boolean {
  if (!sessionUserId || signingOut) return false;
  if (scope === 'unknown') readScope(sessionUserId);
  if (scope !== 'staff') {
    setState({ warning: false, deadline: null });
    return false;
  }
  const last = Math.max(lastInput, storedLastInput());
  lastInput = last;
  const now = Date.now();
  if (now - last >= IDLE_SIGN_OUT_MS) {
    signingOut = true;
    reason = 'idle';
    writeSignOutReason('idle');
    setState({ warning: false, deadline: null });
    deps!.signOutLocal().then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      signingOut = false;
    });
    return true;
  }
  if (now - last >= IDLE_WARN_MS) setState({ warning: true, deadline: last + IDLE_SIGN_OUT_MS });
  else setState({ warning: false, deadline: null });
  return false;
}

function startRefresh(): void {
  try {
    void Promise.resolve(deps!.supabase.auth.startAutoRefresh()).catch(() => undefined);
  } catch {
    /* ignored */
  }
}

function stopRefresh(): void {
  try {
    void Promise.resolve(deps!.supabase.auth.stopAutoRefresh()).catch(() => undefined);
  } catch {
    /* ignored */
  }
}

function onVisibility(ev: IdleEvent): void {
  if ((globalThis as unknown as IdleGlobal).document?.visibilityState !== 'visible') {
    if (refreshOwned && sessionUserId) stopRefresh();
    return;
  }
  if (check()) {
    ev.stopImmediatePropagation?.();
    refreshOwned = true;
    return;
  }
  if (refreshOwned && sessionUserId) startRefresh();
}

function installIdle(): void {
  if (idleInstalled) return;
  deps = loadDeps();
  if (!deps) return;
  idleInstalled = true;
  const g = globalThis as unknown as IdleGlobal;
  lastInput = storedLastInput() || Date.now();
  const opts = { capture: true, passive: true };
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'click']) g.addEventListener?.(type, onInput, opts);
  g.addEventListener?.('storage', onStorage);
  g.addEventListener?.('visibilitychange', onVisibility, true);
  deps.supabase.auth.onAuthStateChange((event, session) => {
    const uid = session?.user.id ?? null;
    if (event === 'SIGNED_OUT' || !uid) {
      // R32: another tab's recorded reason (within 10 s) comes first.
      if (event === 'SIGNED_OUT' && reason === null) reason = readSignOutReason();
      // Another tab's idle sign-out reaches this tab as SIGNED_OUT: show the idle line here too, never "access changed".
      if (event === 'SIGNED_OUT' && reason === null && scope === 'staff' && Date.now() - Math.max(lastInput, storedLastInput()) >= IDLE_SIGN_OUT_MS) {
        reason = 'idle';
      }
      sessionUserId = null;
      if (timer !== null) clearInterval(timer);
      timer = null;
      scopeUserId = null;
      scope = null;
      scopeSeq++;
      setState({ warning: false, deadline: null });
      return;
    }
    sessionUserId = uid;
    // The 30 s check runs only while a session exists (no timer on a signed-out page).
    if (timer === null) timer = setInterval(check, IDLE_CHECK_MS);
    if (event === 'SIGNED_IN') {
      reason = null;
      // R33: after a stopped visibility event the watcher owns auto-refresh (auth-js missed that event).
      if (refreshOwned && g.document?.visibilityState === 'visible') startRefresh();
    }
    if ((event === 'INITIAL_SESSION' || event === 'SIGNED_IN') && uid !== scopeUserId) readScope(uid);
  });
}

/** The reason of the last app-started sign-out ('idle' after the 30-min sign-out, 'user' after the idle dialog's
 *  Sign out), returned once, then null. */
export function takeSignOutReason(): SignOutReason | null {
  const r = reason;
  reason = null;
  return r;
}

/** Calls `cb` on every change of the warning state (deadline = last input + 30 min while warning). */
export function subscribeIdle(cb: (s: IdleState) => void): () => void {
  listeners.add(cb);
  if (state.warning) cb(state);
  return () => {
    listeners.delete(cb);
  };
}

/** A user-chosen Sign out (idle dialog, and from S15a R32 Index's `signOut`): Sign in then shows no info line
 *  (designer S10 ruling (2)); recorded for other tabs as 'user'. */
export function noteUserSignOut(): void {
  reason = 'user';
  writeSignOutReason('user');
}

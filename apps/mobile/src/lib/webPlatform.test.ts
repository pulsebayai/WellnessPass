// 14 S6 (batch W-SHIM; spec §3.5, T4): the native `webPlatform.ts` is a no-op, so the one `_layout.tsx` call is
// harmless on Android. `installWebPlatform()` returns undefined, touches no `document`/`window` DOM API (none
// exists on native: no stub is installed here, so any DOM access throws), sets no `__wpBooted`, and leaves
// `AccessibilityInfo.announceForAccessibility` the same function. (S10 adds the idle exports and their cases.)
import { AccessibilityInfo } from 'react-native';
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type Mod = { installWebPlatform: () => unknown };
function loadNative(): Mod {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./webPlatform');
  });
  return mod as unknown as Mod;
}

const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  jest.clearAllMocks();
  delete g.__wpBooted;
});

describe('14 S6 webPlatform (native no-op, spec §3.5)', () => {
  it('jest resolves ./webPlatform to the native file (not .web)', () => {
    const p = (require as unknown as { resolve: (id: string) => string }).resolve('./webPlatform');
    expect(p).toMatch(/[\\/]webPlatform\.ts$/);
  });

  it('installWebPlatform() returns undefined and does not throw with no DOM present', () => {
    expect(g.document).toBeUndefined();
    const { installWebPlatform } = loadNative();
    expect(typeof installWebPlatform).toBe('function');
    expect(installWebPlatform()).toBeUndefined();
    expect(installWebPlatform()).toBeUndefined();
  });

  it('sets no window.__wpBooted and adds no window listener', () => {
    const add = jest.fn();
    const savedAdd = g.addEventListener;
    g.addEventListener = add;
    try {
      loadNative().installWebPlatform();
      expect(g.__wpBooted).toBeUndefined();
      expect(add).not.toHaveBeenCalled();
    } finally {
      if (savedAdd === undefined) delete g.addEventListener;
      else g.addEventListener = savedAdd;
    }
  });

  it('leaves AccessibilityInfo.announceForAccessibility the same function', () => {
    const before = AccessibilityInfo.announceForAccessibility;
    loadNative().installWebPlatform();
    expect(AccessibilityInfo.announceForAccessibility).toBe(before);
  });
});

// 14 S10 (spec §6.3; plan "Files that change" webPlatform.ts): the native file gains the idle exports as no-ops, so
// shared code (index.tsx, IdleSignOut) can import them on Android: `takeSignOutReason()` is always null and
// `subscribeIdle(cb)` returns an unsubscribe and never calls `cb`. No listener, no timer, no Supabase read on native.
type IdleNative = {
  installWebPlatform: () => unknown;
  takeSignOutReason?: () => unknown;
  subscribeIdle?: (cb: (s: unknown) => void) => unknown;
};

describe('14 S10 webPlatform (native idle no-ops)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('takeSignOutReason() is a function that returns null, every time', () => {
    const mod = loadNative() as unknown as IdleNative;
    expect(typeof mod.takeSignOutReason).toBe('function');
    mod.installWebPlatform();
    expect(mod.takeSignOutReason!()).toBeNull();
    expect(mod.takeSignOutReason!()).toBeNull();
  });

  it('subscribeIdle(cb) returns an unsubscribe function; cb is never called, even after 61 min; no listener, no timer', () => {
    jest.useFakeTimers();
    const add = jest.fn();
    const savedAdd = g.addEventListener;
    g.addEventListener = add;
    try {
      const mod = loadNative() as unknown as IdleNative;
      expect(typeof mod.subscribeIdle).toBe('function');
      mod.installWebPlatform();
      const cb = jest.fn();
      const off = mod.subscribeIdle!(cb);
      expect(typeof off).toBe('function');
      expect(jest.getTimerCount()).toBe(0);
      jest.advanceTimersByTime(61 * 60_000);
      expect(cb).not.toHaveBeenCalled();
      expect(() => (off as () => void)()).not.toThrow();
      expect(add).not.toHaveBeenCalled();
    } finally {
      if (savedAdd === undefined) delete g.addEventListener;
      else g.addEventListener = savedAdd;
    }
  });
});

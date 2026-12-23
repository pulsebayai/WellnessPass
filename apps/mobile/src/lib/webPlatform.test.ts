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

// 14 maint dialog-focus (batch W-FOCUS; architect ruling 25 Dec, sdlc/maint/14-dialog-focus.md): the native half of
// `useWebDialog`. Native returns `false` (BottomSheet keeps its 150 ms title focus timer on Android) and calls no React
// hook, so the native behaviour is identical to before. Called here outside any component: a React hook call would
// throw ("Invalid hook call" / no dispatcher), so a plain return proves no hook runs.
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type DialogHook = (a: { open: boolean; titleRef: { current: unknown }; onEscape: () => void }) => unknown;
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;

function loadNative(): DialogHook {
  let mod: { useWebDialog?: DialogHook } = {};
  jest.isolateModules(() => {
    mod = require('./useWebDialog');
  });
  return mod.useWebDialog as DialogHook;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('14 maint W-FOCUS useWebDialog (native): returns false, calls no hook', () => {
  it('jest resolves ./useWebDialog to the native file', () => {
    expect(requireResolve('./useWebDialog')).toMatch(/[\\/]useWebDialog\.ts$/);
  });

  it('returns exactly false for open and closed, outside a component, and never calls onEscape or the title', () => {
    const useWebDialog = loadNative();
    const onEscape = jest.fn();
    const focus = jest.fn();
    const titleRef = { current: { focus } };
    expect(useWebDialog({ open: true, titleRef, onEscape })).toBe(false);
    expect(useWebDialog({ open: false, titleRef, onEscape })).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });
});

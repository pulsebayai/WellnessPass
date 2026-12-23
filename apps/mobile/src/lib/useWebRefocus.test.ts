// 14 S9 addendum (architect ruling R9; spec §3.11, T6): `useWebRefocus(ref, signal)`.
// - native `useWebRefocus.ts`: what jest (native resolver) loads for './useWebRefocus'; an empty function: never focuses;
// - web `useWebRefocus.web.ts` (loaded by its explicit path): `useEffect` + `requestAnimationFrame` → `ref.current?.focus()`
//   when `signal` > 0 changes; cleanup cancels the frame. So: signal 0 → nothing; 1 → one focus on the next frame;
//   a re-render with the same signal → nothing more; 2 → a second focus; unmount before the frame → nothing.
// rAF = the manual queue of test-utils/webGlobals (`dom: true`).
import { renderHook } from '@testing-library/react-native';
import type { RefObject } from 'react';
import { installWebGlobals, type WebGlobals } from '../test-utils/webGlobals';
/* eslint-disable @typescript-eslint/no-require-imports -- the .web file is loaded by explicit path (jest resolves native) */

declare const __dirname: string;
const { existsSync } = jest.requireActual<{ existsSync: (p: string) => boolean }>('fs');
const requireResolve = (require as unknown as { resolve: (id: string) => string }).resolve;

type Hook = (ref: RefObject<{ focus(): void } | null>, signal: number) => void;
const loadWeb = (): Hook => (require('./useWebRefocus.web') as { useWebRefocus: Hook }).useWebRefocus;
const loadNative = (): Hook => (require('./useWebRefocus') as { useWebRefocus: Hook }).useWebRefocus;

let web: WebGlobals;
beforeEach(() => {
  jest.clearAllMocks();
  web = installWebGlobals({ dom: true });
});
afterEach(() => {
  web.restore();
});

const target = () => {
  const focus = jest.fn();
  const ref: RefObject<{ focus(): void } | null> = { current: { focus } };
  return { focus, ref };
};
const flush = () => {
  while (web.dom!.pendingFrames() > 0) web.dom!.flushFrames();
};

describe('14 S9 useWebRefocus — native (R9: empty, native output unchanged)', () => {
  it("'./useWebRefocus' resolves to the native .ts file under jest", () => {
    expect(requireResolve('./useWebRefocus').split(/[\\/]/).pop()).toBe('useWebRefocus.ts');
    expect(existsSync(`${__dirname}/useWebRefocus.web.ts`)).toBe(true);
  });

  it('never focuses and queues no frame, for any signal', async () => {
    const useWebRefocus = loadNative();
    const { focus, ref } = target();
    const view = await renderHook((p: { s: number }) => useWebRefocus(ref, p.s), { initialProps: { s: 1 } });
    await view.rerender({ s: 2 });
    expect(web.dom!.pendingFrames()).toBe(0);
    flush();
    expect(focus).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('14 S9 useWebRefocus — web (R9, spec §3.11)', () => {
  it('signal 0 → no focus', async () => {
    const useWebRefocus = loadWeb();
    const { focus, ref } = target();
    const view = await renderHook((p: { s: number }) => useWebRefocus(ref, p.s), { initialProps: { s: 0 } });
    flush();
    expect(focus).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('signal 1 → focus once, on the next frame (not during the render)', async () => {
    const useWebRefocus = loadWeb();
    const { focus, ref } = target();
    const view = await renderHook((p: { s: number }) => useWebRefocus(ref, p.s), { initialProps: { s: 0 } });
    await view.rerender({ s: 1 });
    expect(focus).not.toHaveBeenCalled();
    expect(web.dom!.pendingFrames()).toBeGreaterThan(0);
    flush();
    expect(focus).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('a re-render with the same signal → no second focus; signal 2 → a second focus', async () => {
    const useWebRefocus = loadWeb();
    const { focus, ref } = target();
    const view = await renderHook((p: { s: number; other: number }) => useWebRefocus(ref, p.s), { initialProps: { s: 1, other: 0 } });
    flush();
    expect(focus).toHaveBeenCalledTimes(1);
    await view.rerender({ s: 1, other: 1 });
    flush();
    expect(focus).toHaveBeenCalledTimes(1);
    await view.rerender({ s: 2, other: 1 });
    flush();
    expect(focus).toHaveBeenCalledTimes(2);
    await view.unmount();
  });

  it('unmount before the frame → no focus', async () => {
    const useWebRefocus = loadWeb();
    const { focus, ref } = target();
    const view = await renderHook((p: { s: number }) => useWebRefocus(ref, p.s), { initialProps: { s: 0 } });
    await view.rerender({ s: 1 });
    await view.unmount();
    flush();
    expect(focus).not.toHaveBeenCalled();
  });

  it('a null ref.current at frame time → no throw', async () => {
    const useWebRefocus = loadWeb();
    const ref: RefObject<{ focus(): void } | null> = { current: null };
    const view = await renderHook((p: { s: number }) => useWebRefocus(ref, p.s), { initialProps: { s: 1 } });
    expect(() => flush()).not.toThrow();
    await view.unmount();
  });
});

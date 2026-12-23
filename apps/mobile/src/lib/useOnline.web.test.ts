// 14 S6 (batch W-SHIM; spec §3.4, T6, ruling R3; AC-8): `useOnline.web.ts` is the browser online state:
// `navigator.onLine` plus window `online`/`offline` events, with no NetInfo and no reachability probe (P10: NetInfo's
// web probe fetches `/`, which the CSP's `connect-src` blocks, A1 run 51276935746).
// Contract: same export as native `useOnline.ts` (`useOnline(): boolean`); initial value = `navigator.onLine`;
// `offline` → false, `online` → true; listeners removed on unmount; never calls `fetch`; never imports NetInfo.
// jest-expo resolves native files, so the `.web` file is loaded by its explicit path.
import { act, renderHook } from '@testing-library/react-native';
import * as React from 'react';
import { installWebGlobals, type WebGlobals } from '../test-utils/webGlobals';

jest.mock('@react-native-community/netinfo', () => {
  throw new Error('NetInfo must not be imported on web (spec §3.4, ruling R3)');
});

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...p: string[]) => string }>('path');
/* eslint-disable @typescript-eslint/no-require-imports -- jest.isolateModules needs require() to load a fresh module */

type Hook = () => boolean;
// A fresh copy of the module per test (isolateModules), but bound to the same React as the renderer: inside the
// isolated registry `react` is mapped to this file's React instance, so the hook and RNTL share one React (a hook
// loaded alone in isolation gets a second React copy → "Invalid hook call"). Everything else the module imports is
// loaded fresh, as before.
const sharedReact = React;
function loadWeb(): Hook {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    jest.doMock('react', () => sharedReact);
    mod = require('./useOnline.web');
  });
  return mod.useOnline as Hook;
}

let web: WebGlobals;
let fetchSpy: jest.Mock;
let savedFetch: unknown;

beforeEach(() => {
  jest.clearAllMocks();
  savedFetch = (globalThis as Record<string, unknown>).fetch;
  fetchSpy = jest.fn(async () => {
    throw new Error('no network in this test');
  });
  (globalThis as Record<string, unknown>).fetch = fetchSpy;
});
afterEach(() => {
  web?.restore();
  (globalThis as Record<string, unknown>).fetch = savedFetch;
});

describe('14 S6 useOnline.web (spec §3.4)', () => {
  it('exports useOnline as a function (same export as native)', () => {
    web = installWebGlobals({ online: true });
    expect(typeof loadWeb()).toBe('function');
  });

  it('starts from navigator.onLine = true', async () => {
    web = installWebGlobals({ online: true });
    const useOnline = loadWeb();
    const { result, unmount } = await renderHook(() => useOnline());
    expect(result.current).toBe(true);
    await unmount();
  });

  it('starts from navigator.onLine = false', async () => {
    web = installWebGlobals({ online: false });
    const useOnline = loadWeb();
    const { result, unmount } = await renderHook(() => useOnline());
    expect(result.current).toBe(false);
    await unmount();
  });

  it('flips on window offline / online events', async () => {
    web = installWebGlobals({ online: true });
    const useOnline = loadWeb();
    const { result, unmount } = await renderHook(() => useOnline());
    expect(result.current).toBe(true);
    await act(async () => {
      web.setOnline(false);
      web.windowEvents.dispatch('offline');
    });
    expect(result.current).toBe(false);
    await act(async () => {
      web.setOnline(true);
      web.windowEvents.dispatch('online');
    });
    expect(result.current).toBe(true);
    await act(async () => {
      web.setOnline(false);
      web.windowEvents.dispatch('offline');
    });
    expect(result.current).toBe(false);
    await unmount();
  });

  it('listens on window online/offline while mounted and removes both listeners on unmount', async () => {
    web = installWebGlobals({ online: true });
    const useOnline = loadWeb();
    const { unmount } = await renderHook(() => useOnline());
    expect(web.windowEvents.count('online')).toBe(1);
    expect(web.windowEvents.count('offline')).toBe(1);
    await unmount();
    expect(web.windowEvents.count('online')).toBe(0);
    expect(web.windowEvents.count('offline')).toBe(0);
  });

  it('never probes the network (no fetch on mount, over time or on events)', async () => {
    jest.useFakeTimers();
    try {
      web = installWebGlobals({ online: true });
      const useOnline = loadWeb();
      const { unmount } = await renderHook(() => useOnline());
      await act(async () => {
        jest.advanceTimersByTime(60_000);
        web.setOnline(false);
        web.windowEvents.dispatch('offline');
        web.setOnline(true);
        web.windowEvents.dispatch('online');
        jest.advanceTimersByTime(60_000);
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      await unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it('source imports no NetInfo and calls no fetch (ruling R3: no connect-src violation)', () => {
    const src = readFileSync(join(__dirname, 'useOnline.web.ts'), 'utf8');
    expect(src).not.toMatch(/@react-native-community\/netinfo/);
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).toMatch(/navigator\.onLine/);
  });
});

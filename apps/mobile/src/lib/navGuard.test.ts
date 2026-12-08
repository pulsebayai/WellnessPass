// 04 B10b — one navigation guard (B11 reviewer I-2 double tap, M-2 double auto-open; plan B10b, P-10).
// Contract (plan B10b, I-2 + M-2): `lib/navGuard.ts` (no JSX; imports `router` from expo-router):
//   - `type NavGuard = { push(href): boolean; release(): void }`;
//   - `createNavGuard()`: `push` calls `router.push(href)` and returns true when no guarded push is pending, else does
//     nothing and returns false; `release()` clears the pending flag (nothing else does, no timer);
//   - `NavGuardContext` (React context, default null); `useNavGuard()` = the context value when provided, else one
//     guard per component instance (kept across re-renders), so components rendered alone keep one push per press.
jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return { useRouter: jest.fn(() => nav), useLocalSearchParams: jest.fn(() => ({})), router: nav };
});

import { renderHook } from '@testing-library/react-native';
import { router } from 'expo-router';
import { createElement, type ReactNode } from 'react';
import { createNavGuard, NavGuardContext, useNavGuard } from './navGuard';

const nav = router as unknown as { push: jest.Mock; replace: jest.Mock; navigate: jest.Mock };
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TO_VISIT = { pathname: '/visit', params: { centerId: CENTER_A } } as const;

beforeEach(() => jest.clearAllMocks());

describe('navGuard (B10b, I-2/M-2)', () => {
  it('push → one router.push, true; a second push before release → false, no call; after release → pushes again', () => {
    const guard = createNavGuard();
    expect(guard.push('/scan')).toBe(true);
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenLastCalledWith('/scan');

    // Pending: any further push (same or other target) is swallowed.
    expect(guard.push(TO_VISIT)).toBe(false);
    expect(guard.push('/scan')).toBe(false);
    expect(nav.push).toHaveBeenCalledTimes(1);

    // Released (the wallet regained focus): the next push goes through, once.
    guard.release();
    expect(guard.push(TO_VISIT)).toBe(true);
    expect(nav.push).toHaveBeenCalledTimes(2);
    expect(nav.push).toHaveBeenLastCalledWith(TO_VISIT);
    expect(guard.push(TO_VISIT)).toBe(false);
    expect(nav.push).toHaveBeenCalledTimes(2);

    // release() with nothing pending is harmless; guards are independent of each other.
    guard.release();
    guard.release();
    const other = createNavGuard();
    expect(other.push('/scan')).toBe(true);
    expect(guard.push('/scan')).toBe(true);
    expect(nav.push).toHaveBeenCalledTimes(4);
    // Never another navigation kind.
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('useNavGuard outside a provider → one guard per component instance; inside NavGuardContext → the provided guard', async () => {
    // Outside a provider: each instance owns one guard, kept across re-renders.
    const a = await renderHook(() => useNavGuard());
    const b = await renderHook(() => useNavGuard());
    const guardA = a.result.current;
    expect(guardA).not.toBe(b.result.current);
    await a.rerender(undefined);
    expect(a.result.current).toBe(guardA);
    // A pending push in one instance does not block another instance.
    expect(guardA.push('/scan')).toBe(true);
    expect(b.result.current.push('/scan')).toBe(true);
    expect(guardA.push('/scan')).toBe(false);
    expect(nav.push).toHaveBeenCalledTimes(2);
    await a.rerender(undefined);
    // Still the same (still pending) guard after a re-render.
    expect(a.result.current.push('/scan')).toBe(false);
    expect(nav.push).toHaveBeenCalledTimes(2);

    // Inside NavGuardContext: every instance gets the provided guard, so one pending push blocks them all.
    jest.clearAllMocks();
    const provided = createNavGuard();
    const wrapper = ({ children }: { children: ReactNode }) => createElement(NavGuardContext.Provider, { value: provided }, children);
    const c = await renderHook(() => useNavGuard(), { wrapper });
    const d = await renderHook(() => useNavGuard(), { wrapper });
    expect(c.result.current).toBe(provided);
    expect(d.result.current).toBe(provided);
    expect(c.result.current.push('/scan')).toBe(true);
    expect(d.result.current.push(TO_VISIT)).toBe(false);
    expect(nav.push).toHaveBeenCalledTimes(1);
    provided.release();
    expect(d.result.current.push(TO_VISIT)).toBe(true);
    expect(nav.push).toHaveBeenCalledTimes(2);
  });
});

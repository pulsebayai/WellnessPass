// 05 B5 — `/queue` guard route (UX-AC-27; D-51; architect ruling F2 (a), plan Deviation D-8; spec API "Mobile routes").
// Lives outside src/app because Expo Router treats every file under app/ as a route. Cases here import modules that
// are new in 05-B (tester A-9): a top-level import of a missing module in routing.test.tsx would fail every 01–04 case.
// Contract (plan B5): `src/app/queue/index.tsx` (default export) is a guard route ONLY:
//   - it reads no params (neither `useLocalSearchParams` nor `useGlobalSearchParams` is called) and renders nothing
//     (`null`), so no param text can reach the screen;
//   - on mount it calls `router.back()` when `router.canGoBack()`, else `router.replace('/')`, exactly once; it never
//     pushes/navigates and never `<Redirect>`s (two Index instances would both poll);
//   - it never renders the Queue, reads nothing (no `from`, no `rpc`), invokes no function and writes nothing to the
//     device (D-51: no write because of a link).
// The Queue itself renders in place in the home route (`routing.test.tsx`, B5 in-place block).
const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => {
  const nav = {
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
    back: jest.fn(),
    dismiss: jest.fn(),
    dismissAll: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  return {
    useLocalSearchParams: jest.fn(() => mockParams.current),
    useGlobalSearchParams: jest.fn(() => mockParams.current),
    useRouter: jest.fn(() => nav),
    useIsFocused: jest.fn(() => true),
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), setOptions: jest.fn() })),
    Redirect: jest.fn(() => null),
    router: nav,
  };
});

const mockFrom = jest.fn();
const mockRpc = jest.fn();
const mockInvoke = jest.fn();
jest.mock('./lib/supabase', () => ({
  supabase: {
    from: (...a: unknown[]) => mockFrom(...a),
    rpc: (...a: unknown[]) => mockRpc(...a),
    functions: { invoke: (...a: unknown[]) => mockInvoke(...a) },
    auth: { getSession: jest.fn(async () => ({ data: { session: null }, error: null })), signOut: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));
jest.mock('./lib/sentry', () => ({ Sentry: { captureException: jest.fn() } }));

import { act, render, screen } from '@testing-library/react-native';
import * as ExpoRouter from 'expo-router';
import { secureStorage } from './lib/secureStorage';
import QueueGuard from './app/queue/index';

const nav = ExpoRouter.router as unknown as Record<'push' | 'replace' | 'navigate' | 'back' | 'canGoBack', jest.Mock>;
const OTHER_CENTER = 'bbbbbbbb-0000-4000-8000-00000000000b';

const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  nav.canGoBack.mockImplementation(() => true);
  mockParams.current = { centerId: OTHER_CENTER, token: '012' };
  jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
  jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('05 B5 — /queue guard route (UX-AC-27)', () => {
  it('UX-AC-27: `/queue?centerId=<other>&token=012` → the guard route renders nothing from params and calls `back()`/`replace("/")` once; 0 invokes', async () => {
    // With history: back() once, nothing else.
    const view = await render(<QueueGuard />);
    await settle();
    expect(screen.toJSON()).toBeNull();
    expect(screen.queryByText(/012/)).toBeNull();
    expect(screen.queryByText(new RegExp(OTHER_CENTER))).toBeNull();
    expect(nav.back).toHaveBeenCalledTimes(1);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
    // A re-render does not leave twice.
    await view.rerender(<QueueGuard />);
    await settle();
    expect(nav.back).toHaveBeenCalledTimes(1);
    await view.unmount();

    // Opened cold (no history): replace('/') once, never back().
    for (const fn of [nav.push, nav.replace, nav.navigate, nav.back]) fn.mockClear();
    nav.canGoBack.mockImplementation(() => false);
    await render(<QueueGuard />);
    await settle();
    expect(screen.toJSON()).toBeNull();
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith('/');
    expect(nav.back).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();

    // Across both mounts: reads no params, renders no Redirect, reads/invokes/writes nothing.
    expect(ExpoRouter.useLocalSearchParams).not.toHaveBeenCalled();
    expect(ExpoRouter.useGlobalSearchParams).not.toHaveBeenCalled();
    expect(ExpoRouter.Redirect).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(secureStorage.setItem).not.toHaveBeenCalled();
  });
});

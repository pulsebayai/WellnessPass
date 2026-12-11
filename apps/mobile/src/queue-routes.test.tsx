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
// Harness double (B7): the not-served route reads `useOnline()`; the real NetInfo has no native module in jest.
jest.mock('./lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));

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

// 05 B7 append — `/queue/not-served` (plan B7; spec API "Mobile routes", UX §0 10, §5 Entry; D-51; tester A-9).
// Contract: `src/app/queue/not-served.tsx` (default export) takes NO params: it calls neither
// `useLocalSearchParams` nor `useGlobalSearchParams`, renders no param text, picks its center from its own reads
// (session + `my_role_assignments` + the `wp_staff_center:<userId>` preference, as the staff home), invokes no function
// and writes nothing to the device because of a link. The module is loaded inside the case (`jest.requireActual`), so a
// missing module fails only this case, never the B5 guard case above.
import type { ComponentType } from 'react';
import { supabase } from './lib/supabase';
describe('05 B7 — /queue/not-served takes no params (D-51)', () => {
  it('`/queue/not-served?anything` → no param rendered, 0 invokes', async () => {
    const USER = 'aaaaaaaa-0000-4000-8000-000000000001';
    const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
    const eqCalls: unknown[][] = [];
    const builder = (table: string) => {
      const run = async () => {
        if (table === 'my_role_assignments') {
          return {
            data: [
              {
                id: 'aaaaaaaa-0000-4000-8000-000000000011',
                role: 'staff',
                center_id: CENTER_A,
                center_name: 'E2E Center',
                center_slug: 'e2e-center',
                center_location: null,
                center_timezone: 'Asia/Kolkata',
              },
            ],
            error: null,
          };
        }
        if (table === 'profiles') return { data: { display_name: 'E2E Staff' }, error: null };
        if (table === 'platform_settings') return { data: { staff_poll_interval_ms: 2000 }, error: null };
        return { data: [], error: null };
      };
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte', 'gt', 'lt']) {
        b[m] = () => b;
      }
      b.eq = (...a: unknown[]) => {
        eqCalls.push([table, ...a]);
        return b;
      };
      b.maybeSingle = () => run();
      b.single = () => run();
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
      return b;
    };
    mockFrom.mockImplementation((table: string) => builder(table));
    mockParams.current = {
      centerId: OTHER_CENTER,
      token: '012',
      notice: 'Refund done for E2E Hacker',
      name: 'E2E Hacker',
      visitId: 'cccccccc-0000-4000-8000-00000000000c',
    };
    const auth = supabase.auth as unknown as Record<string, unknown>;
    const saved = { ...auth };
    const session = { access_token: 'a.b.c', user: { id: USER } };
    auth.getSession = jest.fn(async () => ({ data: { session }, error: null }));
    auth.getUser = jest.fn(async () => ({ data: { user: session.user }, error: null }));
    auth.onAuthStateChange = jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } }));
    try {
      // Loaded here, not at the top: a missing module fails only this case (never the B5 guard case above).
      const NotServedRoute = jest.requireActual<{ default: ComponentType }>('./app/queue/not-served').default;
      const view = await render(<NotServedRoute />);
      await settle();
      await settle();
      expect(screen.queryByText(/012/)).toBeNull();
      expect(screen.queryByText(/E2E Hacker/)).toBeNull();
      expect(screen.queryByText(/Refund done/)).toBeNull();
      expect(screen.queryByText(new RegExp(OTHER_CENTER))).toBeNull();
      expect(ExpoRouter.useLocalSearchParams).not.toHaveBeenCalled();
      expect(ExpoRouter.useGlobalSearchParams).not.toHaveBeenCalled();
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(mockRpc).not.toHaveBeenCalled();
      expect(secureStorage.setItem).not.toHaveBeenCalled();
      // No read is scoped by a param: nothing filters on the linked center or visit.
      expect(eqCalls.filter((c) => c.includes(OTHER_CENTER) || c.includes('cccccccc-0000-4000-8000-00000000000c'))).toEqual([]);
      expect(nav.push).not.toHaveBeenCalled();
      await view.unmount();
    } finally {
      for (const k of Object.keys(auth)) delete auth[k];
      Object.assign(auth, saved);
      mockFrom.mockReset();
    }
  });
});

// 14 S6 (batch W-SHIM; spec §3.6, AC-11, C-1, T6; ux §3 "/scan on web", UX-AC-W13; ruling R2): `app/scan.web.tsx`
// is the static "no camera in the browser" screen. Lives outside src/app (Expo Router treats every file there as a
// route; eas-scan-hook check 3). The route file is loaded by its explicit `.web` path (jest-expo resolves native).
// Contract:
//   - copy exactly ux §3: title "No camera in the browser", body "Scan the QR code at your center's counter with your
//     phone's camera app.", one primary "Back to home" (≥ 48 dp) that calls router.replace('/') once;
//   - testID `scan-web` on the screen root (ux §7, tester list S6);
//   - it imports nothing from `expo-camera`, `CameraPermissionScreen` or `ScannerScreen` (the mocks below throw on
//     import), reads no param, path, segment or Linking URL, calls no Supabase, writes no storage, never vibrates,
//     and renders no link text (D-51);
//   - not NotFoundScreen (C-1): no not-found testIDs or copy;
//   - native `app/scan.tsx` is unchanged (R2: the `.web` sibling replaces it at run time).
const EVIL = 'EVIL-LINK-TEXT';
jest.mock('expo-camera', () => {
  throw new Error('camera on web');
});
jest.mock('./components/checkin/CameraPermissionScreen', () => {
  throw new Error('CameraPermissionScreen on web');
});
jest.mock('./components/checkin/ScannerScreen', () => {
  throw new Error('ScannerScreen on web');
});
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
    useLocalSearchParams: jest.fn(() => ({ url: 'EVIL-LINK-TEXT', slug: 'EVIL-LINK-TEXT' })),
    useGlobalSearchParams: jest.fn(() => ({ url: 'EVIL-LINK-TEXT', slug: 'EVIL-LINK-TEXT' })),
    usePathname: jest.fn(() => '/EVIL-LINK-TEXT'),
    useSegments: jest.fn(() => ['EVIL-LINK-TEXT']),
    useRouter: jest.fn(() => nav),
    useIsFocused: jest.fn(() => true),
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), setOptions: jest.fn() })),
    Redirect: jest.fn(() => null),
    Link: jest.fn(() => null),
    Stack: Object.assign(jest.fn(() => null), { Screen: jest.fn(() => null) }),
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
jest.mock('./lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
  fetch: jest.fn(async () => ({ isConnected: true })),
}));

import type { ComponentType } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Linking, StyleSheet, Vibration } from 'react-native';
import * as ExpoRouter from 'expo-router';
import { secureStorage } from './lib/secureStorage';

declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: { (path: string, encoding: 'utf8'): string; (path: string): Uint8Array } }>('fs');
const { join } = jest.requireActual<{ join: (...p: string[]) => string }>('path');
const { createHash } = jest.requireActual<{
  createHash: (alg: string) => { update(b: Uint8Array): { digest(enc: 'hex'): string } };
}>('crypto');
/* eslint-disable @typescript-eslint/no-require-imports -- loads the `.web` route by explicit path */

const TITLE = 'No camera in the browser';
const BODY = "Scan the QR code at your center's counter with your phone's camera app.";
// Pinned from main ea18c9f (ruling R2: scan.tsx unchanged).
const SCAN_TSX_SHA256 = '1cc89b6299e58a91089927b7d5e1182f424d0299e79993a35dcb937a452afa45';

const nav = ExpoRouter.router as unknown as Record<'push' | 'replace' | 'navigate' | 'back' | 'dismiss' | 'dismissAll', jest.Mock>;
const hooks = ExpoRouter as unknown as Record<'useLocalSearchParams' | 'useGlobalSearchParams' | 'usePathname' | 'useSegments', jest.Mock>;

function loadRoute(): ComponentType {
  let mod: Record<string, unknown> = {};
  jest.isolateModules(() => {
    mod = require('./app/scan.web');
  });
  return mod.default as ComponentType;
}

let setItem: jest.SpyInstance;
let vibrate: jest.SpyInstance;
let getInitialURL: jest.SpyInstance;
let addLinkListener: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  setItem = jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  getInitialURL = jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(`wellnesspass://scan?u=${EVIL}`);
  addLinkListener = jest.spyOn(Linking, 'addEventListener');
});
afterEach(() => {
  jest.restoreAllMocks();
});

/**
 * The nearest ancestor (or self) of `node` that receives the press. RNTL 14 walks the host tree only: a
 * `Pressable`/`TouchableOpacity` renders a host `View` carrying `onClick` and the `onResponder*` handlers (the props
 * `fireEvent.press` drives), not `onPress`; a host with `onPress` (e.g. `<Text onPress>`) still counts.
 */
type HostNode = { props: Record<string, unknown>; parent: unknown };
function pressable(node: HostNode): HostNode {
  const handles = (p: Record<string, unknown>) =>
    typeof p.onPress === 'function' || typeof p.onClick === 'function' || typeof p.onResponderRelease === 'function';
  let n: HostNode | null = node;
  while (n && !handles(n.props)) n = n.parent as HostNode | null;
  if (!n) throw new Error('"Back to home" has no pressable ancestor');
  return n;
}

describe('14 S6 /scan on web (scan.web.tsx; AC-11, C-1)', () => {
  it('default-exports a screen with testID scan-web, the exact ux title and body, and one "Back to home"', async () => {
    const Scan = loadRoute();
    const view = await render(<Scan />);
    const root = screen.getByTestId('scan-web');
    expect(within(root).getByText(TITLE)).toBeTruthy();
    expect(within(root).getByText(BODY)).toBeTruthy();
    expect(within(root).getAllByText('Back to home')).toHaveLength(1);
    expect(screen.getAllByText('Back to home')).toHaveLength(1);
    await view.unmount();
  });

  it('"Back to home" is a ≥ 48 dp target and calls router.replace("/") exactly once; never push, navigate or back', async () => {
    const Scan = loadRoute();
    const view = await render(<Scan />);
    const button = pressable(screen.getByText('Back to home') as never);
    const style = StyleSheet.flatten(button.props.style as never) ?? {};
    const st = style as Record<string, unknown>;
    const size = Math.max(Number(st.minHeight ?? 0), Number(st.height ?? 0));
    expect(size).toBeGreaterThanOrEqual(48);
    const width = Math.max(Number(st.minWidth ?? 0), Number(st.width ?? 0));
    expect(width).toBeGreaterThanOrEqual(48);
    expect(nav.replace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Back to home'));
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith('/');
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.back).not.toHaveBeenCalled();
    expect(nav.dismiss).not.toHaveBeenCalled();
    expect(nav.dismissAll).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('reads no param, path, segment or Linking URL; no Supabase, storage write or vibration; renders no link text', async () => {
    const Scan = loadRoute();
    const view = await render(<Scan />);
    await fireEvent.press(screen.getByText('Back to home'));
    expect(hooks.useLocalSearchParams).not.toHaveBeenCalled();
    expect(hooks.useGlobalSearchParams).not.toHaveBeenCalled();
    expect(hooks.usePathname).not.toHaveBeenCalled();
    expect(hooks.useSegments).not.toHaveBeenCalled();
    expect(getInitialURL).not.toHaveBeenCalled();
    expect(addLinkListener).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    const opts = { includeHiddenElements: true } as const;
    expect(screen.queryAllByText(new RegExp(EVIL), opts)).toHaveLength(0);
    expect(screen.queryAllByText(/wellnesspass:\/\//i, opts)).toHaveLength(0);
    await view.unmount();
  });

  it('is not the not-found screen (C-1) and shows no scanner or camera permission UI', async () => {
    const Scan = loadRoute();
    const view = await render(<Scan />);
    const opts = { includeHiddenElements: true } as const;
    expect(screen.queryByTestId('not-found-screen', opts)).toBeNull();
    expect(screen.queryAllByText(/doesn't open anything/i, opts)).toHaveLength(0);
    expect(screen.queryAllByText(/allow camera|camera access|scan again/i, opts)).toHaveLength(0);
    await view.unmount();
  });

  it('source imports no camera, scanner or Supabase module (static)', () => {
    const src = readFileSync(join(__dirname, 'app', 'scan.web.tsx'), 'utf8');
    for (const banned of ['expo-camera', 'CameraPermissionScreen', 'ScannerScreen', 'lib/supabase', 'getUserMedia', 'useLocalSearchParams', 'useGlobalSearchParams']) {
      expect(src).not.toContain(banned);
    }
  });

  it('native app/scan.tsx is unchanged (ruling R2)', () => {
    const digest = createHash('sha256').update(readFileSync(join(__dirname, 'app', 'scan.tsx'))).digest('hex');
    expect(digest).toBe(SCAN_TSX_SHA256);
  });
});

// maint pre-staging S6a (#69; D-51): own not-found screen instead of Expo Router's default "Unmatched Route" screen,
// which echoes the opening link and offers a Sitemap of every route.
// Lives outside src/app because Expo Router treats every file under app/ as a route (eas-scan-hook check 3).
// Contract (plan §2.1):
//   - `components/NotFoundScreen.tsx` exports `NotFoundScreen`: fixed title "This link doesn't open anything in
//     Wellness Pass" and one button "Back to home"; testIDs `not-found-screen` (root view) and `not-found-home` (the
//     button); touch target ≥ 48 dp (minHeight or height in the button style).
//   - The button calls `router.replace('/')` once; never push, navigate or back.
//   - It reads no link: no `useLocalSearchParams`, `useGlobalSearchParams`, `usePathname`, `useSegments`, no
//     `Linking.*`; no Supabase read or function call, no SecureStore write, no vibration (D-51).
//   - `app/+not-found.tsx` and `app/_sitemap.tsx` default-export a component that renders that screen.
// Plan Risk R2 → fallback taken: `expo-router/testing-library` `renderRouter` cannot load under this jest config
// (`standard-navigation` ships ESM and is not in package.json `transformIgnorePatterns`; a stub breaks navigator
// integration), so case (e) is not written; cases (a)–(d) here plus the S8.5 manual check on the staging APK.
// Red at the test commit: `Cannot find module './components/NotFoundScreen'` (whole file).
const EVIL = 'EVIL-LINK-TEXT';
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
    useLocalSearchParams: jest.fn(() => ({ url: 'EVIL-LINK-TEXT', u: 'EVIL-LINK-TEXT' })),
    useGlobalSearchParams: jest.fn(() => ({ url: 'EVIL-LINK-TEXT', u: 'EVIL-LINK-TEXT' })),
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

import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Linking, StyleSheet, Vibration } from 'react-native';
import * as ExpoRouter from 'expo-router';
import { secureStorage } from './lib/secureStorage';
import { NotFoundScreen } from './components/NotFoundScreen';
import NotFoundRoute from './app/+not-found';
import SitemapRoute from './app/_sitemap';

const TITLE = "This link doesn't open anything in Wellness Pass";
const nav = ExpoRouter.router as unknown as Record<'push' | 'replace' | 'navigate' | 'back' | 'dismiss' | 'dismissAll', jest.Mock>;
const hooks = ExpoRouter as unknown as Record<'useLocalSearchParams' | 'useGlobalSearchParams' | 'usePathname' | 'useSegments', jest.Mock>;

let setItem: jest.SpyInstance;
let vibrate: jest.SpyInstance;
let getInitialURL: jest.SpyInstance;
let addLinkListener: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  setItem = jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  getInitialURL = jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(`wellnesspass://nope?u=${EVIL}`);
  addLinkListener = jest.spyOn(Linking, 'addEventListener');
});
afterEach(() => {
  jest.restoreAllMocks();
});

function expectFixedScreen() {
  expect(screen.getByTestId('not-found-screen')).toBeTruthy();
  expect(screen.getByText(TITLE)).toBeTruthy();
  const button = screen.getByTestId('not-found-home');
  expect(within(button).getByText('Back to home')).toBeTruthy();
  expect(screen.getAllByText('Back to home')).toHaveLength(1);
}

function expectNoLinkTextOrDevScreen() {
  const opts = { includeHiddenElements: true } as const;
  expect(screen.queryAllByText(new RegExp(EVIL), opts)).toHaveLength(0);
  expect(screen.queryAllByText(/sitemap/i, opts)).toHaveLength(0);
  expect(screen.queryAllByText(/unmatched/i, opts)).toHaveLength(0);
  expect(screen.queryAllByText(/wellnesspass:\/\//i, opts)).toHaveLength(0);
}

function expectNoReadsOrSideEffects() {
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
}

describe('pre-staging S6a — NotFoundScreen (#69, D-51)', () => {
  it('(a) renders the fixed title and one "Back to home" button, with testIDs not-found-screen and not-found-home', async () => {
    const view = await render(<NotFoundScreen />);
    expectFixedScreen();
    await view.unmount();
  });

  it('(a) the button is a ≥ 48 dp touch target (minHeight or height in its style)', async () => {
    const view = await render(<NotFoundScreen />);
    const style = StyleSheet.flatten(screen.getByTestId('not-found-home').props.style) ?? {};
    const size = Math.max(Number(style.minHeight ?? 0), Number(style.height ?? 0));
    expect(size).toBeGreaterThanOrEqual(48);
    await view.unmount();
  });

  it('(b) pressing "Back to home" calls router.replace("/") exactly once; never push, navigate or back', async () => {
    const view = await render(<NotFoundScreen />);
    expect(nav.replace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('not-found-home'));
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith('/');
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.back).not.toHaveBeenCalled();
    expect(nav.dismiss).not.toHaveBeenCalled();
    expect(nav.dismissAll).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('(c) reads no param, pathname, segment or Linking URL, even when they hold link text; no Supabase, SecureStore or vibration', async () => {
    const view = await render(<NotFoundScreen />);
    expectNoReadsOrSideEffects();
    expectNoLinkTextOrDevScreen();
    await fireEvent.press(screen.getByTestId('not-found-home'));
    expectNoReadsOrSideEffects();
    await view.unmount();
  });
});

describe('pre-staging S6a — routes +not-found and _sitemap render the same screen (#69, plan P-5)', () => {
  it('(d) app/+not-found default export renders the fixed screen and reads no link', async () => {
    const view = await render(<NotFoundRoute />);
    expectFixedScreen();
    expectNoLinkTextOrDevScreen();
    expectNoReadsOrSideEffects();
    await fireEvent.press(screen.getByTestId('not-found-home'));
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith('/');
    await view.unmount();
  });

  it('(d) app/_sitemap default export renders the fixed screen (no route list) and reads no link', async () => {
    const view = await render(<SitemapRoute />);
    expectFixedScreen();
    expectNoLinkTextOrDevScreen();
    expectNoReadsOrSideEffects();
    await fireEvent.press(screen.getByTestId('not-found-home'));
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith('/');
    await view.unmount();
  });
});

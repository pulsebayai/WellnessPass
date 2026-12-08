// 04 B4 — Android camera permission (UX §2; AC-27, UX-AC-2, UX-AC-3; O-7: no center picker fallback).
// Contract (tester, B4):
//   - `CameraPermissionScreen({ onGranted, onClose })` reads the permission itself with expo-camera
//     `useCameraPermissions()` (get only: the system dialog is opened only by "Allow camera", never on mount).
//     2a `undetermined` · 2b `denied` + `canAskAgain` · 2c `canAskAgain: false` (exact UX §12 copy); permission still
//     being read → spinner labelled "Checking camera access". A request that comes back granted → `onGranted()`.
//     "Not now" / "Back to home" → `onClose()` (back to the wallet). "Open Settings" → `Linking.openSettings()`.
//   - `app/scan.tsx` (default export) is the flow route: granted → the scanner (§3) at once, no permission screen;
//     otherwise the permission screen. On return to the foreground (AppState `active`) the permission is re-checked:
//     granted → the scanner opens without another tap and "Camera is on." is announced politely (UX-AC-3).
// expo-camera is mocked: `useCameraPermissions` is expo's own `createPermissionHook` over test doubles (get on mount,
// request on demand, as on the device); `CameraView` is a plain View. expo-router is mocked as in e2e-scan.test.tsx.
const mockCamera: {
  perm: PermissionResponse;
  afterRequest: PermissionResponse;
  hold: boolean;
  get: jest.Mock;
  request: jest.Mock;
} = {} as never;

type PermissionResponse = {
  status: 'granted' | 'denied' | 'undetermined';
  granted: boolean;
  canAskAgain: boolean;
  expires: 'never';
};

jest.mock('expo-camera', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const { createPermissionHook } = jest.requireActual('expo');
  function CameraView(props: Record<string, unknown>) {
    React.useEffect(() => {
      (props.onCameraReady as (() => void) | undefined)?.();
    }, []);
    const { children, onBarcodeScanned, barcodeScannerSettings, onCameraReady, onMountError, ...rest } = props;
    void onBarcodeScanned;
    void barcodeScannerSettings;
    void onCameraReady;
    void onMountError;
    return React.createElement(View, { ...rest, testID: 'mock-camera-view' }, children);
  }
  return {
    CameraView,
    useCameraPermissions: createPermissionHook({
      getMethod: () => mockCamera.get(),
      requestMethod: () => mockCamera.request(),
    }),
  };
});

jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn(), dismissAll: jest.fn(), canGoBack: jest.fn(() => true) };
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    useLocalSearchParams: jest.fn(() => ({})),
    useGlobalSearchParams: jest.fn(() => ({})),
    useRouter: jest.fn(() => nav),
    useFocusEffect: jest.fn(),
    router: nav,
    Redirect: () => null,
    Stack,
  };
});

// Nothing here may reach the server (the permission flow needs no network).
jest.mock('../../lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('camera permission must not read tables');
    }),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));
// Setup only (B4b): NetInfo has no native module under jest-expo; the scanner reads connectivity via useOnline.
jest.mock('../../lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Linking, type AppStateStatus } from 'react-native';
import Scan from '../../app/scan';
import { CameraPermissionScreen } from './CameraPermissionScreen';

const FIRST_H1 = 'Scan to check in';
const FIRST_BODY =
  "Wellness Pass uses your camera only to read the QR code at your center's counter. It doesn't take or save photos.";
const DENIED_H1 = 'Camera access is off';
const DENIED_BODY = 'To check in, Wellness Pass needs your camera to scan the QR code at the counter.';
const BLOCKED_H1 = 'Turn on camera access in Settings';
const BLOCKED_BODY =
  'Camera access is turned off for Wellness Pass. Open Settings, tap Permissions, then Camera, and choose Allow only while using the app.';
const ALLOW = 'Allow camera';
const NOT_NOW = 'Not now';
const OPEN_SETTINGS = 'Open Settings';
const BACK_HOME = 'Back to home';
const CHECKING = 'Checking camera access';
const CAMERA_ON = 'Camera is on.';
const SCANNER_TITLE = 'Scan the center QR';

const UNDETERMINED: PermissionResponse = { status: 'undetermined', granted: false, canAskAgain: true, expires: 'never' };
const DENIED: PermissionResponse = { status: 'denied', granted: false, canAskAgain: true, expires: 'never' };
const BLOCKED: PermissionResponse = { status: 'denied', granted: false, canAskAgain: false, expires: 'never' };
const GRANTED: PermissionResponse = { status: 'granted', granted: true, canAskAgain: true, expires: 'never' };

let appStateHandlers: Array<(s: AppStateStatus) => void> = [];

beforeEach(() => {
  jest.clearAllMocks();
  appStateHandlers = [];
  mockCamera.perm = UNDETERMINED;
  mockCamera.afterRequest = UNDETERMINED;
  mockCamera.hold = false;
  mockCamera.get = jest.fn(() =>
    mockCamera.hold ? new Promise<PermissionResponse>(() => {}) : Promise.resolve(mockCamera.perm),
  );
  mockCamera.request = jest.fn(async () => {
    mockCamera.perm = mockCamera.afterRequest;
    return mockCamera.perm;
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, handler: (s: AppStateStatus) => void) => {
    if (type === 'change') appStateHandlers.push(handler);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((h) => h !== handler);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

const renderScreen = async () => {
  const props = { onGranted: jest.fn(), onClose: jest.fn() };
  const view = await render(<CameraPermissionScreen {...props} />);
  return { props, view };
};

const press = async (name: string) => fireEvent.press(screen.getByRole('button', { name }));

const announcedSpies = () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const announceOpts = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation(() => undefined);
  return () => [...announce.mock.calls, ...announceOpts.mock.calls].map((c) => c[0]);
};

// Every button the screen offers must be one of these (O-7: nothing that picks or types a center).
const ALLOWED_BUTTONS = ['Back', ALLOW, NOT_NOW, OPEN_SETTINGS, BACK_HOME];

function expectOnlyAllowedButtons() {
  const buttons = screen.queryAllByRole('button');
  const named = ALLOWED_BUTTONS.filter((name) => screen.queryByRole('button', { name }) !== null);
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons.length).toBe(named.length);
}

describe('CameraPermissionScreen (UX §2)', () => {
  it('undetermined / denied / blocked copy', async () => {
    // Loading: permission still being read → spinner only.
    mockCamera.hold = true;
    let r = await renderScreen();
    expect(screen.getByLabelText(CHECKING)).toBeOnTheScreen();
    for (const h1 of [FIRST_H1, DENIED_H1, BLOCKED_H1]) expect(screen.queryByText(h1)).toBeNull();
    await r.view.unmount();
    mockCamera.hold = false;

    // 2a First ask: shown before any system dialog.
    mockCamera.perm = UNDETERMINED;
    mockCamera.afterRequest = DENIED;
    r = await renderScreen();
    expect(await screen.findByText(FIRST_H1)).toBeOnTheScreen();
    expect(screen.getByText(FIRST_BODY)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: ALLOW })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: NOT_NOW })).toBeOnTheScreen();
    expect(mockCamera.request).not.toHaveBeenCalled();
    await press(NOT_NOW);
    expect(r.props.onClose).toHaveBeenCalledTimes(1);

    // Allow camera → system dialog → denied once → 2b.
    await press(ALLOW);
    expect(mockCamera.request).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(DENIED_H1)).toBeOnTheScreen();
    expect(screen.getByText(DENIED_BODY)).toBeOnTheScreen();
    expect(screen.queryByText(FIRST_H1)).toBeNull();
    expect(screen.getByRole('button', { name: ALLOW })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: NOT_NOW })).toBeOnTheScreen();
    expect(screen.queryByText('!')).toBeNull(); // info state, no error icon
    expect(r.props.onGranted).not.toHaveBeenCalled();

    // Allow camera again → "Don't ask again" → 2c.
    mockCamera.afterRequest = BLOCKED;
    await press(ALLOW);
    expect(mockCamera.request).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(BLOCKED_H1)).toBeOnTheScreen();
    expect(screen.getByText(BLOCKED_BODY)).toBeOnTheScreen();
    expect(screen.queryByText(DENIED_H1)).toBeNull();
    expect(screen.queryByRole('button', { name: ALLOW })).toBeNull();
    expect(screen.queryByRole('button', { name: NOT_NOW })).toBeNull();
    expect(screen.queryByText('!')).toBeNull();
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await press(OPEN_SETTINGS);
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(mockCamera.request).toHaveBeenCalledTimes(2); // Open Settings never re-asks
    await press(BACK_HOME);
    expect(r.props.onClose).toHaveBeenCalledTimes(2);
    expect(r.props.onGranted).not.toHaveBeenCalled();
    await r.view.unmount();

    // 2c straight away (permission already permanently denied when Check in is tapped).
    mockCamera.perm = BLOCKED;
    r = await renderScreen();
    expect(await screen.findByText(BLOCKED_H1)).toBeOnTheScreen();
    expect(screen.getByText(BLOCKED_BODY)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: OPEN_SETTINGS })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: BACK_HOME })).toBeOnTheScreen();
    expect(mockCamera.request).toHaveBeenCalledTimes(2);
    await r.view.unmount();

    // 2a → Allow camera → granted → onGranted.
    mockCamera.perm = UNDETERMINED;
    mockCamera.afterRequest = GRANTED;
    r = await renderScreen();
    await screen.findByText(FIRST_H1);
    await press(ALLOW);
    await waitFor(() => expect(r.props.onGranted).toHaveBeenCalledTimes(1));
    expect(r.props.onClose).not.toHaveBeenCalled();
    await r.view.unmount();

    // Granted already → app/scan opens the scanner at once, no permission screen.
    mockCamera.perm = GRANTED;
    await render(<Scan />);
    expect(await screen.findByText(SCANNER_TITLE)).toBeOnTheScreen();
    for (const h1 of [FIRST_H1, DENIED_H1, BLOCKED_H1]) expect(screen.queryByText(h1)).toBeNull();
    expect(mockCamera.request).toHaveBeenCalledTimes(3);
  });

  it('foreground re-check → scanner + "Camera is on."', async () => {
    const announced = announcedSpies();
    mockCamera.perm = BLOCKED;
    await render(<Scan />);
    expect(await screen.findByText(BLOCKED_H1)).toBeOnTheScreen();
    expect(screen.queryByText(SCANNER_TITLE)).toBeNull();
    const getsBefore = mockCamera.get.mock.calls.length;

    // Back from Settings, still denied → stays on 2c, nothing announced.
    await act(async () => {
      for (const h of [...appStateHandlers]) h('active');
    });
    await waitFor(() => expect(mockCamera.get.mock.calls.length).toBeGreaterThan(getsBefore));
    expect(screen.getByText(BLOCKED_H1)).toBeOnTheScreen();
    expect(screen.queryByText(SCANNER_TITLE)).toBeNull();
    expect(announced()).not.toContain(CAMERA_ON);

    // Back from Settings with camera allowed → scanner without another tap, "Camera is on." announced.
    mockCamera.perm = GRANTED;
    await act(async () => {
      for (const h of [...appStateHandlers]) h('active');
    });
    expect(await screen.findByText(SCANNER_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(BLOCKED_H1)).toBeNull();
    await waitFor(() => expect(announced()).toContain(CAMERA_ON));
    expect(announced().filter((m) => m === CAMERA_ON)).toHaveLength(1);
    expect(mockCamera.request).not.toHaveBeenCalled();
  });

  it('no center picker', async () => {
    const CENTER_CHOICE = /\b(choose|pick|select|enter|type)\b[^.]*\bcenter\b/i;
    for (const [perm, h1] of [
      [UNDETERMINED, FIRST_H1],
      [DENIED, DENIED_H1],
      [BLOCKED, BLOCKED_H1],
    ] as const) {
      mockCamera.perm = perm;
      const r = await renderScreen();
      expect(await screen.findByText(h1)).toBeOnTheScreen();
      expectOnlyAllowedButtons();
      expect(screen.container.queryAll((n) => n.type === 'TextInput')).toHaveLength(0);
      expect(screen.queryAllByRole('radio')).toHaveLength(0);
      expect(screen.queryAllByRole('combobox')).toHaveLength(0);
      expect(screen.queryByText(CENTER_CHOICE)).toBeNull();
      expect(screen.queryByLabelText(CENTER_CHOICE)).toBeNull();
      expect(screen.queryByText(/E2E Center/)).toBeNull();
      await r.view.unmount();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8b — "Camera is on." only after Settings (spec UX rulings note item 7; §2c; UX-AC-3; P-8). Additions only: no
// case, helper or mock line above is changed.
// Contract (tester, B8b): `app/scan.tsx` announces "Camera is on." on AppState `active` only if the permission held
// WHEN THE EVENT ARRIVES was 2c (`!granted && canAskAgain === false`) and the re-check returns granted. After "Allow
// camera" in 2a/2b no announcement, even if the system dialog's return raises `active` (the scanner's title focus
// confirms it). The decision uses the permission at the `active` event, not a preceding `background` event.
// ---------------------------------------------------------------------------------------------
describe('Camera is on. only after Settings (B8b, item 7)', () => {
  /** "Allow camera" opens the system dialog; it stays open until `allow()` (the member taps Allow). */
  const dialog = () => {
    let answer: ((p: PermissionResponse) => void) | null = null;
    mockCamera.request = jest.fn(
      () =>
        new Promise<PermissionResponse>((res) => {
          answer = res;
        }),
    );
    return {
      allow: async () => {
        await act(async () => {
          mockCamera.perm = GRANTED;
          answer?.(GRANTED);
        });
      },
    };
  };
  const active = async () => {
    await act(async () => {
      for (const h of [...appStateHandlers]) h('active');
    });
  };

  for (const [name, perm, h1] of [
    ['2a "Allow camera" → granted, AppState active during the dialog → scanner, no "Camera is on."', UNDETERMINED, FIRST_H1],
    ['2b "Allow camera" → same', DENIED, DENIED_H1],
  ] as const) {
    it(name, async () => {
      const announced = announcedSpies();
      mockCamera.perm = perm;
      const d = dialog();
      await render(<Scan />);
      expect(await screen.findByText(h1)).toBeOnTheScreen();

      // The system dialog is open; the member taps Allow (the OS now reports granted) and the dialog's return raises
      // AppState `active` before the request promise settles.
      await press(ALLOW);
      expect(mockCamera.request).toHaveBeenCalledTimes(1);
      mockCamera.perm = GRANTED;
      await active();
      await d.allow();

      // The scanner opens without another tap; "Camera is on." is not announced.
      expect(await screen.findByText(SCANNER_TITLE)).toBeOnTheScreen();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      // A later foreground with the camera already allowed says nothing either.
      await active();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(screen.getByText(SCANNER_TITLE)).toBeOnTheScreen();
      expect(announced()).not.toContain(CAMERA_ON);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass (spec UX §0 "Accessibility mechanics for B9" items 1, 2, 3, 5; §2; UX-AC-22, 23, 24).
// Additions only: no case, helper or mock line above is changed.
// Contract (tester, B9):
//   - Targets: "Allow camera" / "Open Settings" minHeight 52; "Not now", "Back to home", "Back" ≥ 48.
//   - "Checking camera access" (permission being read): one accessible element labelled with the text, spinner
//     hidden (or grouped in it), so it is read once.
//   - Focus on each sub-state's h1, once per sub-state, nothing announced.
//   - 320 dp × 200 %: every sub-state in the ScrollView, nothing absolutely positioned.
// ---------------------------------------------------------------------------------------------
import * as B9RN from 'react-native';

type B9Json = { type: string; props: Record<string, unknown>; children: Array<B9Json | string> | null };
type B9Entry = { node: B9Json; ancestors: B9Json[] };
const b9Walk = (): B9Entry[] => {
  const out: B9Entry[] = [];
  const visit = (n: B9Json | string, ancestors: B9Json[]) => {
    if (typeof n === 'string') return;
    out.push({ node: n, ancestors });
    for (const c of n.children ?? []) visit(c, [...ancestors, n]);
  };
  const root = screen.toJSON() as unknown as B9Json | B9Json[] | null;
  for (const n of Array.isArray(root) ? root : root ? [root] : []) visit(n, []);
  return out;
};
const b9Flat = (n: { props: Record<string, unknown> }) =>
  (B9RN.StyleSheet.flatten(n.props.style as never) ?? {}) as Record<string, unknown>;
const b9MinHeight = (n: { props: Record<string, unknown> }) => Number(b9Flat(n).minHeight ?? 0);
const b9OwnText = (n: B9Json) => (n.children ?? []).filter((c): c is string => typeof c === 'string').join('');
const b9HidesAll = (n: B9Json) =>
  n.props.importantForAccessibility === 'no-hide-descendants' || n.props.accessibilityElementsHidden === true;
const b9Hidden = (e: B9Entry) => e.node.props.importantForAccessibility === 'no' || b9HidesAll(e.node) || e.ancestors.some(b9HidesAll);
const b9Grouped = (e: B9Entry) => e.ancestors.some((a) => a.props.accessible === true);
/** TalkBack stops that read exactly `text` (an element labelled with it, or a free-standing Text with it). */
const b9Exposures = (text: string) =>
  b9Walk().filter(
    (e) =>
      !b9Hidden(e) &&
      (e.node.props.accessibilityLabel === text ||
        (e.node.type === 'Text' && typeof e.node.props.accessibilityLabel !== 'string' && b9OwnText(e.node) === text && !b9Grouped(e))),
  ).length;
const b9Spinners = () => b9Walk().filter((e) => e.node.type === 'ActivityIndicator');
/** Every spinner is hidden from TalkBack or grouped inside one labelled element. */
const b9SpinnersQuiet = () => {
  for (const e of b9Spinners()) expect(b9Hidden(e) || b9Grouped(e)).toBe(true);
};
/** Every Text showing `text` (own string children). */
const b9TextEntries = (text: string | RegExp) =>
  b9Walk().filter((e) => e.node.type === 'Text' && (typeof text === 'string' ? b9OwnText(e.node) === text : text.test(b9OwnText(e.node))));
const b9InLiveRegion = (e: B9Entry) =>
  [e.node, ...e.ancestors].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
const b9InScroll = (e: B9Entry) => e.ancestors.some((a) => a.type === 'RCTScrollView');
/** No element is pinned with absolute position (no fixed bottom bar at 200 %). */
const b9NoFixedBar = () => {
  for (const e of b9Walk()) expect(b9Flat(e.node).position).not.toBe('absolute');
};
/** Readable text of a node handed to a focus call: its label, else its (nested) string children and `text` props. */
const b9NodeText = (node: unknown): string => {
  const p = (node as { props?: Record<string, unknown> } | null)?.props ?? {};
  if (typeof p.accessibilityLabel === 'string') return p.accessibilityLabel;
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === 'object' && 'props' in c) {
      const cp = (c as { props: Record<string, unknown> }).props;
      if (typeof cp.text === 'string') out.push(cp.text);
      walk(cp.children);
    }
  };
  walk(p.children);
  return out.join(' ');
};
const b9SpyA11y = () => {
  const send = jest.spyOn(B9RN.AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  const focus = jest.spyOn(B9RN.AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  const say = jest.spyOn(B9RN.AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const sayOpts = jest.spyOn(B9RN.AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
  return {
    focused: (): string[] => [
      ...send.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => b9NodeText(n)),
      ...focus.mock.calls.map(([n]) => b9NodeText(n)),
    ],
    announced: (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m)),
    clear: () => {
      send.mockClear();
      focus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
    },
  };
};
/** 320 dp wide at font scale 200 % (UX-AC-23). */
const b9SmallLargeFont = () =>
  jest
    .spyOn(B9RN as unknown as Record<string, unknown>, 'useWindowDimensions', 'get')
    .mockReturnValue((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
/** Message shown by focus or by announcement, never both: true when it is announced (call or live region). */
const b9AnnouncedOrLive = (text: string | RegExp, announced: string[]) => {
  const re = typeof text === 'string' ? null : text;
  const calls = announced.filter((m) => (re ? re.test(m) : m.includes(text as string))).length;
  const live = b9TextEntries(text).some(b9InLiveRegion);
  return { calls, live };
};

describe('CameraPermissionScreen — accessibility (B9)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
  });
  const b9Wait = async (ms: number) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  };
  const SUBSTATES = [
    { perm: UNDETERMINED, h1: FIRST_H1, body: FIRST_BODY, primary: ALLOW, secondary: [NOT_NOW, 'Back'] },
    { perm: DENIED, h1: DENIED_H1, body: DENIED_BODY, primary: ALLOW, secondary: [NOT_NOW] },
    { perm: BLOCKED, h1: BLOCKED_H1, body: BLOCKED_BODY, primary: OPEN_SETTINGS, secondary: [BACK_HOME] },
  ] as const;

  it('targets: "Allow camera" / "Open Settings" minHeight 52; "Not now", "Back to home", "Back" ≥ 48 (§0 9.1)', async () => {
    for (const s of SUBSTATES) {
      mockCamera.perm = s.perm;
      await renderScreen();
      expect(await screen.findByText(s.h1)).toBeOnTheScreen();
      expect(b9MinHeight(screen.getByRole('button', { name: s.primary }))).toBeGreaterThanOrEqual(52);
      for (const name of s.secondary) expect(b9MinHeight(screen.getByRole('button', { name }))).toBeGreaterThanOrEqual(48);
      await screen.unmount();
    }
  });

  it('spinner with text = one accessible element labelled with the text, ActivityIndicator hidden: "Checking camera access" (§0 9.3)', async () => {
    mockCamera.hold = true;
    await renderScreen();
    expect(screen.queryAllByText(CHECKING).length + screen.queryAllByLabelText(CHECKING).length).toBeGreaterThan(0);
    expect(b9Spinners().length).toBeGreaterThan(0);
    expect(b9Exposures(CHECKING)).toBe(1);
    b9SpinnersQuiet();
  });

  it('focus targets per screen: each permission sub-state → its h1, once, nothing announced (UX-AC-24, §0 9.5)', async () => {
    for (const s of SUBSTATES) {
      a11y.clear();
      mockCamera.perm = s.perm;
      await renderScreen();
      expect(await screen.findByRole('header', { name: s.h1 })).toBeOnTheScreen();
      await b9Wait(600);
      expect(a11y.focused()).toEqual([s.h1]);
      expect(a11y.announced()).toEqual([]);
      for (const text of [s.h1, s.body]) expect(b9AnnouncedOrLive(text, a11y.announced()).live).toBe(false);
      await screen.unmount();
    }
  });

  it('320 dp × 200 %: every sub-state in a ScrollView, no fixed bottom bar (UX-AC-23)', async () => {
    b9SmallLargeFont();
    for (const s of SUBSTATES) {
      mockCamera.perm = s.perm;
      await renderScreen();
      expect(await screen.findByText(s.h1)).toBeOnTheScreen();
      for (const text of [s.h1, s.body, s.primary, ...s.secondary]) {
        const entry = b9TextEntries(text)[0];
        expect(entry).toBeDefined();
        expect(b9InScroll(entry!)).toBe(true);
      }
      b9NoFixedBar();
      await waitFor(() => expect(screen.getByText(s.h1)).toBeOnTheScreen());
      await screen.unmount();
    }
  });
});

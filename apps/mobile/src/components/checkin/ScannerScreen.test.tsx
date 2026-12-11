// 04 B4 — Android scanner (UX §3; AC-23 part, UX-AC-4, UX-AC-21; R-1: no server call to decide the center).
// Contract (tester, B4):
//   - `ScannerScreen({ onClose })`: full-screen expo-camera `CameraView` (back camera,
//     `barcodeScannerSettings: { barcodeTypes: ['qr'] }`) whose `onBarcodeScanned(result)` calls
//     `onScanned(result.data)` from `lib/checkin` — the same single entry as the E2E-only route `app/e2e-scan`.
//   - While a scanner is open, `onScanned(text)` decides with `@wp/domain` `parseCenterQr(text)` only (no request):
//       valid → scanning stops at once (one decode per burst), one short vibration (`Vibration.vibrate`), polite
//       announcement "Code scanned.", THEN exactly one navigation to Confirm center (expo-router, a target holding
//       `checkin` and the slug, e.g. `/checkin/e2e-center`; plan: `app/checkin/[slug].tsx`);
//       null → the camera keeps running and the inline copy "This isn't a Wellness Pass center code. Scan the QR
//       code shown at your center's counter." shows (the "!" glyph is a separate element), announced once per
//       distinct code; the same code again within 3 s is ignored; the code's content is never shown, opened or logged.
//   - Matching the slug to `my_memberships.center_slug` is Confirm center's job (B5), not the scanner's.
//   - Top bar: "Close" (accessible name "Close scanner") → `onClose()`; title "Scan the center QR" gets focus on open;
//     instruction "Point your camera at the Wellness Pass QR code at your center's counter."; the camera preview is
//     not focusable (`importantForAccessibility="no"`); no flashlight control (R-4).
// expo-camera is mocked: `CameraView` is a View that reports ready on mount and records its props; the test fires
// `onBarcodeScanned` itself, as the native view would. A burst = the handler captured once and called repeatedly
// before any re-render (the camera delivers frames faster than React re-renders).
const mockCamera: { props: Array<Record<string, unknown>>; autoReady: boolean; mounts: number; unmounts: number } = {
  props: [],
  autoReady: true, // B4b: false = the test fires `onCameraReady` itself
  mounts: 0,
  unmounts: 0,
};
const mockParams: { current: Record<string, string> } = { current: {} };
const mockEvents: string[] = [];

jest.mock('expo-camera', () => {
  const React = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const { createPermissionHook } = jest.requireActual('expo');
  const granted = { status: 'granted', granted: true, canAskAgain: true, expires: 'never' };
  function CameraView(props: Record<string, unknown>) {
    mockCamera.props.push(props);
    React.useEffect(() => {
      mockCamera.mounts += 1;
      if (mockCamera.autoReady) (props.onCameraReady as (() => void) | undefined)?.();
      return () => {
        mockCamera.unmounts += 1;
      };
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
      getMethod: async () => granted,
      requestMethod: async () => granted,
    }),
  };
});

jest.mock('expo-router', () => {
  const navFn = (name: string) =>
    jest.fn((...args: unknown[]) => {
      mockEvents.push(`nav:${name}:${JSON.stringify(args)}`);
    });
  const nav = {
    push: navFn('push'),
    replace: navFn('replace'),
    navigate: navFn('navigate'),
    back: jest.fn(),
    dismiss: jest.fn(),
    dismissAll: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    useLocalSearchParams: jest.fn(() => mockParams.current),
    useGlobalSearchParams: jest.fn(() => mockParams.current),
    useRouter: jest.fn(() => nav),
    useFocusEffect: jest.fn(),
    router: nav,
    Redirect: () => null,
    Stack,
  };
});

// R-1 / UX-AC-4: deciding a scanned code makes no request of any kind.
jest.mock('../../lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('the scanner must not read tables');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

// B4b: connectivity through the shared hook (as routing.test.tsx); online unless a case says otherwise.
jest.mock('../../lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { centerQrUrl, QR_BASE_URL } from '@wp/domain';
import { AccessibilityInfo, AppState, Linking, Vibration } from 'react-native';
import E2eScan from '../../app/e2e-scan';
import { supabase } from '../../lib/supabase';
import { ScannerScreen } from './ScannerScreen';

const TITLE = 'Scan the center QR';
const INSTRUCTION = "Point your camera at the Wellness Pass QR code at your center's counter.";
const CLOSE = 'Close scanner';
const SCANNED = 'Code scanned.';
const INVALID = "This isn't a Wellness Pass center code. Scan the QR code shown at your center's counter.";

const CENTER_QR = centerQrUrl('e2e-center');
const CENTER_B_QR = centerQrUrl('e2e-center-b');
// Every foreign code carries the marker "zqx", which must never be shown, read out, opened or logged.
const FOREIGN = 'https://example.test/menu?ref=zqx-1';
const PLAIN = 'zqx-2 plain text from a product label';
const OTHER_HOST = 'https://evil.test/c/zqx-3';
const BAD_SLUG = `${QR_BASE_URL}/c/ZQX_4!`;
const MARKER = /zqx/i;

const mockFrom = jest.mocked(supabase.from);
const mockRpc = jest.mocked(supabase.rpc);
const mockInvoke = jest.mocked(supabase.functions.invoke);

let announce: jest.SpyInstance;
let announceOpts: jest.SpyInstance;
let sendEvent: jest.SpyInstance;
let setFocus: jest.SpyInstance;
let vibrate: jest.SpyInstance;
let openURL: jest.SpyInstance;
let fetchSpy: jest.SpyInstance;
let consoleSpies: jest.SpyInstance[];

beforeEach(() => {
  jest.clearAllMocks();
  mockCamera.props = [];
  mockParams.current = {};
  mockEvents.length = 0;
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation((m: string) => {
    mockEvents.push(`announce:${m}`);
  });
  announceOpts = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation((m: string) => {
      mockEvents.push(`announce:${m}`);
    });
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  setFocus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() =>
    Promise.reject(new Error('the scanner must not make a request')),
  );
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => jest.spyOn(console, k));
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const announced = () => [...announce.mock.calls, ...announceOpts.mock.calls].map((c) => c[0] as string);
const navigations = () => mockEvents.filter((e) => e.startsWith('nav:'));
const lastCamera = () => {
  const p = mockCamera.props[mockCamera.props.length - 1];
  if (!p) throw new Error('CameraView not rendered');
  return p;
};
const result = (data: string) => ({ type: 'qr', data, raw: data, cornerPoints: [], bounds: { origin: { x: 0, y: 0 }, size: { width: 1, height: 1 } } });
type ScanHandler = ((r: ReturnType<typeof result>) => void) | undefined;
const handler = () => lastCamera().onBarcodeScanned as ScanHandler;

/** One camera frame through the CURRENT handler (none after scanning stopped). */
async function scan(data: string) {
  await act(async () => {
    handler()?.(result(data));
  });
}

function expectNoRequest() {
  expect(mockFrom).not.toHaveBeenCalled();
  expect(mockRpc).not.toHaveBeenCalled();
  expect(mockInvoke).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
}

function expectMarkerNowhere() {
  expect(screen.queryByText(MARKER)).toBeNull();
  expect(screen.queryByLabelText(MARKER)).toBeNull();
  expect(screen.queryByHintText(MARKER)).toBeNull();
  expect(openURL).not.toHaveBeenCalled();
  for (const spy of consoleSpies) {
    for (const call of spy.mock.calls) expect(JSON.stringify(call.map(String))).not.toMatch(MARKER);
  }
  for (const m of announced()) expect(m).not.toMatch(MARKER);
}

const renderScanner = async () => {
  const onClose = jest.fn();
  const view = await render(<ScannerScreen onClose={onClose} />);
  await waitFor(() => expect(typeof handler()).toBe('function'));
  return { onClose, view };
};

describe('ScannerScreen (UX §3)', () => {
  it('valid → one navigation for a burst', async () => {
    await renderScanner();
    const cam = lastCamera();
    expect(cam.barcodeScannerSettings).toEqual({ barcodeTypes: ['qr'] });
    expect(cam.facing === undefined || cam.facing === 'back').toBe(true);

    // A burst: the same handler, before any re-render; then a different valid center in the same burst.
    const h = handler()!;
    await act(async () => {
      for (let i = 0; i < 5; i++) h(result(CENTER_QR));
      h(result(CENTER_B_QR));
    });
    // And frames that arrive after the re-render.
    await scan(CENTER_QR);
    await scan(CENTER_B_QR);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    await waitFor(() => expect(navigations()).toHaveLength(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const [nav] = navigations();
    expect(navigations()).toHaveLength(1);
    expect(nav).toMatch(/checkin/);
    expect(nav).toMatch(/e2e-center(?!-b)/);
    expect(nav).not.toMatch(/e2e-center-b/);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(announced().filter((m) => m === SCANNED)).toHaveLength(1);
    expect(screen.queryByText(INVALID)).toBeNull();
    expectNoRequest();
  });

  it('foreign/plain/other host/bad slug → inline copy, 0 requests, no re-announce within 3 s, content not rendered', async () => {
    for (const code of [FOREIGN, PLAIN, OTHER_HOST, BAD_SLUG]) {
      const r = await renderScanner();
      await scan(code);
      expect(await screen.findByText(INVALID)).toBeOnTheScreen();
      expect(screen.getByText(TITLE)).toBeOnTheScreen(); // scanner stays open
      expect(screen.getByTestId('mock-camera-view')).toBeOnTheScreen();
      expect(typeof handler()).toBe('function'); // camera keeps scanning
      await waitFor(() => expect(announced().filter((m) => m === INVALID)).toHaveLength(1));
      expect(navigations()).toHaveLength(0);
      expect(vibrate).not.toHaveBeenCalled();
      expectNoRequest();
      expectMarkerNowhere();
      await r.view.unmount();
      jest.clearAllMocks();
      mockCamera.props = [];
      mockEvents.length = 0;
    }

    // Same code within 3 s: ignored (no second announcement, message does not flicker). A distinct code: announced.
    await renderScanner();
    jest.useFakeTimers();
    await scan(FOREIGN);
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(announced().filter((m) => m === INVALID)).toHaveLength(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_000);
    });
    await scan(FOREIGN);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1_900); // t = 2.9 s
    });
    await scan(FOREIGN);
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(announced().filter((m) => m === INVALID)).toHaveLength(1);
    await scan(PLAIN);
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(announced().filter((m) => m === INVALID)).toHaveLength(2);
    expect(navigations()).toHaveLength(0);
    expectNoRequest();
    expectMarkerNowhere();
    jest.useRealTimers();

    // The camera kept running: a valid code after foreign ones still goes to Confirm.
    await scan(CENTER_QR);
    await waitFor(() => expect(navigations()).toHaveLength(1));
    expect(navigations()[0]).toMatch(/e2e-center/);
    expectNoRequest();
  });

  it('foreign code through the E2E test entry → same inline copy, scanner stays open, 0 requests', async () => {
    const r = await renderScanner();
    mockParams.current = { url: OTHER_HOST };
    await r.view.rerender(
      <>
        <ScannerScreen onClose={r.onClose} />
        <E2eScan />
      </>,
    );
    expect(await screen.findByText(INVALID)).toBeOnTheScreen();
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
    await waitFor(() => expect(announced().filter((m) => m === INVALID)).toHaveLength(1));
    expect(navigations()).toHaveLength(0);
    expectNoRequest();
    expectMarkerNowhere();
  });

  it('TalkBack focus + "Code scanned."', async () => {
    const r = await renderScanner();
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
    expect(screen.getByText(INSTRUCTION)).toBeOnTheScreen();
    // Focus goes to the title on open.
    await waitFor(() => {
      const focusEvent = sendEvent.mock.calls.some(([, type]) => type === 'focus');
      expect(focusEvent || setFocus.mock.calls.length > 0).toBe(true);
    });

    // The camera preview is not focusable.
    const preview = screen.getByTestId('mock-camera-view');
    expect(['no', 'no-hide-descendants']).toContain(preview.props.importantForAccessibility);
    expect(preview.props.accessible).not.toBe(true);

    // "Close scanner" is reachable and closes.
    const close = screen.getByRole('button', { name: CLOSE });
    expect(close).toBeOnTheScreen();
    expect(screen.getByText('Close')).toBeOnTheScreen();
    await fireEvent.press(close);
    expect(r.onClose).toHaveBeenCalledTimes(1);

    // No flashlight control (R-4).
    expect(screen.queryByText(/flash|torch/i)).toBeNull();
    expect(screen.queryByLabelText(/flash|torch|light/i)).toBeNull();
    expect(lastCamera().enableTorch).not.toBe(true);

    // A valid scan is confirmed by announcement before Confirm opens.
    await scan(CENTER_QR);
    await waitFor(() => expect(navigations()).toHaveLength(1));
    const iAnnounce = mockEvents.indexOf(`announce:${SCANNED}`);
    const iNav = mockEvents.findIndex((e) => e.startsWith('nav:'));
    expect(iAnnounce).toBeGreaterThanOrEqual(0);
    expect(iAnnounce).toBeLessThan(iNav);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });
});

// 04 B4b — scanner states (spec UX §3 "States"; B4 verifier F2). Contract (tester, B4b):
//   - Starting: until `CameraView.onCameraReady`, black + spinner (`ActivityIndicator`) + "Starting camera"; gone
//     once the camera reports ready.
//   - Camera error: `CameraView.onMountError` → the camera is unmounted and a card shows a separate "!" glyph +
//     "We couldn't start the camera." + "Try again" (remounts `CameraView`, Starting again) + "Back to home"
//     (`onClose`). Nothing is decoded while the card shows (a frame still in flight from the failed camera is
//     dropped).
//   - Offline (`useOnline()` false): the shared `OfflineBanner` ("No connection") at the top of the ink bar, above
//     Close and the title; scanning and deciding are unchanged (no request either way).
//   - App leaves `active` → `CameraView` unmounted (camera released); back to `active` → a new `CameraView` with
//     Starting shown until it is ready.
// The camera mock here does not report ready by itself (`mockCamera.autoReady = false`); the test fires
// `onCameraReady` / `onMountError` from the latest props, as the native view would.
const STARTING = 'Starting camera';
const CAMERA_ERROR = "We couldn't start the camera.";
const TRY_AGAIN = 'Try again';
const BACK_HOME = 'Back to home';
const NO_CONNECTION = 'No connection';

describe('ScannerScreen states (UX §3, B4b)', () => {
  const { useOnline } = jest.requireMock('../../lib/useOnline') as { useOnline: jest.Mock };
  let appStateHandlers: Array<(s: string) => void> = [];
  let currentStateDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    mockCamera.autoReady = false;
    mockCamera.mounts = 0;
    mockCamera.unmounts = 0;
    useOnline.mockReturnValue(true);
    appStateHandlers = [];
    // The jest-expo AppState mock has no string `currentState`; the app starts in the foreground.
    currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, h: (s: string) => void) => {
      if (type === 'change') appStateHandlers.push(h);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((x) => x !== h);
        },
      };
    }) as unknown as typeof AppState.addEventListener);
  });

  afterEach(() => {
    if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
    mockCamera.autoReady = true;
    useOnline.mockReturnValue(true);
  });

  const hasSpinner = () => JSON.stringify(screen.toJSON()).includes('"type":"ActivityIndicator"');
  const cameraReady = async () => {
    await act(async () => {
      (lastCamera().onCameraReady as (() => void) | undefined)?.();
    });
  };
  const cameraMountError = async () => {
    await act(async () => {
      (lastCamera().onMountError as ((e: { message: string }) => void) | undefined)?.({
        message: 'Camera is in use by another app',
      });
    });
  };
  const appState = async (state: string) => {
    await act(async () => {
      appStateHandlers.forEach((h) => h(state));
    });
  };
  const checkinNavs = () => navigations().filter((e) => /checkin/.test(e));
  const renderStates = async () => {
    const onClose = jest.fn();
    const view = await render(<ScannerScreen onClose={onClose} />);
    expect(screen.getByTestId('mock-camera-view')).toBeOnTheScreen();
    return { onClose, view };
  };

  it('starting: "Starting camera" spinner until onCameraReady, then gone', async () => {
    await renderStates();
    expect(screen.getByText(STARTING)).toBeOnTheScreen();
    expect(hasSpinner()).toBe(true);
    expect(screen.getByText(TITLE)).toBeOnTheScreen(); // the top bar (Close) stays usable while starting
    expect(screen.getByRole('button', { name: CLOSE })).toBeOnTheScreen();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText(STARTING)).toBeOnTheScreen(); // not on a timer: only the camera's ready ends it

    await cameraReady();
    await waitFor(() => expect(screen.queryByText(STARTING)).toBeNull());
    expect(hasSpinner()).toBe(false);
    expect(screen.getByTestId('mock-camera-view')).toBeOnTheScreen();
    expect(mockCamera.mounts).toBe(1);

    await scan(CENTER_QR);
    await waitFor(() => expect(navigations()).toHaveLength(1));
    expect(navigations()[0]).toMatch(/checkin.*e2e-center/);
    expectNoRequest();
  });

  it("onMountError → \"We couldn't start the camera.\" card, Try again remounts the camera (Starting again), Back to home → onClose, no decode while the card shows", async () => {
    const r = await renderStates();
    const staleHandler = handler(); // a frame may still arrive from the failed camera
    await cameraMountError();

    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    expect(screen.getByText('!')).toBeOnTheScreen(); // glyph is its own element, text carries the meaning
    expect(screen.getByRole('button', { name: TRY_AGAIN })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: BACK_HOME })).toBeOnTheScreen();
    expect(screen.queryByTestId('mock-camera-view')).toBeNull(); // camera unmounted
    expect(mockCamera.unmounts).toBe(1);
    expect(screen.queryByText(STARTING)).toBeNull();

    // No decode while the card shows.
    await act(async () => {
      staleHandler?.(result(CENTER_QR));
    });
    await act(async () => {
      await new Promise((res) => setTimeout(res, 50));
    });
    expect(checkinNavs()).toHaveLength(0);
    expect(vibrate).not.toHaveBeenCalled();
    expect(announced()).not.toContain(SCANNED);
    expect(screen.getByText(CAMERA_ERROR)).toBeOnTheScreen();

    // Try again → a new CameraView, Starting again until it is ready; then scanning works.
    await fireEvent.press(screen.getByRole('button', { name: TRY_AGAIN }));
    await waitFor(() => expect(screen.getByTestId('mock-camera-view')).toBeOnTheScreen());
    expect(mockCamera.mounts).toBe(2);
    expect(screen.queryByText(CAMERA_ERROR)).toBeNull();
    expect(screen.getByText(STARTING)).toBeOnTheScreen();
    expect(hasSpinner()).toBe(true);
    await cameraReady();
    await waitFor(() => expect(screen.queryByText(STARTING)).toBeNull());
    expect(r.onClose).not.toHaveBeenCalled();

    // Fails again → card again; Back to home closes the scanner.
    await cameraMountError();
    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    expect(screen.queryByTestId('mock-camera-view')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
    expect(r.onClose).toHaveBeenCalledTimes(1);
    expect(checkinNavs()).toHaveLength(0);
    expectNoRequest();
  });

  it('offline → "No connection" banner in the top bar, valid code still navigates once', async () => {
    useOnline.mockReturnValue(false);
    const r = await renderStates();
    await cameraReady();
    expect(screen.getByText(NO_CONNECTION)).toBeOnTheScreen();
    // At the top of the ink bar: before Close and the title in reading order, above the instruction.
    const json = JSON.stringify(screen.toJSON());
    const iBanner = json.indexOf(`"${NO_CONNECTION}"`);
    expect(iBanner).toBeGreaterThanOrEqual(0);
    expect(iBanner).toBeLessThan(json.indexOf('"Close"'));
    expect(iBanner).toBeLessThan(json.indexOf(JSON.stringify(TITLE)));
    expect(iBanner).toBeLessThan(json.indexOf(JSON.stringify(INSTRUCTION)));
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: CLOSE })).toBeOnTheScreen();
    expect(typeof handler()).toBe('function'); // scanning unchanged

    // A foreign code still gets the inline copy offline.
    await scan(FOREIGN);
    expect(await screen.findByText(INVALID)).toBeOnTheScreen();
    expectMarkerNowhere();

    // A valid code (a burst) still goes to Confirm exactly once; the network is needed only there.
    const h = handler()!;
    await act(async () => {
      for (let i = 0; i < 3; i++) h(result(CENTER_QR));
    });
    await scan(CENTER_QR);
    await act(async () => {
      await new Promise((res) => setTimeout(res, 50));
    });
    expect(navigations()).toHaveLength(1);
    expect(navigations()[0]).toMatch(/checkin.*e2e-center/);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expectNoRequest();

    // Back online → the banner goes.
    useOnline.mockReturnValue(true);
    await r.view.rerender(<ScannerScreen onClose={r.onClose} />);
    await waitFor(() => expect(screen.queryByText(NO_CONNECTION)).toBeNull());
  });

  it('background → camera unmounted; active → camera remounted + Starting', async () => {
    await renderStates();
    await cameraReady();
    expect(screen.queryByText(STARTING)).toBeNull();
    expect(mockCamera.mounts).toBe(1);

    await appState('background');
    await waitFor(() => expect(screen.queryByTestId('mock-camera-view')).toBeNull()); // camera released
    expect(mockCamera.unmounts).toBe(1);
    expect(screen.getByText(TITLE)).toBeOnTheScreen(); // the scanner itself stays open

    await appState('active');
    await waitFor(() => expect(screen.getByTestId('mock-camera-view')).toBeOnTheScreen());
    expect(mockCamera.mounts).toBe(2);
    expect(screen.getByText(STARTING)).toBeOnTheScreen();
    expect(hasSpinner()).toBe(true);
    await cameraReady();
    await waitFor(() => expect(screen.queryByText(STARTING)).toBeNull());

    // The restarted camera decodes as before.
    await scan(CENTER_QR);
    await waitFor(() => expect(navigations()).toHaveLength(1));
    expect(navigations()[0]).toMatch(/checkin.*e2e-center/);
    expectNoRequest();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8b — foreign QR held in view (spec UX rulings note item 7; §3 Invalid / foreign QR; UX-AC-4; P-8). Additions
// only: no case, helper or mock line above is changed.
// Contract (tester, B8b): the same-code window SLIDES: every callback with the same invalid text restarts the 3 s
// window (also callbacks that are ignored), so a foreign code held in front of the camera is announced once only. It is
// announced again only after ≥ 3 s with no callback for it, or after a different code was seen. The inline message
// stays visible throughout.
// ---------------------------------------------------------------------------------------------
describe('ScannerScreen — foreign QR held in view (B8b, item 7)', () => {
  const invalidAnnouncements = () => announced().filter((m) => m === INVALID).length;
  const tick = async (ms: number) => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  };

  it('same foreign code every 1 s for 10 s → announced once, message visible throughout; then 3 s with no callback → announced again', async () => {
    await renderScanner();
    jest.useFakeTimers();
    await scan(FOREIGN); // t = 0
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(invalidAnnouncements()).toBe(1);
    for (let t = 1; t <= 10; t++) {
      await tick(1_000);
      await scan(FOREIGN); // held in view: a callback every second
      expect(screen.getByText(INVALID)).toBeOnTheScreen();
      expect(invalidAnnouncements()).toBe(1);
    }

    // Out of view for 3 s (no callback), then seen again: announced once more.
    await tick(3_000);
    await scan(FOREIGN);
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(invalidAnnouncements()).toBe(2);
    expect(navigations()).toHaveLength(0);
    expect(vibrate).not.toHaveBeenCalled();
    expectNoRequest();
    expectMarkerNowhere();
    jest.useRealTimers();
  });

  it('A, B, A within 3 s → three announcements', async () => {
    await renderScanner();
    jest.useFakeTimers();
    await scan(FOREIGN);
    await tick(500);
    await scan(PLAIN);
    await tick(500);
    await scan(FOREIGN);
    expect(screen.getByText(INVALID)).toBeOnTheScreen();
    expect(invalidAnnouncements()).toBe(3);
    expect(navigations()).toHaveLength(0);
    expectNoRequest();
    expectMarkerNowhere();
    jest.useRealTimers();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass (spec UX §0 "Accessibility mechanics for B9" items 1–5, §3 States; UX-AC-21, 22, 23,
// 24; B4b verifier carry-forward 2). Additions only: no case, helper or mock line above is changed.
// Contract (tester, B9):
//   - Open: accessibility focus once on the title "Scan the center QR"; the preview is not focusable; "Close scanner"
//     is a ≥ 48 dp button.
//   - Camera-error card: primary "Try again" minHeight 52, "Back to home" ≥ 48; the card sits in a `ScrollView` below
//     the top bar (the camera preview is never inside a ScrollView); when it appears, focus moves once to "We couldn't
//     start the camera." and nothing is announced (no announcement call, no live region); the "!" glyph is hidden.
//     After "Try again", focus returns to the title.
//   - "Starting camera": one accessible element labelled with the text; the spinner is hidden from TalkBack (or
//     grouped inside that one element), so the words are read once.
//   - Foreign QR and "Code scanned." are announced politely and move no focus.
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
/** Every Text showing `text` (own string children). */
const b9TextEntries = (text: string) => b9Walk().filter((e) => e.node.type === 'Text' && b9OwnText(e.node) === text);
const b9InLiveRegion = (e: B9Entry) =>
  [e.node, ...e.ancestors].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
const b9InScroll = (e: B9Entry) => e.ancestors.some((a) => a.type === 'RCTScrollView');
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
const b9Focused = (): string[] => [
  ...sendEvent.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => b9NodeText(n)),
  ...setFocus.mock.calls.map(([n]) => b9NodeText(n)),
];
const b9Wait = async (ms: number) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};
const b9Glyphs = ['!', 'i', '✓'];
/** Every "!", "i", "✓" glyph on screen is hidden from TalkBack. */
const b9GlyphsHidden = () => {
  for (const e of b9Walk().filter((x) => x.node.type === 'Text' && b9Glyphs.includes(b9OwnText(x.node)))) {
    expect(b9Hidden(e)).toBe(true);
  }
};

describe('ScannerScreen — accessibility (B9, §0 item 9)', () => {
  beforeEach(() => {
    mockCamera.autoReady = false;
    mockCamera.mounts = 0;
    mockCamera.unmounts = 0;
  });
  afterEach(() => {
    mockCamera.autoReady = true;
  });

  const b9Render = async () => {
    const onClose = jest.fn();
    const view = await render(<ScannerScreen onClose={onClose} />);
    expect(screen.getByTestId('mock-camera-view')).toBeOnTheScreen();
    return { onClose, view };
  };
  const b9Ready = async () => {
    await act(async () => {
      (lastCamera().onCameraReady as (() => void) | undefined)?.();
    });
  };
  const b9MountError = async () => {
    await act(async () => {
      (lastCamera().onMountError as ((e: { message: string }) => void) | undefined)?.({ message: 'Camera is in use by another app' });
    });
  };

  it('scanner focus, preview not focusable, Close scanner reachable (UX-AC-21)', async () => {
    await b9Render();
    await b9Ready();
    await b9Wait(600);
    // Focus starts on the title, once; nothing is announced on open.
    expect(b9Focused()).toEqual([TITLE]);
    expect(announced()).toEqual([]);
    // The instruction follows the title in reading order.
    const json = JSON.stringify(screen.toJSON());
    expect(json.indexOf(JSON.stringify(TITLE))).toBeLessThan(json.indexOf(JSON.stringify(INSTRUCTION)));
    // The preview is not focusable.
    const preview = screen.getByTestId('mock-camera-view');
    expect(['no', 'no-hide-descendants']).toContain(preview.props.importantForAccessibility);
    expect(preview.props.accessible).not.toBe(true);
    // "Close scanner": a reachable button, ≥ 48 × 48.
    const close = screen.getByRole('button', { name: CLOSE });
    expect(b9MinHeight(close)).toBeGreaterThanOrEqual(48);
    expect(Number(b9Flat(close).minWidth ?? 0)).toBeGreaterThanOrEqual(48);
  });

  it('targets: camera-error card primary "Try again" minHeight 52, "Back to home" ≥ 48 (§0 9.1)', async () => {
    await b9Render();
    await b9MountError();
    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    expect(b9MinHeight(screen.getByRole('button', { name: TRY_AGAIN }))).toBeGreaterThanOrEqual(52);
    expect(b9MinHeight(screen.getByRole('button', { name: BACK_HOME }))).toBeGreaterThanOrEqual(48);
    expect(b9MinHeight(screen.getByRole('button', { name: CLOSE }))).toBeGreaterThanOrEqual(48);
  });

  it('every full-screen state body and card in a ScrollView: camera-error card under the top bar, the preview never scrolls (§0 9.2)', async () => {
    await b9Render();
    // The preview is never inside a ScrollView.
    const previewEntry = b9Walk().find((e) => e.node.props.testID === 'mock-camera-view');
    expect(previewEntry).toBeDefined();
    expect(b9InScroll(previewEntry!)).toBe(false);

    await b9MountError();
    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    const [message] = b9TextEntries(CAMERA_ERROR);
    expect(message).toBeDefined();
    expect(b9InScroll(message!)).toBe(true);
    for (const name of [TRY_AGAIN, BACK_HOME]) {
      const entry = b9TextEntries(name)[0];
      expect(entry).toBeDefined();
      expect(b9InScroll(entry!)).toBe(true);
    }
    // Under the top bar: the title is not inside the card's scroll and comes first.
    const title = b9TextEntries(TITLE)[0]!;
    expect(b9InScroll(title)).toBe(false);
    const json = JSON.stringify(screen.toJSON());
    expect(json.indexOf(JSON.stringify(TITLE))).toBeLessThan(json.indexOf(JSON.stringify(CAMERA_ERROR)));
  });

  it('spinner with text = one accessible element labelled with the text, ActivityIndicator hidden: "Starting camera" (§0 9.3)', async () => {
    await b9Render();
    expect(screen.getByText(STARTING)).toBeOnTheScreen();
    expect(b9Spinners().length).toBeGreaterThan(0);
    // Read once: exactly one TalkBack stop says "Starting camera" …
    expect(b9Exposures(STARTING)).toBe(1);
    // … and the spinner itself is hidden (or grouped inside that one element).
    for (const e of b9Spinners()) expect(b9Hidden(e) || b9Grouped(e)).toBe(true);
  });

  it('focus or announce, never both: camera-error card → focus once on "We couldn\'t start the camera.", no announcement; "!" hidden (§0 9.4)', async () => {
    await b9Render();
    await b9Ready();
    await b9Wait(600);
    sendEvent.mockClear();
    setFocus.mockClear();
    announce.mockClear();
    announceOpts.mockClear();

    await b9MountError();
    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    await b9Wait(600);
    // Focus moves to the message, once.
    expect(b9Focused().filter((t) => t.includes(CAMERA_ERROR))).toHaveLength(1);
    // Not announced: no announcement call and no live region around the message.
    expect(announced().filter((m) => m.includes(CAMERA_ERROR))).toEqual([]);
    for (const e of b9TextEntries(CAMERA_ERROR)) expect(b9InLiveRegion(e)).toBe(false);
    b9GlyphsHidden();
  });

  it('focus or announce, never both: foreign QR and "Code scanned." → polite announcement, focus unchanged (§0 9.4)', async () => {
    await b9Render();
    await b9Ready();
    await b9Wait(600);
    const focusBefore = b9Focused().length;
    await scan(FOREIGN);
    expect(await screen.findByText(INVALID)).toBeOnTheScreen();
    expect(announced().filter((m) => m === INVALID)).toHaveLength(1);
    await b9Wait(400);
    expect(b9Focused()).toHaveLength(focusBefore);
    b9GlyphsHidden();

    await scan(CENTER_QR);
    await waitFor(() => expect(navigations()).toHaveLength(1));
    expect(announced().filter((m) => m === SCANNED)).toHaveLength(1);
    expect(b9Focused()).toHaveLength(focusBefore);
  });

  it('focus targets per screen: after camera-card "Try again" focus returns to "Scan the center QR" (UX-AC-24, §0 9.5)', async () => {
    await b9Render();
    await b9MountError();
    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    await b9Wait(600);
    sendEvent.mockClear();
    setFocus.mockClear();

    await fireEvent.press(screen.getByRole('button', { name: TRY_AGAIN }));
    await waitFor(() => expect(screen.queryByText(CAMERA_ERROR)).toBeNull());
    await b9Wait(600);
    const focused = b9Focused();
    expect(focused.length).toBeGreaterThan(0);
    expect(focused[focused.length - 1]).toBe(TITLE);
  });

  it('320 dp × 200 %: camera-error card in a ScrollView, its buttons in the scroll flow (UX-AC-23, B4b carry-forward)', async () => {
    jest
      .spyOn(B9RN as unknown as Record<string, unknown>, 'useWindowDimensions', 'get')
      .mockReturnValue((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
    await b9Render();
    await b9MountError();
    expect(await screen.findByText(CAMERA_ERROR)).toBeOnTheScreen();
    for (const text of [CAMERA_ERROR, TRY_AGAIN, BACK_HOME]) {
      const entry = b9TextEntries(text)[0];
      expect(entry).toBeDefined();
      expect(b9InScroll(entry!)).toBe(true);
    }
  });
});

// fix/05-bottom-inset (owner B9(g), #68 class): the scanner's bottom panel (the instruction under the camera frame) is
// anchored to the bottom of an edge-to-edge window, so on Android 3-button navigation its text sat under the system
// navigation bar. Contract (test-utils/bottomInset `bottomClearance`, dynamic `useSafeAreaInsets().bottom`): the
// instruction keeps the panel's own bottom padding (24) plus insets.bottom: inset 48 → ≥ 24 + 48; inset 0 → ≤ 24.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../../test-utils/bottomInset';
describe('ScannerScreen — bottom panel above the Android navigation bar (owner B9(g), #68)', () => {
  const PANEL_BASE = 24; // the bottom panel's own padding before the fix
  const renderInset = async (bottom: number) => {
    await render(b9gWithInsets(<ScannerScreen onClose={jest.fn()} />, bottom));
    await waitFor(() => expect(typeof handler()).toBe('function'));
    return screen.getByText(INSTRUCTION);
  };

  it('3-button navigation (insets.bottom = 48): the instruction sits ≥ 24 + 48 above the bottom edge', async () => {
    const line = await renderInset(B9G_NAV);
    expect(b9gClearance(line, B9G_NAV)).toBeGreaterThanOrEqual(PANEL_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design (≤ 24)', async () => {
    const line = await renderInset(0);
    expect(b9gClearance(line, 0)).toBeLessThanOrEqual(PANEL_BASE);
  });
});

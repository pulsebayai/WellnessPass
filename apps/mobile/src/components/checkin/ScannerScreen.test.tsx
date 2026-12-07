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
const mockCamera: { props: Array<Record<string, unknown>> } = { props: [] };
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

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { centerQrUrl, QR_BASE_URL } from '@wp/domain';
import { AccessibilityInfo, Linking, Vibration } from 'react-native';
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

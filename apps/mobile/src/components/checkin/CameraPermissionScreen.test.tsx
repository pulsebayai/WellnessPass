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

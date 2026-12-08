// 04 B3a (AC-28, AC-23 part; spec Test strategy row 28): the E2E-only route `app/e2e-scan` hands the scanned
// text to the SAME decode handler the camera uses (`onScanned` in lib/checkin; the camera side is proven by
// components/checkin/ScannerScreen.test.tsx in B4). Lives outside src/app on purpose: Expo Router would make a
// test file under app/ a route, and the metro blockList names only app/e2e-scan.tsx.
//
// Maestro opens `wellnesspass://e2e-scan?url=<urlencoded>`; Expo Router decodes the query string, so the route
// receives the decoded text as its `url` param. expo-router is mocked (its real module graph does not load under
// this jest config) and the mock delivers params exactly as the router does: already decoded. The route must pass
// that text on unchanged (no second decode, no parsing of its own), once.
import { render } from '@testing-library/react-native';

const mockParams: { current: Record<string, string> } = { current: {} };

jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismissAll: jest.fn() };
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    useLocalSearchParams: jest.fn(() => mockParams.current),
    useGlobalSearchParams: jest.fn(() => mockParams.current),
    useRouter: jest.fn(() => nav),
    router: nav,
    Redirect: () => null,
    Stack,
  };
});
// B4: the rest of lib/checkin stays real (the scanner may use other exports of it); only `onScanned` is a spy, so
// the B3a case is unchanged and the B4 case below can prove both entries call this one export.
jest.mock('./lib/checkin', () => ({ ...jest.requireActual('./lib/checkin'), onScanned: jest.fn() }));
jest.mock('./lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('no reads in this test');
    }),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));
// Setup only (B4b): NetInfo has no native module under jest-expo; the scanner reads connectivity via useOnline.
jest.mock('./lib/useOnline', () => ({ useOnline: jest.fn(() => true) }));
// B4: expo-camera as in components/checkin/ScannerScreen.test.tsx (CameraView = View that reports ready and records
// its props; permission granted).
const mockCamera: { props: Array<Record<string, unknown>> } = { props: [] };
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
    useCameraPermissions: createPermissionHook({ getMethod: async () => granted, requestMethod: async () => granted }),
  };
});

import E2eScan from './app/e2e-scan';
import { ScannerScreen } from './components/checkin/ScannerScreen';
import { act, waitFor } from '@testing-library/react-native';

const { onScanned } = jest.requireMock('./lib/checkin') as { onScanned: jest.Mock };

// A center QR as printed (D-47) and a foreign text holding a literal "%", which a second decode would change or
// throw on (decodeURIComponent('%zz') → URIError). Both reach the handler as the camera would deliver them.
const CENTER_QR = 'https://wellnesspass-dev.vercel.app/c/e2e-center';
const FOREIGN_TEXT = 'https://example.test/menu?offer=100%25%zz';

beforeEach(() => {
  jest.clearAllMocks();
  mockParams.current = {};
});

describe('app/e2e-scan (E2E bundles only)', () => {
  it('renders app/e2e-scan with ?url= → onScanned called once with the decoded url', async () => {
    for (const text of [CENTER_QR, FOREIGN_TEXT]) {
      onScanned.mockClear();
      mockParams.current = { url: text };
      // Router-delivered value = decodeURIComponent of what Maestro put in the link.
      expect(decodeURIComponent(encodeURIComponent(text))).toBe(text);
      const view = await render(<E2eScan />);
      // Let effects and any re-render settle before counting calls.
      await new Promise((r) => setTimeout(r, 50));
      await view.rerender(<E2eScan />);
      await new Promise((r) => setTimeout(r, 50));
      expect(onScanned).toHaveBeenCalledTimes(1);
      expect(onScanned).toHaveBeenCalledWith(text);
      await view.unmount();
    }
  });

  // 04 B4 (spec §8: "jx proves both call one function"): the camera's onBarcodeScanned and the E2E route hand the
  // text to the same `lib/checkin` export, unchanged, one call each.
  it('e2e entry and `CameraView.onBarcodeScanned` call the same `onScanned`', async () => {
    mockCamera.props = [];
    const scanner = await render(<ScannerScreen onClose={jest.fn()} />);
    const handler = () =>
      mockCamera.props[mockCamera.props.length - 1]?.onBarcodeScanned as ((r: unknown) => void) | undefined;
    await waitFor(() => expect(typeof handler()).toBe('function'));
    onScanned.mockClear();
    await act(async () => {
      handler()!({ type: 'qr', data: CENTER_QR, raw: CENTER_QR, cornerPoints: [], bounds: { origin: { x: 0, y: 0 }, size: { width: 1, height: 1 } } });
    });
    expect(onScanned).toHaveBeenCalledTimes(1);
    expect(onScanned).toHaveBeenNthCalledWith(1, CENTER_QR);
    await scanner.unmount();

    mockParams.current = { url: FOREIGN_TEXT };
    const route = await render(<E2eScan />);
    await new Promise((r) => setTimeout(r, 50));
    expect(onScanned).toHaveBeenCalledTimes(2);
    expect(onScanned).toHaveBeenNthCalledWith(2, FOREIGN_TEXT);
    await route.unmount();
  });
});

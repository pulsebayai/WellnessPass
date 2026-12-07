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
jest.mock('./lib/checkin', () => ({ onScanned: jest.fn() }));

import E2eScan from './app/e2e-scan';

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
});

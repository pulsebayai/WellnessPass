// AC-5: the session survives restarts via SecureStore, including values above the 2 KB item limit.
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockStore.delete(k)),
}));
import { secureStorage } from './secureStorage';

beforeEach(() => mockStore.clear());

it('round-trips a large value in chunks no bigger than 1800 chars', async () => {
  const big = 'x'.repeat(5000) + 'END';
  await secureStorage.setItem('sb-session', big);
  expect([...mockStore.values()].every((v) => v.length <= 1800)).toBe(true);
  expect(await secureStorage.getItem('sb-session')).toBe(big);
});

it('overwriting with a shorter value removes stale chunks', async () => {
  await secureStorage.setItem('k', 'y'.repeat(4000));
  await secureStorage.setItem('k', 'short');
  expect(await secureStorage.getItem('k')).toBe('short');
  expect(mockStore.size).toBe(2); // count + 1 chunk
});

it('removeItem deletes every chunk (sign-out clears the session)', async () => {
  await secureStorage.setItem('k', 'z'.repeat(4000));
  await secureStorage.removeItem('k');
  expect(mockStore.size).toBe(0);
  expect(await secureStorage.getItem('k')).toBeNull();
});

it('rejects keys SecureStore cannot hold by sanitising them', async () => {
  await secureStorage.setItem('sb-127.0.0.1-auth-token', 'v');
  expect([...mockStore.keys()].every((k) => /^[\w.-]+$/.test(k))).toBe(true);
  expect(await secureStorage.getItem('sb-127.0.0.1-auth-token')).toBe('v');
});

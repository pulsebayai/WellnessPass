// 03 B2 — member's chosen center (spec API → Mobile; UX §9b; AC-27, UX-AC-24 jx).
// The choice is a device UI preference stored per user under `wp_member_center:<userId>`, never authZ and
// never sent to the server. It is stored through the app's SecureStore wrapper (`secureStorage`): raw
// SecureStore rejects ':' in keys, the wrapper sanitises them. Invalid/stale id → first membership by name,
// silently. One membership → no stored choice.
const mockStore = new Map<string, string>();
jest.mock('./secureStorage', () => ({
  secureStorage: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));

// Recording Supabase fake: every from/rpc/functions call and every chained builder call with its arguments.
const mockSent: unknown[] = [];
jest.mock('./supabase', () => {
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
          }
          return (...args: unknown[]) => {
            mockSent.push([String(prop), args]);
            return chain();
          };
        },
      },
    );
  const supabase = {
    from: jest.fn((...args: unknown[]) => {
      mockSent.push(['from', args]);
      return chain();
    }),
    rpc: jest.fn((...args: unknown[]) => {
      mockSent.push(['rpc', args]);
      return chain();
    }),
    functions: {
      invoke: jest.fn(async (...args: unknown[]) => {
        mockSent.push(['functions.invoke', args]);
        return { data: null, error: null };
      }),
    },
  };
  return { supabase, SUPABASE_URL: 'http://fake.test', SUPABASE_ANON_KEY: 'anon' };
});

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { secureStorage } from './secureStorage';
import { supabase } from './supabase';
import { memberViewAvailable, useMemberCenter } from './useMemberCenter';

type Membership = Parameters<typeof useMemberCenter>[1][number];

const USER = '00000000-0000-4000-8000-000000000001';
const KEY = `wp_member_center:${USER}`;
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const A: Membership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 10,
};
const B: Membership = {
  membership_id: 'bbbbbbbb-0000-4000-8000-0000000000b1',
  center_id: CENTER_B,
  center_name: 'E2E Center B',
  center_location: null,
  status: 'active',
  balance: 5,
};

const store = secureStorage as unknown as { getItem: jest.Mock; setItem: jest.Mock; removeItem: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockSent.length = 0;
});

it('key = wp_member_center:<userId>', async () => {
  const { result } = await renderHook(() => useMemberCenter(USER, [A, B]));
  await waitFor(() => expect(result.current.selected?.center_id).toBe(CENTER_A));
  expect(store.getItem).toHaveBeenCalledWith(KEY);

  await act(async () => {
    await result.current.select(CENTER_B);
  });
  expect(store.setItem).toHaveBeenCalledWith(KEY, CENTER_B);
  expect(mockStore.get(KEY)).toBe(CENTER_B);
  expect(result.current.selected).toEqual(B);

  // Only this user's key is ever touched.
  for (const m of [store.getItem, store.setItem, store.removeItem]) {
    for (const [k] of m.mock.calls) expect(k).toBe(KEY);
  }
});

it('stored valid id → selected', async () => {
  mockStore.set(KEY, CENTER_B);
  const { result } = await renderHook(() => useMemberCenter(USER, [A, B]));
  await waitFor(() => expect(result.current.selected?.center_id).toBe(CENTER_B));
  expect(result.current.selected).toEqual(B);
});

it('stale id → first by center_name, silently', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    // Unknown stored id, memberships not in name order → first by center_name.
    mockStore.set(KEY, 'cccccccc-0000-4000-8000-00000000000c');
    const first = await renderHook(() => useMemberCenter(USER, [B, A]));
    await waitFor(() => expect(first.result.current.selected?.center_id).toBe(CENTER_A));

    // Stored center becomes unreadable (D-40: deactivated) → falls back to the first remaining by name.
    mockStore.set(KEY, CENTER_B);
    const second = await renderHook((props: { list: Membership[] }) => useMemberCenter(USER, props.list), {
      initialProps: { list: [A, B] },
    });
    await waitFor(() => expect(second.result.current.selected?.center_id).toBe(CENTER_B));
    await second.rerender({ list: [A] });
    await waitFor(() => expect(second.result.current.selected?.center_id).toBe(CENTER_A));
    expect(second.result.current.selected).toEqual(A);

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    error.mockRestore();
  }
});

it('1 membership → no write', async () => {
  const { result } = await renderHook(() => useMemberCenter(USER, [A]));
  await waitFor(() => expect(result.current.selected?.center_id).toBe(CENTER_A));
  await act(async () => {
    await result.current.select(CENTER_A);
  });
  expect(result.current.selected).toEqual(A);
  expect(store.setItem).not.toHaveBeenCalled();
  expect(mockStore.size).toBe(0);
});

it('choice never in a supabase.from call', async () => {
  mockStore.set(KEY, CENTER_A);
  const { result } = await renderHook(() => useMemberCenter(USER, [A, B]));
  await waitFor(() => expect(result.current.selected?.center_id).toBe(CENTER_A));
  await act(async () => {
    await result.current.select(CENTER_B);
  });
  await waitFor(() => expect(result.current.selected?.center_id).toBe(CENTER_B));

  // The stored choice is a UI preference: it never reaches a request (no table, filter, RPC or function call).
  const sent = JSON.stringify(mockSent);
  expect(sent).not.toContain(CENTER_A);
  expect(sent).not.toContain(CENTER_B);
  expect(sent).not.toContain('wp_member_center');
  expect(supabase.from).not.toHaveBeenCalledWith(expect.stringMatching(/member_center|preference/i));
});

it('memberViewAvailable(0) false, (1) true', () => {
  expect(memberViewAvailable(0)).toBe(false);
  expect(memberViewAvailable(1)).toBe(true);
  expect(memberViewAvailable(2)).toBe(true);
});

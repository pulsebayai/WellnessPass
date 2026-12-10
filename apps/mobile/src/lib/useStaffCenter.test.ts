// 05 B2 (batch WB1) — staff active center `useStaffCenter(userId, centers)` (D-29 as updated 9 Dec; spec UX §1;
// plan B2; AC-27, UX-AC-1 data part).
// Contract (tester, WB1):
//   - `centers` = the staff member's active assigned centers; each `StaffCenterRef` has at least `id` and `name`
//     (the 02 `HomeCenter` shape { id, name, location, role } is passed here).
//   - Returns `{ centerId, needsChoice, lostCenterName, choose(id) }`. The choice is a device UI preference under
//     `wp_staff_center:<userId>` through the app's SecureStore wrapper (`secureStorage`), never authZ, never read from
//     or sent to the server (no table, RPC or function call, and never in a queue-action body).
//   - One center → that center, no chooser, nothing stored (even with a stale stored id; then no lostCenterName).
//   - Two or more: stored id among `centers` → that center directly; none stored → `needsChoice`; `choose(id)` →
//     that center + stored.
//   - The stored id no longer among `centers` (assignment removed) → `needsChoice` + `lostCenterName` = the name the
//     id was seen with earlier in this run; a cold start with an unknown stored id → `needsChoice`, lostCenterName null.
const mockStore = new Map<string, string>();
jest.mock('./secureStorage', () => ({
  secureStorage: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));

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
  return {
    supabase: {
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
          return { data: { ok: true, noop: false }, error: null };
        }),
      },
    },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
  };
});

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { secureStorage } from './secureStorage';
import { supabase } from './supabase';
import { useQueueAction } from './useQueueAction';
import { useStaffCenter } from './useStaffCenter';

const USER = '00000000-0000-4000-8000-000000000001';
const KEY = `wp_staff_center:${USER}`;
const center = (letter: string, name: string) => ({
  id: `${letter.repeat(8)}-0000-4000-8000-00000000000${letter}`,
  name,
  location: null,
  role: 'staff' as const,
});
const A = center('a', 'E2E Center');
const B = center('b', 'E2E Center B');
const C = center('c', 'E2E Center C');
const D = center('d', 'E2E Center D');
/** Never passed in any `centers` list in this file (a cold-start unknown id). */
const UNKNOWN_ID = 'eeeeeeee-0000-4000-8000-00000000000e';
const ORDER_1 = '33333333-0000-4000-8000-000000000001';

type Centers = Array<typeof A>;
const store = secureStorage as unknown as { getItem: jest.Mock; setItem: jest.Mock; removeItem: jest.Mock };
const mountCenters = (list: Centers) =>
  renderHook((p: { list: Centers }) => useStaffCenter(USER, p.list), { initialProps: { list: list } });

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockSent.length = 0;
});

afterEach(() => {
  // Only this user's key is ever touched; the hook itself never talks to the server.
  for (const m of [store.getItem, store.setItem, store.removeItem]) {
    for (const [k] of m.mock.calls) expect(k).toBe(KEY);
  }
  expect(jest.mocked(supabase.from)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.rpc)).not.toHaveBeenCalled();
});

describe('useStaffCenter (AC-27, UX-AC-1)', () => {
  it('1 center → no chooser, nothing stored; 2 → chooser; stored valid → direct; stale → chooser + lostCenterName', async () => {
    // One center.
    const one = await mountCenters([A]);
    await waitFor(() => expect(one.result.current.centerId).toBe(A.id));
    expect(one.result.current.needsChoice).toBe(false);
    expect(one.result.current.lostCenterName).toBeNull();
    expect(store.setItem).not.toHaveBeenCalled();
    await one.unmount();

    // Two centers, nothing stored → chooser; a choice opens that center and is stored.
    const two = await mountCenters([A, B]);
    await waitFor(() => expect(two.result.current.needsChoice).toBe(true));
    expect(two.result.current.centerId).toBeNull();
    expect(two.result.current.lostCenterName).toBeNull();
    await act(async () => {
      await two.result.current.choose(B.id);
    });
    expect(two.result.current.centerId).toBe(B.id);
    expect(two.result.current.needsChoice).toBe(false);
    expect(store.setItem).toHaveBeenCalledWith(KEY, B.id);
    expect(mockStore.get(KEY)).toBe(B.id);
    await two.unmount();

    // Restart with a valid stored id → that center directly.
    const again = await mountCenters([A, B]);
    await waitFor(() => expect(again.result.current.centerId).toBe(B.id));
    expect(again.result.current.needsChoice).toBe(false);
    expect(again.result.current.lostCenterName).toBeNull();
    await again.unmount();

    // Stored center seen in this run, then its assignment is removed → chooser + its name.
    mockStore.set(KEY, C.id);
    const stale = await mountCenters([A, B, C]);
    await waitFor(() => expect(stale.result.current.centerId).toBe(C.id));
    await stale.rerender({ list: [A, B] });
    await waitFor(() => expect(stale.result.current.needsChoice).toBe(true));
    expect(stale.result.current.centerId).toBeNull();
    expect(stale.result.current.lostCenterName).toBe('E2E Center C');
    await act(async () => {
      await stale.result.current.choose(A.id);
    });
    expect(stale.result.current.centerId).toBe(A.id);
    expect(stale.result.current.needsChoice).toBe(false);
    expect(mockStore.get(KEY)).toBe(A.id);
  });

  it('one center wins over a stale stored id: no chooser, no lostCenterName', async () => {
    // Cold: unknown stored id, one center.
    mockStore.set(KEY, UNKNOWN_ID);
    const cold = await mountCenters([A]);
    await waitFor(() => expect(cold.result.current.centerId).toBe(A.id));
    expect(cold.result.current.needsChoice).toBe(false);
    expect(cold.result.current.lostCenterName).toBeNull();
    expect(store.setItem).not.toHaveBeenCalled();
    await cold.unmount();

    // Seen: the stored center D was assigned, then removed, leaving one center.
    mockStore.set(KEY, D.id);
    const seen = await mountCenters([A, D]);
    await waitFor(() => expect(seen.result.current.centerId).toBe(D.id));
    await seen.rerender({ list: [A] });
    await waitFor(() => expect(seen.result.current.centerId).toBe(A.id));
    expect(seen.result.current.needsChoice).toBe(false);
    expect(seen.result.current.lostCenterName).toBeNull();
  });

  it('lostCenterName only when the stored id was seen with a name earlier in this run (cold start with an unknown id → chooser, lostCenterName null)', async () => {
    mockStore.set(KEY, UNKNOWN_ID);
    const { result } = await mountCenters([A, B]);
    await waitFor(() => expect(result.current.needsChoice).toBe(true));
    expect(result.current.centerId).toBeNull();
    expect(result.current.lostCenterName).toBeNull();
  });

  it('stored value never in an action body (spy on invoke)', async () => {
    mockStore.set(KEY, A.id);
    const { result } = await renderHook(() => ({ center: useStaffCenter(USER, [A, B]), action: useQueueAction() }));
    await waitFor(() => expect(result.current.center.centerId).toBe(A.id));
    await act(async () => {
      await result.current.center.choose(B.id);
    });
    expect(result.current.center.centerId).toBe(B.id);

    await act(async () => {
      await result.current.action.send(`tea:${ORDER_1}`, { action: 'advance', orderId: ORDER_1, expectedState: 'queued' });
    });
    const invoke = jest.mocked(supabase.functions.invoke);
    expect(invoke).toHaveBeenCalledTimes(1);
    // The active center is a UI preference: no action carries it (the server derives the center from the order).
    const sent = JSON.stringify(invoke.mock.calls);
    expect(sent).toContain(ORDER_1);
    expect(sent).not.toContain(A.id);
    expect(sent).not.toContain(B.id);
    expect(sent).not.toContain('wp_staff_center');
    expect(JSON.stringify(mockSent.filter((c) => (c as [string])[0] !== 'functions.invoke'))).toBe('[]');
  });
});

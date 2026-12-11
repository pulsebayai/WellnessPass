// 05 B7 — Not served (refunds of ended visits) (spec AC-31; UX §5, §4 refund-only mode, §2g, §8 `notServed.*`,
// `refund.*`; UX-AC-14 (jx part), 19, 23; owner Q-6 (7 service days); D-41 (`is_own` → no refund offer), D-51, D-55,
// D-57 (no polling here); plan B7).
// Contract (tester, B7; the plan names the behaviour, these details are pinned here):
//   - `NotServedScreen({ centerId, centerName, online, onBack, onAccessChanged })`, named export of
//     components/queue/NotServedScreen.tsx, rendered directly (the `/queue/not-served` route supplies the props from
//     its own reads; it takes no params). `online` is the device state (the route passes `useOnline()`); the tests set
//     the NetInfo double and the prop together.
//   - Read (AC-31, spec "Reads (RLS)"): `from('staff_unserved_visits')` with `eq('center_id', centerId)`,
//     `order('service_day', {ascending:false})` then `order('token_no', {ascending:false})`, and
//     `range(offset, offset + 49)`. One read on open; "Show more" (shown only after a full page of 50) reads the next
//     page (`range(50, 99)`) and appends; pull-to-refresh (a ScrollView/FlatList `refreshControl` whose `onRefresh`
//     runs one read) re-reads from offset 0; NO timer reads (no polling).
//   - Header: "Back" (button → `onBack`), h1 "Not served" (header), intro "Visits at {center} from the last 7 days
//     where the shake was not served. Refund only if the member should get the credit back."
//   - Rows in the order read (newest first); each row `testID="not-served-row-<visit_id>"` shows the token
//     ("012"), the day ("Today" / "Yesterday" / "Mon 7 Dec", from `service_day` against the device date), the member
//     name, and the status from `end_reason` (`staff_cancelled` → "Cancelled", `day_closed` → "Ended, not served");
//     right side: ONE button with text "Refund 1 credit…" (≥ 48 dp), or "✓ Refunded" ("✓" hidden from TalkBack, no
//     button) when `refunded`, or "Your own visit" (no button) when `is_own`.
//   - "Refund 1 credit…" opens the B7 `CancelSheet` in refund mode for that row (title "Refund token 012?"). Success:
//     the row shows "✓ Refunded" with no button (a second refund is never offered), toast "1 credit refunded for
//     token 012." (polite: live region or announced), one vibration.
//   - States: "Loading visits…" until the first answer; empty → "No unserved visits in the last 7 days."; failed read
//     → "We couldn't load these visits." + "Try again" (one read); offline → "No connection" banner, every refund
//     button disabled with "Connect to the internet to refund.", pressing opens nothing.
//   - §2g: a refund answered `forbidden` (row not own) → "You no longer have access to the queue at {center}" and
//     `onAccessChanged('forbidden')`; `center_inactive` → "{center} is turned off"; `unauthorized` →
//     `onAccessChanged('unauthorized')`.
// Lessons applied: jest.clearAllMocks in beforeEach; text via children walk; includeHiddenElements for glyphs; await
// unmount; no JSON.stringify of the tree.
type Answer = { data: unknown; error: unknown };
type ReadResult = { data: unknown; error: unknown };
type Call = [string, ...unknown[]];

const mockDb = {
  rows: [] as Record<string, unknown>[],
  /** One-shot answers for the next unserved reads (FIFO); default = a page of `rows` by the requested range. */
  next: [] as Array<() => Promise<ReadResult>>,
  /** Every unserved read: the builder calls made for it. */
  reads: [] as Call[][],
  otherTables: [] as string[],
};
const mockInvoke = jest.fn<Promise<Answer>, [string, { body?: Record<string, unknown> } | undefined]>();

jest.mock('../../lib/supabase', () => {
  const builder = (table: string) => {
    const calls: Call[] = [];
    const run = (): Promise<ReadResult> => {
      if (table === 'staff_unserved_visits') {
        mockDb.reads.push(calls);
        const once = mockDb.next.shift();
        if (once) return once();
        const range = calls.find((c) => c[0] === 'range');
        const from = range ? Number(range[1]) : 0;
        const to = range ? Number(range[2]) : mockDb.rows.length - 1;
        return Promise.resolve({ data: mockDb.rows.slice(from, to + 1).map((r) => ({ ...r })), error: null });
      }
      if (table === 'platform_settings') return Promise.resolve({ data: { staff_poll_interval_ms: 2000 }, error: null });
      mockDb.otherTables.push(table);
      return Promise.resolve({ data: null, error: { message: `unexpected table ${table}` } });
    };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte', 'gt', 'lt']) {
      b[m] = (...a: unknown[]) => {
        calls.push([m, ...a]);
        return b;
      };
    }
    b.maybeSingle = () => run();
    b.single = () => run();
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
    return b;
  };
  return {
    supabase: {
      from: (table: string) => builder(table),
      rpc: jest.fn(() => {
        throw new Error('no rpc expected');
      }),
      functions: { invoke: (name: string, opts?: { body?: Record<string, unknown> }) => mockInvoke(name, opts) },
      auth: { signOut: jest.fn(async () => ({ error: null })) },
    },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
  };
});

jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    useIsFocused: jest.fn(() => true),
    useFocusEffect: jest.fn(),
    useLocalSearchParams: jest.fn(() => ({})),
    useRouter: jest.fn(() => nav),
    router: nav,
  };
});

type NetState = { isConnected: boolean; isInternetReachable: boolean };
const mockNet: { current: NetState; listeners: Set<(s: NetState) => void> } = {
  current: { isConnected: true, isInternetReachable: true },
  listeners: new Set(),
};
jest.mock('@react-native-community/netinfo', () => {
  const api = {
    addEventListener: jest.fn((l: (s: NetState) => void) => {
      mockNet.listeners.add(l);
      l(mockNet.current);
      return () => {
        mockNet.listeners.delete(l);
      };
    }),
    fetch: jest.fn(async () => mockNet.current),
    useNetInfo: jest.fn(() => mockNet.current),
  };
  return { __esModule: true, default: api, ...api };
});

// B8 (Back clear of the status bar): the library's jest mock, so a SafeAreaProvider in the new cases supplies insets.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);

let mockUuidN = 0;
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  uuid: {
    v4: () => {
      mockUuidN += 1;
      return `66666666-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
    },
  },
}));

import { FunctionsHttpError } from '@supabase/supabase-js';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, Dimensions, PixelRatio, StyleSheet, Vibration } from 'react-native';
import { NotServedScreen } from './NotServedScreen';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const T0 = new Date('2026-12-10T06:30:00.000Z').getTime(); // 12:00 IST, Thu 10 Dec in UTC and IST
const CENTER = '11111111-0000-4000-8000-000000000001';
const pad = (n: number) => String(n).padStart(12, '0');
const visitId = (t: number, day = 10) => `22222222-0000-4000-8${String(day).padStart(3, '0')}-${pad(t)}`;

const ended = (token: number, over: Record<string, unknown> = {}): Record<string, unknown> => {
  const day = Number(String(over.service_day ?? '2026-12-10').slice(-2));
  return {
    visit_id: visitId(token, day),
    center_id: CENTER,
    service_day: '2026-12-10',
    token_no: token,
    visit_status: 'cancelled',
    end_reason: 'staff_cancelled',
    member_name: `E2E Member ${token}`,
    is_own: false,
    tea_order_id: `33333333-0000-4000-8000-${pad(token)}`,
    tea_state: 'cancelled',
    tea_label: 'Ginger',
    temperature_label: 'Warm',
    surprise: false,
    tea_queued_at: '2026-12-10T04:00:00.000Z',
    tea_state_changed_at: '2026-12-10T04:05:00.000Z',
    shake_order_id: `44444444-0000-4000-8000-${pad(token)}`,
    shake_state: 'cancelled',
    shake_label: 'Vanilla',
    shake_queued_at: null,
    shake_state_changed_at: '2026-12-10T04:05:00.000Z',
    refunded: false,
    ...over,
  };
};

const okRefund = (token: number, day = 10): Answer => ({
  data: { ok: true, entryId: '88888888-0000-4000-8000-000000000002', visitId: visitId(token, day), tokenNo: token },
  error: null,
});
const refusal = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({
  data: null,
  error: new FunctionsHttpError(
    new Response(JSON.stringify({ ok: false, code, ...extra }), { status, headers: { 'Content-Type': 'application/json' } }),
  ),
});

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const requests = () => mockInvoke.mock.calls.length;
const bodyOf = (n: number) => mockInvoke.mock.calls[n]![1]?.body as Record<string, unknown>;

// ---------- timing ----------
const flush = async () => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
const press = async (el: unknown) => {
  await fireEvent.press(el as never);
  await flush();
};

// ---------- tree helpers ----------
const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const minH = (el: unknown) => {
  const st = flat(el);
  return Number(st.minHeight ?? st.height ?? 0);
};
const textOf = (el: unknown): string => {
  const out: string[] = [];
  const walk = (n: HostNode | string) => {
    if (typeof n === 'string') {
      out.push(n);
      return;
    }
    n.children.forEach(walk);
  };
  walk(el as HostNode);
  return out.join(' ').replace(/\s+/g, ' ').trim();
};
const ancestors = (el: unknown): HostNode[] => {
  const out: HostNode[] = [];
  let n = (el as HostNode).parent;
  while (n) {
    out.push(n);
    n = n.parent;
  }
  return out;
};
const rootOf = (el: unknown): HostNode => ancestors(el).at(-1) ?? (el as HostNode);
const orderOf = (root: unknown) => {
  const order = new Map<HostNode, number>();
  let i = 0;
  const walk = (n: HostNode | string) => {
    if (typeof n === 'string') return;
    order.set(n, i++);
    n.children.forEach(walk);
  };
  walk(root as HostNode);
  return (el: unknown) => order.get(el as HostNode) ?? -1;
};
const inLiveRegion = (el: unknown) =>
  [el as HostNode, ...ancestors(el)].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
const hiddenFromTalkBack = (el: unknown): boolean =>
  [el as HostNode, ...ancestors(el)].some(
    (x) =>
      x.props.importantForAccessibility === 'no' ||
      x.props.importantForAccessibility === 'no-hide-descendants' ||
      x.props.accessibilityElementsHidden === true ||
      x.props['aria-hidden'] === true,
  );
const disabledOf = (el: unknown) =>
  (el as HostNode).props.accessibilityState
    ? Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean }).disabled)
    : Boolean((el as HostNode).props.disabled);
/** The host that carries the list's `refreshControl` (ScrollView or FlatList's ScrollView). */
const refreshHost = (): HostNode | null => {
  const root = rootOf(screen.getByRole('header', { name: 'Not served' }));
  let found: HostNode | null = null;
  const walk = (n: HostNode | string) => {
    if (found || typeof n === 'string') return;
    if (n.props.refreshControl) found = n;
    n.children.forEach(walk);
  };
  walk(root);
  return found;
};
const HIDDEN_OK = { includeHiddenElements: true } as const;

const INTRO =
  'Visits at E2E Center from the last 7 days where the shake was not served. Refund only if the member should get the credit back.';
const rowEl = (r: Record<string, unknown>) => screen.getByTestId(`not-served-row-${String(r.visit_id)}`);
const rowButtons = (r: Record<string, unknown>) => within(rowEl(r)).queryAllByRole('button');

// ---------- spies ----------
let say: jest.SpyInstance;
let sayOpts: jest.SpyInstance;
let vibrate: jest.SpyInstance;
const announced = (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m));
const toastShown = (copy: string) => {
  const el = screen.queryByText(copy);
  return el !== null && (inLiveRegion(el) || announced().includes(copy));
};

const onBack = jest.fn();
const onAccessChanged = jest.fn();
const element = (online = true): ReactElement => (
  <NotServedScreen centerId={CENTER} centerName="E2E Center" online={online} onBack={onBack} onAccessChanged={onAccessChanged} />
);
const mount = async (online = true) => {
  const view = await render(element(online));
  await flush();
  return view;
};
const setNet = async (online: boolean) => {
  mockNet.current = { isConnected: online, isInternetReachable: online };
  await act(async () => {
    mockNet.listeners.forEach((l) => l(mockNet.current));
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockDb.rows = [];
  mockDb.next = [];
  mockDb.reads = [];
  mockDb.otherTables = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async () => {
    throw new Error('unexpected queue-action call');
  });
  mockUuidN = 0;
  mockNet.current = { isConnected: true, isInternetReachable: true };
  mockNet.listeners.clear();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener);
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  sayOpts = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('NotServedScreen — read (AC-31)', () => {
  it('query exactly as specified, offset paging, no timer reads', async () => {
    // 60 rows, newest first as the server orders them; first page = 50.
    mockDb.rows = Array.from({ length: 60 }, (_, i) => ended(200 - i));
    await mount();
    expect(mockDb.reads).toHaveLength(1);
    const first = mockDb.reads[0]!;
    expect(first).toContainEqual(['eq', 'center_id', CENTER]);
    const orders = first.filter((c) => c[0] === 'order');
    expect(orders).toEqual([
      ['order', 'service_day', { ascending: false }],
      ['order', 'token_no', { ascending: false }],
    ]);
    expect(first.filter((c) => c[0] === 'range')).toEqual([['range', 0, 49]]);
    expect(first.filter((c) => c[0] === 'eq')).toEqual([['eq', 'center_id', CENTER]]);
    expect(screen.getAllByTestId(/^not-served-row-/)).toHaveLength(50);
    expect(mockDb.otherTables).toEqual([]);

    // No polling.
    await advance(60_000);
    expect(mockDb.reads).toHaveLength(1);

    // Show more → next page appended; no "Show more" after a short page.
    await press(screen.getByRole('button', { name: 'Show more' }));
    expect(mockDb.reads).toHaveLength(2);
    expect(mockDb.reads[1]!.filter((c) => c[0] === 'range')).toEqual([['range', 50, 99]]);
    expect(mockDb.reads[1]).toContainEqual(['eq', 'center_id', CENTER]);
    const rows = screen.getAllByTestId(/^not-served-row-/);
    expect(rows).toHaveLength(60);
    const ord = orderOf(rootOf(rows[0]));
    const ids = [...rows].sort((a, b) => ord(a) - ord(b)).map((r) => String(r.props.testID));
    expect(ids).toEqual(mockDb.rows.map((r) => `not-served-row-${String(r.visit_id)}`));
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();

    // Pull-to-refresh → exactly one read, from offset 0.
    const host = refreshHost();
    expect(host).not.toBeNull();
    const rc = host!.props.refreshControl as ReactElement<{ onRefresh?: () => unknown }>;
    await act(async () => {
      await rc.props.onRefresh!();
    });
    await flush();
    expect(mockDb.reads).toHaveLength(3);
    expect(mockDb.reads[2]!.filter((c) => c[0] === 'range')).toEqual([['range', 0, 49]]);
    await advance(60_000);
    expect(mockDb.reads).toHaveLength(3);
  });

  it('fewer than 50 rows → no "Show more"', async () => {
    mockDb.rows = [ended(12), ended(11)];
    await mount();
    expect(screen.getAllByTestId(/^not-served-row-/)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});

describe('NotServedScreen — rows (UX §5; UX-AC-14)', () => {
  it('header, intro and row states', async () => {
    const A = ended(12);
    const B = ended(7, { service_day: '2026-12-09', end_reason: 'day_closed', refunded: true });
    const C = ended(5, { service_day: '2026-12-09', is_own: true, member_name: 'E2E Staff' });
    mockDb.rows = [A, B, C];
    await mount();
    const h1 = screen.getByRole('header', { name: 'Not served' });
    expect(screen.getByText(INTRO)).toBeOnTheScreen();
    const back = screen.getByRole('button', { name: 'Back' });
    expect(minH(back)).toBeGreaterThanOrEqual(48);
    const ord = orderOf(rootOf(h1));
    expect(ord(back)).toBeLessThan(ord(h1));
    await press(back);
    expect(onBack).toHaveBeenCalledTimes(1);

    // A: offer.
    const a = rowEl(A);
    expect(within(a).getByText('012')).toBeOnTheScreen();
    expect(within(a).getByText('Today')).toBeOnTheScreen();
    expect(within(a).getByText('E2E Member 12')).toBeOnTheScreen();
    expect(within(a).getByText('Cancelled')).toBeOnTheScreen();
    const offer = rowButtons(A);
    expect(offer).toHaveLength(1);
    expect(textOf(offer[0])).toBe('Refund 1 credit…');
    expect(minH(offer[0])).toBeGreaterThanOrEqual(48);
    expect(disabledOf(offer[0])).toBe(false);

    // B: refunded → "✓ Refunded", no button.
    const b = rowEl(B);
    expect(within(b).getByText('Refunded')).toBeOnTheScreen();
    const tick = within(b).getAllByText('✓', HIDDEN_OK);
    expect(tick.length).toBeGreaterThanOrEqual(1);
    for (const t of tick) expect(hiddenFromTalkBack(t)).toBe(true);
    expect(rowButtons(B)).toHaveLength(0);
    expect(within(b).queryByText(/Refund 1 credit/)).toBeNull();

    // C: own → "Your own visit", no button.
    const c = rowEl(C);
    expect(within(c).getByText('Your own visit')).toBeOnTheScreen();
    expect(rowButtons(C)).toHaveLength(0);

    // Nothing personal beyond the display name; no phone digits, no balance.
    expect(screen.queryByText(/90000|\+91/)).toBeNull();
    expect(requests()).toBe(0);
  });

  it('day text Today / Yesterday / Mon 7 Dec; end_reason → "Cancelled" / "Ended, not served"', async () => {
    const rows = [
      ended(3, { service_day: '2026-12-10', end_reason: 'staff_cancelled' }),
      ended(9, { service_day: '2026-12-09', end_reason: 'day_closed' }),
      ended(4, { service_day: '2026-12-07', end_reason: 'day_closed' }),
      ended(2, { service_day: '2026-12-04', end_reason: 'staff_cancelled' }),
    ];
    mockDb.rows = rows;
    await mount();
    const expectations: Array<[string, string]> = [
      ['Today', 'Cancelled'],
      ['Yesterday', 'Ended, not served'],
      ['Mon 7 Dec', 'Ended, not served'],
      ['Fri 4 Dec', 'Cancelled'],
    ];
    rows.forEach((r, i) => {
      const el = rowEl(r);
      const [day, status] = expectations[i]!;
      expect(within(el).getByText(day)).toBeOnTheScreen();
      expect(within(el).getByText(status)).toBeOnTheScreen();
    });
    expect(screen.queryByText(/staff_cancelled|day_closed/)).toBeNull();
  });

  it('refund → "✓ Refunded", no second offer; toast "1 credit refunded for token 012."', async () => {
    const A = ended(12, { member_name: 'E2E Member' });
    const B = ended(11);
    mockDb.rows = [A, B];
    await mount();
    await press(rowButtons(A)[0]);
    await advance(200);
    expect(screen.getByRole('header', { name: 'Refund token 012?' })).toBeOnTheScreen();
    expect(screen.getByText('E2E Member · Today · Cancelled')).toBeOnTheScreen();
    expect(requests()).toBe(0);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    mockInvoke.mockImplementationOnce(async () => {
      mockDb.rows = [{ ...A, refunded: true }, B];
      return okRefund(12);
    });
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({ action: 'refund', idempotencyKey: expect.any(String), visitId: String(A.visit_id), reason: 'Member left' });
    await advance(200);
    expect(screen.queryByRole('header', { name: 'Refund token 012?' })).toBeNull();
    expect(within(rowEl(A)).getByText('Refunded')).toBeOnTheScreen();
    expect(rowButtons(A)).toHaveLength(0);
    expect(within(rowEl(A)).queryByText(/Refund 1 credit/)).toBeNull();
    expect(toastShown('1 credit refunded for token 012.')).toBe(true);
    expect(vibrate).toHaveBeenCalledTimes(1);
    // The other row still offers its refund.
    expect(rowButtons(B)).toHaveLength(1);
    expect(requests()).toBe(1);
  });

  it('forbidden refund → access-changed screen + onAccessChanged; center_inactive → turned off; unauthorized → onAccessChanged', async () => {
    const A = ended(12);
    mockDb.rows = [A];
    const v1 = await mount();
    await press(rowButtons(A)[0]);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    mockInvoke.mockImplementationOnce(async () => refusal(403, 'forbidden'));
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expect(screen.getByText('You no longer have access to the queue at E2E Center')).toBeOnTheScreen();
    expect(onAccessChanged).toHaveBeenCalledWith('forbidden');
    await v1.unmount();

    onAccessChanged.mockClear();
    const v2 = await mount();
    await press(rowButtons(A)[0]);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    mockInvoke.mockImplementationOnce(async () => refusal(409, 'center_inactive'));
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expect(screen.getByText('E2E Center is turned off')).toBeOnTheScreen();
    await v2.unmount();

    onAccessChanged.mockClear();
    await mount();
    await press(rowButtons(A)[0]);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    mockInvoke.mockImplementationOnce(async () => refusal(401, 'unauthorized'));
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith('unauthorized');
    expect(vibrate).not.toHaveBeenCalled();
  });
});

describe('NotServedScreen — states (UX §5 States)', () => {
  it('empty / error / offline copy ("Connect to the internet to refund.")', async () => {
    // Loading, then empty.
    const d = deferred<ReadResult>();
    mockDb.next.push(() => d.promise);
    const v1 = await mount();
    expect(screen.getByText('Loading visits…')).toBeOnTheScreen();
    await act(async () => {
      d.resolve({ data: [], error: null });
    });
    await flush();
    expect(screen.queryByText('Loading visits…')).toBeNull();
    expect(screen.getByText('No unserved visits in the last 7 days.')).toBeOnTheScreen();
    await v1.unmount();

    // Error → copy + Try again → exactly one read.
    mockDb.reads = [];
    mockDb.next.push(() => Promise.resolve({ data: null, error: { message: 'read failed' } }));
    mockDb.rows = [ended(12)];
    const v2 = await mount();
    expect(screen.getByText("We couldn't load these visits.")).toBeOnTheScreen();
    expect(mockDb.reads).toHaveLength(1);
    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockDb.reads).toHaveLength(2);
    expect(screen.queryByText("We couldn't load these visits.")).toBeNull();
    expect(screen.getAllByTestId(/^not-served-row-/)).toHaveLength(1);
    await v2.unmount();

    // Offline: banner, refund buttons disabled with the reason; a press opens nothing.
    mockDb.reads = [];
    const A = ended(12);
    const B = ended(11);
    mockDb.rows = [A, B];
    await mount();
    await setNet(false);
    await screen.rerender(element(false));
    await flush();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    for (const r of [A, B]) {
      const btns = rowButtons(r);
      expect(btns).toHaveLength(1);
      expect(disabledOf(btns[0])).toBe(true);
    }
    expect(screen.getAllByText('Connect to the internet to refund.').length).toBeGreaterThanOrEqual(1);
    await press(rowButtons(A)[0]);
    await advance(200);
    expect(screen.queryByRole('header', { name: 'Refund token 012?' })).toBeNull();
    expect(requests()).toBe(0);
  });
});

describe('NotServedScreen — 320 dp × 200 % (UX-AC-26; spec §8; B8 app fault)', () => {
  // B8 (verifier, Maestro at 320 dp): a wrapping row (`flexDirection:'row', flexWrap:'wrap'`) put the Refund button
  // below its own row's bounds, under the next row, so taps landed on the wrong row. Spec §8: cards stack content
  // vertically at 320 dp × 200 %. The row (and the nearest node holding both the summary and the button) must be a
  // vertical stack, never a wrapping or horizontal row.
  it('refundable row stacks summary then Refund button vertically; button ≥ 48 dp, labels unchanged, token capped 1.5', async () => {
    jest.spyOn(Dimensions, 'get').mockImplementation((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(2);
    const A = ended(12, { member_name: 'E2E Member With A Rather Long Display Name For Wrapping' });
    const B = ended(11);
    mockDb.rows = [A, B];
    await mount();

    const row = rowEl(A) as unknown as HostNode;
    const rowStyle = flat(row);
    expect(rowStyle.flexWrap).not.toBe('wrap');
    expect(rowStyle.flexDirection ?? 'column').toBe('column');

    const btn = screen.getByRole('button', { name: 'Refund 1 credit, token 0 1 2' });
    expect(rowButtons(A)).toEqual([btn]);
    expect(textOf(btn)).toBe('Refund 1 credit…');
    expect(minH(btn)).toBeGreaterThanOrEqual(48);
    expect(ancestors(btn)).toContain(row);

    const summary = screen.getByLabelText(
      'Token 0 1 2, Today, E2E Member With A Rather Long Display Name For Wrapping, Cancelled.',
    ) as unknown as HostNode;
    expect(ancestors(summary)).toContain(row);
    const ord = orderOf(rootOf(row));
    expect(ord(summary)).toBeLessThan(ord(btn));

    // The nearest common container of summary and button stacks vertically too (no nested wrapping row).
    const lca = ancestors(btn).find((n) => ancestors(summary).includes(n));
    expect(lca).toBeDefined();
    const lcaStyle = flat(lca!);
    expect(lcaStyle.flexWrap).not.toBe('wrap');
    expect(lcaStyle.flexDirection ?? 'column').toBe('column');

    // Token never wraps (capped at 1.5); the name wraps.
    expect(within(rowEl(A)).getByText('012').props.maxFontSizeMultiplier).toBe(1.5);
    const name = within(rowEl(A)).getByText('E2E Member With A Rather Long Display Name For Wrapping');
    expect(name.props.numberOfLines ?? 0).toBe(0);
  });
});

describe('NotServedScreen — per-visit "Refunded" id for Maestro (B8; owner decision 5, 10 Dec 21:31)', () => {
  // B8 (verifier, android-e2e 48575465382 step 058): Maestro reads the Android accessibility tree, where the row View
  // (not important for accessibility) does not keep its children, so `childOf: not-served-row-<id>` can never match
  // "Refunded". Contract: the "Refunded" Text carries `testID="not-served-refunded-<visit_id>"` (its own text is exactly
  // "Refunded"), lies inside that visit's row in the RN tree, and the testID adds no accessibility props (TalkBack
  // output unchanged). Unrefunded and own rows carry no such id.
  const A11Y_PROPS = [
    'accessibilityLabel',
    'aria-label',
    'accessibilityRole',
    'role',
    'accessibilityHint',
    'accessibilityState',
    'accessibilityActions',
    'accessibilityLiveRegion',
    'importantForAccessibility',
    'accessibilityElementsHidden',
    'aria-hidden',
  ];
  const expectRefundedMarker = (r: Record<string, unknown>) => {
    const id = String(r.visit_id);
    const marker = screen.getByTestId(`not-served-refunded-${id}`) as unknown as HostNode;
    // Maestro matches `{ id, text }` on ONE Android node, so the id sits on the Text whose own text is "Refunded"
    // (a non-accessible View has no text of its own there).
    expect(marker.type).toBe('Text');
    expect(textOf(marker)).toBe('Refunded');
    expect(ancestors(marker)).toContain(rowEl(r) as unknown as HostNode);
    for (const p of A11Y_PROPS) expect([p, marker.props[p]]).toEqual([p, undefined]);
    // No extra accessible wrapper between the marker and its row.
    const row = rowEl(r) as unknown as HostNode;
    const between = ancestors(marker).slice(0, ancestors(marker).indexOf(row));
    for (const n of between) expect(n.props.accessible).not.toBe(true);
  };

  it('refunded row (from the read) has not-served-refunded-<id> inside its row; other rows have none', async () => {
    const A = ended(12);
    const B = ended(7, { service_day: '2026-12-09', end_reason: 'day_closed', refunded: true });
    const C = ended(5, { service_day: '2026-12-09', is_own: true, member_name: 'E2E Staff' });
    mockDb.rows = [A, B, C];
    await mount();
    expectRefundedMarker(B);
    expect(screen.queryByTestId(`not-served-refunded-${String(A.visit_id)}`)).toBeNull();
    expect(screen.queryByTestId(`not-served-refunded-${String(C.visit_id)}`)).toBeNull();
    expect(screen.queryAllByTestId(/^not-served-refunded-/)).toHaveLength(1);
  });

  it('a refund made here gives that row not-served-refunded-<id>; the other row still has none', async () => {
    const A = ended(12, { member_name: 'E2E Member' });
    const B = ended(11);
    mockDb.rows = [A, B];
    await mount();
    expect(screen.queryAllByTestId(/^not-served-refunded-/)).toHaveLength(0);
    await press(rowButtons(A)[0]);
    await advance(200);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    mockInvoke.mockImplementationOnce(async () => {
      mockDb.rows = [{ ...A, refunded: true }, B];
      return okRefund(12);
    });
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    await advance(200);
    expectRefundedMarker(A);
    expect(screen.queryByTestId(`not-served-refunded-${String(B.visit_id)}`)).toBeNull();
  });
});

describe('NotServedScreen — Back in a fixed header clear of the status bar (B8 app fault; android-e2e 48588658547 step 065)', () => {
  // B8 (verifier, Maestro at 320 dp): "Back" sat inside the list ScrollView with only the content padding (16) above it.
  // The app is edge-to-edge (status bar 0–24 dp), so after the flow's scroll Back was at [16,0][64,36] with its centre
  // under the status bar and `tapOn: "Back"` never reached it. Contract: Back lives in a fixed header OUTSIDE the
  // scrolling list (the host carrying `refreshControl`), and the space above it in that fixed part clears the status
  // bar: the sum of paddingTop/marginTop of Back's ancestors (plus Back's own marginTop) ≥ max(24, insets.top), with
  // insets from react-native-safe-area-context (provided here as top = 24, the emulator's status bar). A
  // `SafeAreaView` ancestor whose edges include "top" counts as insets.top. Touch target ≥ 48 dp, label "Back",
  // pressing calls onBack once. (Implementation-tolerant: fixed padding or safe-area insets both pass.)
  const STATUS_BAR_DP = 24;
  const INSETS = { top: STATUS_BAR_DP, bottom: 0, left: 0, right: 0 };
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);
  const topClearance = (back: HostNode): number => {
    let sum = num(flat(back).marginTop ?? flat(back).marginVertical ?? flat(back).margin);
    for (const n of ancestors(back)) {
      const st = flat(n);
      sum += num(st.paddingTop ?? st.paddingVertical ?? st.padding);
      sum += num(st.marginTop ?? st.marginVertical ?? st.margin);
      if (/SafeAreaView/.test(String(n.type))) {
        const edges = n.props.edges as unknown;
        const hasTop = edges == null || (Array.isArray(edges) ? edges.includes('top') : typeof edges === 'object' && (edges as { top?: unknown }).top !== 'off' && (edges as { top?: unknown }).top != null);
        if (hasTop) sum += INSETS.top;
      }
    }
    return sum;
  };
  const mountWithInsets = async () => {
    const { SafeAreaProvider } = jest.requireMock('react-native-safe-area-context') as {
      SafeAreaProvider: (p: { initialMetrics?: unknown; children?: unknown }) => ReactElement;
    };
    await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 320, height: 640 }, insets: INSETS }}>
        {element(true)}
      </SafeAreaProvider>,
    );
    await flush();
  };

  it('"Back" is not inside the list ScrollView (the refreshControl host); the list still has its refreshControl', async () => {
    mockDb.rows = [ended(12), ended(11)];
    await mountWithInsets();
    const back = screen.getByRole('button', { name: 'Back' }) as unknown as HostNode;
    const host = refreshHost();
    expect(host).not.toBeNull();
    expect((host!.props.refreshControl as ReactElement<{ accessibilityLabel?: string }>).props.accessibilityLabel).toBe('Refresh list');
    // Boolean form keeps the failure message short (no tree dump).
    expect({ backInsideList: ancestors(back).includes(host!) }).toEqual({ backInsideList: false });
    // The rows still scroll (they are inside the list).
    expect({ rowInsideList: ancestors(rowEl(mockDb.rows[0]!) as unknown as HostNode).includes(host!) }).toEqual({ rowInsideList: true });
  });

  it('the fixed space above "Back" clears the status bar: ≥ max(24, insets.top)', async () => {
    mockDb.rows = [ended(12)];
    await mountWithInsets();
    const back = screen.getByRole('button', { name: 'Back' }) as unknown as HostNode;
    expect(topClearance(back)).toBeGreaterThanOrEqual(Math.max(STATUS_BAR_DP, INSETS.top));
  });

  it('"Back" keeps a ≥ 48 dp target, its label and text, and pressing it calls onBack once', async () => {
    mockDb.rows = [ended(12)];
    await mountWithInsets();
    const backs = screen.getAllByRole('button', { name: 'Back' });
    expect(backs).toHaveLength(1);
    const back = backs[0]!;
    expect(minH(back)).toBeGreaterThanOrEqual(48);
    expect(textOf(back)).toBe('Back');
    await press(back);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

// 05 B9 (f) — designer ruling, 10 Dec (spec UX §5 `already_refunded`): a refund answered `already_refunded` keeps the
// sheet open with "This visit's credit was already refunded." focused (B7, unchanged), and the row behind switches AT
// ONCE (no read needed: the double's rows still say refunded:false) to "✓ Refunded" (`not-served-refunded-<id>`) with
// no "Refund 1 credit…" button; no success toast. Closing with "Keep as is" keeps "✓ Refunded".
describe('NotServedScreen — already_refunded marks the row Refunded (B9 f)', () => {
  const ALREADY = "This visit's credit was already refunded.";
  const focusedText = (): string[] => {
    const send = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    const set = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus');
    const textOfRef = (t: unknown): string => {
      const n = t as { props?: Record<string, unknown> } | null;
      if (!n || !n.props) return '';
      const out: string[] = [];
      const walk = (c: unknown) => {
        if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
        else if (Array.isArray(c)) c.forEach(walk);
        else if (c && typeof c === 'object' && 'props' in c) walk((c as { props: Record<string, unknown> }).props.children);
      };
      walk(n.props.children);
      return `${out.join(' ')} ${String(n.props.accessibilityLabel ?? '')}`;
    };
    return [
      ...send.mock.calls.filter(([, e]) => e === 'focus').map(([n]) => textOfRef(n)),
      ...set.mock.calls.map(([n]) => textOfRef(n)),
    ];
  };
  const noRefundToast = () => {
    expect(screen.queryByText(/1 credit refunded for token/)).toBeNull();
    expect(announced().filter((m) => /1 credit refunded for token/.test(m))).toEqual([]);
  };

  it('already_refunded → sheet line focused; row "✓ Refunded" + not-served-refunded-<id>, no Refund button, no toast; still Refunded after "Keep as is"', async () => {
    const A = ended(12, { member_name: 'E2E Member' });
    const B = ended(11);
    mockDb.rows = [A, B];
    await mount();
    await press(rowButtons(A)[0]);
    await advance(200);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    mockInvoke.mockImplementationOnce(async () => refusal(409, 'already_refunded'));
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    await advance(200);
    expect(requests()).toBe(1);

    // The sheet stays open with its line, focused.
    expect(screen.getByRole('header', { name: 'Refund token 012?' })).toBeOnTheScreen();
    expect(screen.getAllByText(ALREADY).length).toBeGreaterThanOrEqual(1);
    expect(focusedText().some((t) => t.includes(ALREADY))).toBe(true);

    // The row behind is Refunded at once.
    const id = String(A.visit_id);
    expect(screen.getByTestId(`not-served-refunded-${id}`)).toBeOnTheScreen();
    expect(within(rowEl(A)).getByText('Refunded')).toBeOnTheScreen();
    expect(within(rowEl(A)).getAllByText('✓', HIDDEN_OK).length).toBeGreaterThanOrEqual(1);
    expect(rowButtons(A)).toHaveLength(0);
    expect(within(rowEl(A)).queryByText(/Refund 1 credit/)).toBeNull();
    noRefundToast();
    expect(vibrate).not.toHaveBeenCalled();

    // Close with "Keep as is": the row stays Refunded; the other row still offers its refund.
    await press(screen.getByRole('button', { name: 'Keep as is' }));
    await advance(200);
    expect(screen.queryByRole('header', { name: 'Refund token 012?' })).toBeNull();
    expect(screen.getByTestId(`not-served-refunded-${id}`)).toBeOnTheScreen();
    expect(rowButtons(A)).toHaveLength(0);
    expect(rowButtons(B)).toHaveLength(1);
    noRefundToast();
    expect(requests()).toBe(1);
  });
});

// fix/05-bottom-inset (owner B9(g), Android 3-button navigation; #68 class): Not served is a full-height list in an
// edge-to-edge window (no tab bar below it), so when scrolled to the end the last row and its "Refund 1 credit" button
// sat under the system navigation bar. Contract (test-utils/bottomInset `bottomClearance`, dynamic
// `useSafeAreaInsets().bottom`): the last row keeps the list content's own bottom padding (ROW_BASE, measured before
// the fix) plus insets.bottom: inset 48 → ≥ ROW_BASE + 48; inset 0 → ≤ ROW_BASE.
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../../test-utils/bottomInset';
describe('NotServedScreen — list end above the Android navigation bar (owner B9(g), #68)', () => {
  const ROW_BASE = 32; // the list content paddingBottom before the fix
  const mountInset = async (bottom: number) => {
    mockDb.rows = [ended(12), ended(11)];
    await render(b9gWithInsets(element(true), bottom));
    await flush();
    return rowEl(mockDb.rows[1]!);
  };

  it('3-button navigation (insets.bottom = 48): the last row sits ≥ base + 48 above the bottom edge', async () => {
    const last = await mountInset(B9G_NAV);
    expect(b9gClearance(last, B9G_NAV)).toBeGreaterThanOrEqual(ROW_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design (≤ base)', async () => {
    const last = await mountInset(0);
    expect(b9gClearance(last, 0)).toBeLessThanOrEqual(ROW_BASE);
  });
});

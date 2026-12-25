// 05 B4b — `QueueScreen` (component, no route; architect ruling F2 (a), plan Deviation D-8; spec UX §0 6–9, §2a,
// §2b, §2e, §2f, §2g, §7, §8; AC-19a/AC-28 screen part; UX-AC-2, 7, 15, 16, 17 (screen part), 18, 19 (render), 22,
// 24 (screen focus), 26).
// Contract (tester, B4b; details the plan left open are marked [open→pinned]):
//   - `QueueScreen({ centerId, centerName, canChange, onChange, onMore, online, onAccessChanged })`, named export of
//     components/queue/QueueScreen.tsx, rendered directly (no route, no provider).
//   - "`staff_queue` double" = `lib/supabase` replaced by a fake client: `from('staff_queue')` answers the rows the
//     test sets, `from('platform_settings')` answers `{ staff_poll_interval_ms }`, `functions.invoke('queue-action')`
//     is a jest double (answers shaped like supabase-js: ok `{data}`, 4xx `FunctionsHttpError(Response)`, network
//     `FunctionsFetchError`). `lib/queue`, `useStaffQueue`, `usePollSettings`, `useQueueAction` and the B4a cards
//     are REAL, so "a read" = one `staff_queue` request and the interval is the normalised platform value.
//   - Focus: `useIsFocused()` from expo-router (double with a subscription, so a focus change re-renders the hook
//     even under React.memo). Online: NetInfo double (useOnline inside useStaffQueue) AND the `online` prop, both set
//     together by the tests (the parent passes the same value in B5).
//   - Polling (UX §0 7, spec "Polling contract"): one read on mount, one per `staff_poll_interval_ms` (2000; 5000;
//     999 / non-number / failed settings read → 2000), none while unfocused, backgrounded or offline (one read on
//     return), and exactly one read after each DEFINITE answer of this phone (ok, and every 4xx incl.
//     `state_changed`; tester A-10). Pull-to-refresh: the list's ScrollView `refreshControl` has accessibilityLabel
//     "Refresh queue" and its `onRefresh` makes exactly one read. A tab switch makes no read.
//   - FIFO: Tea tab = rows with tea queued/preparing/served by `tea_queued_at`; Shake tab = shake queued/preparing by
//     `shake_queued_at`, then the "Waiting for tea · n" section (h3; label "Waiting for tea, n visit(s)") with the
//     locked shakes by `tea_queued_at` (B4a `WaitingForTeaCard`). Badges: Tea = tea cards, Shake = shake cards
//     (waiting excluded); Shake tab label "Shake counter, n orders, w waiting for tea" (B4a `waitingCount`).
//     [11 B3 (E-16, ux §2b/§2f): the "Waiting for tea" section is retired; served teas with a locked shake are on the
//     Post-serve tab (`PostServeCard`), see the "11 B3 Post-serve tab" block.]
//   - Tab content heading (h2, role header): text "Tea queue" / "Shake queue", accessibilityLabel exactly
//     "Tea queue, 3 orders" / "Shake queue, 2 orders". Every mount opens Tea.
//   - Header: eyebrow "COUNTER", center name (role header), "Change" (label "Change center", only when canChange,
//     → onChange), "More" (label "More options", → onMore); header buttons ≥ 48 dp.
//   - Status line = B4a/WB1 `ConnectionStatusLine` copy ("Live · updated {t}", "Reconnecting… · last updated {t}",
//     "Couldn't update. Last updated {t}." + Try again, offline "Last updated {t}"); {t} = `formatClock(lastOkAt)`.
//   - New orders (visible tab only, not on the first load): ONE polite announcement per read through
//     `AccessibilityInfo.announceForAccessibility(WithOptions)`: "New tea order, token 0 1 5." / "2 new tea orders."
//     (shake likewise); focus never moves for background changes (another phone's update: no notice, no focus).
//   - Refusal for a card on the VISIBLE tab [open→pinned "at its place"]: the copy (spec §7, `errorCopy(…, {surface:
//     'queue'})`) renders at that card — in tree order after the card's primary button and before the next card — is
//     focused (focus-only: not in a live region, not announced, no notice). `not_found` → "Token 012 isn't in the
//     queue any more." and exactly one re-read; `rate_limited` → 02 copy; `visit_not_active`, `invalid_transition`,
//     `idempotency_conflict`, `invalid_request` → their §7 copy; `state_changed` → the B4a info line.
//   - Refusal for a card on the HIDDEN tab → the notice slot: "Token 012 on the tea counter: {copy}". Notice slot:
//     at most one notice (a newer replaces the older), polite (accessibilityLiveRegion "polite" on it or an
//     ancestor), never focused, between the status line and the tab heading in tree order, gone after 8 s or on the
//     next press of a queue control (the test presses a counter tab).
//   - A leaving card (tea `completed`, shake `served`) stays MOUNTED in its FIFO place for its 800 ms beat with
//     "✓ Tea done" / "✓ Served" even when the read after the answer has already dropped its row (B4a verifier note:
//     `onConfirmed` fires at the answer, before the beat); then it collapses and, because this phone's tap put
//     TalkBack focus on it, focus moves to the next card's summary (`sendAccessibilityEvent(node,'focus')` or
//     `setAccessibilityFocus`), else to the tab heading; nothing is announced.
//   - Tab switch keeps each tab's scroll position [open→pinned, no layout in jest]: after scrolling the tea list,
//     switching to Shake and back, EITHER the tea list is the same ScrollView host instance and Shake has its own
//     ScrollView host, OR the tea ScrollView's `contentOffset.y` is restored. The Maestro flow (B8) checks pixels.
//   - Offline (`online` false + NetInfo offline): "No connection" banner, list kept, pills greyed (`colors.muted`),
//     every primary and "⋯" disabled with "Connect to the internet to update orders." under each primary; no read
//     while offline; reconnect → one read without a tap; nothing is sent automatically.
//   - §2f: "Loading the queue…" before the first answer; first read fails → "We couldn't load the queue." (focused)
//     + "Try again" (one read); empty copy per tab; "No shakes to make yet." above the Waiting section.
//   - §2g: `forbidden` → full screen h1 "You no longer have access to the queue at {center}" + "Ask your center
//     admin if this is a mistake.", queue gone, focus on h1, `onAccessChanged('forbidden')` once at once;
//     `center_inactive` → h1 "{center} is turned off" + "Queue actions are paused while the center is turned off.
//     Ask your center admin." [open→pinned] with NO `onAccessChanged` call until its primary is pressed; on either
//     screen the primary is "Choose another center" (canChange → onChange) else "OK" (→ onAccessChanged(code)).
//     `unauthorized` / `pin_change_required` → `onAccessChanged(code)` once at once, no access screen. The component
//     never signs out (`supabase.auth.signOut`, `signOutLocal` never called).
//   - 320 dp × 200 % (UX-AC-26): the counter tab bar is outside the list's ScrollView and after it; if the bar (or a
//     wrapper below the shared parent) is absolutely positioned, a layout of the bar at height 130 makes the list's
//     `contentContainerStyle.paddingBottom` ≥ 130 (no bottom card covered); tokens `maxFontSizeMultiplier` 1.5;
//     names and headings have no `numberOfLines`; tab labels `maxFontSizeMultiplier` 1.3, tabs ≥ 64 dp, no fixed
//     height.
//   - TalkBack order (UX-AC-22) = tree order: banner → center name → Change → More → status line → (notice) → tab
//     heading → per card summary, primary, "More for token …" → (Shake: Waiting section) → tab bar.
type Answer = { data: unknown; error: unknown };
type ReadResult = { data: unknown; error: unknown };

const mockDb = {
  rows: [] as Record<string, unknown>[],
  /** One-shot answers for the next `staff_queue` reads (FIFO); default = the current rows. */
  next: [] as Array<() => Promise<ReadResult>>,
  queueReads: 0,
  settings: { staff_poll_interval_ms: 2000 } as unknown,
  settingsError: null as unknown,
  otherTables: [] as string[],
};
const mockInvoke = jest.fn<Promise<Answer>, [string, { body?: Record<string, unknown> } | undefined]>();
const mockAuthSignOut = jest.fn(async () => ({ error: null }));

jest.mock('../../lib/supabase', () => {
  const builder = (table: string) => {
    const run = (): Promise<{ data: unknown; error: unknown }> => {
      if (table === 'staff_queue') {
        mockDb.queueReads += 1;
        const once = mockDb.next.shift();
        if (once) return once();
        return Promise.resolve({ data: mockDb.rows.map((r) => ({ ...r })), error: null });
      }
      if (table === 'platform_settings') {
        return Promise.resolve(
          mockDb.settingsError ? { data: null, error: mockDb.settingsError } : { data: mockDb.settings, error: null },
        );
      }
      mockDb.otherTables.push(table);
      return Promise.resolve({ data: null, error: { message: `unexpected table ${table}` } });
    };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte']) {
      b[m] = () => b;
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
        throw new Error('QueueScreen calls no rpc');
      }),
      functions: { invoke: (name: string, opts?: { body?: Record<string, unknown> }) => mockInvoke(name, opts) },
      auth: { signOut: (...a: unknown[]) => mockAuthSignOut(...(a as [])) },
    },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
  };
});

const mockSignOutLocal = jest.fn(async () => undefined);
jest.mock('../../lib/auth', () => ({
  ...jest.requireActual('../../lib/auth'),
  signOutLocal: () => mockSignOutLocal(),
}));

const mockFocus = { current: true, listeners: new Set<(v: boolean) => void>() };
// 11 B2 (UX-AC-24, D-51; additive): route params a deep link could carry; the Queue must ignore them.
const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    useLocalSearchParams: () => mockParams.current,
    useGlobalSearchParams: () => mockParams.current,
    useIsFocused: () => {
      const [f, setF] = React.useState(mockFocus.current);
      React.useEffect(() => {
        const l = (v: boolean) => setF(v);
        mockFocus.listeners.add(l);
        return () => {
          mockFocus.listeners.delete(l);
        };
      }, []);
      return f;
    },
    useFocusEffect: (cb: () => void | (() => void)) => React.useEffect(cb, [cb]),
    useRouter: () => nav,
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

let mockUuidN = 0;
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  uuid: {
    v4: () => {
      mockUuidN += 1;
      return `55555555-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
    },
  },
}));

import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, Dimensions, PixelRatio, StyleSheet, Vibration } from 'react-native';
import { colors } from '../../lib/theme';
import { formatClock } from '../ConnectionStatusLine';
import { QueueScreen } from './QueueScreen';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const T0 = new Date('2026-12-10T05:00:00.000Z').getTime();
const MIN = 60_000;
const ago = (ms: number) => new Date(T0 - ms).toISOString();
const CENTER = '11111111-0000-4000-8000-000000000001';
const pad = (n: number) => String(n).padStart(12, '0');
const visitId = (t: number) => `22222222-0000-4000-8000-${pad(t)}`;
const teaId = (t: number) => `33333333-0000-4000-8000-${pad(t)}`;
const shakeId = (t: number) => `44444444-0000-4000-8000-${pad(t)}`;

const row = (token: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  visit_id: visitId(token),
  center_id: CENTER,
  service_day: '2026-12-10',
  token_no: token,
  visit_status: 'active',
  member_name: `E2E Member ${token}`,
  is_own: false,
  tea_order_id: teaId(token),
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Warm',
  surprise: false,
  tea_queued_at: ago(MIN),
  tea_state_changed_at: ago(MIN),
  shake_order_id: shakeId(token),
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: ago(MIN),
  refunded: false,
  ...over,
});

// Tea tab FIFO (tea_queued_at): 014 (6 min), 012 (4 min), 013 (2 min) — not token order.
// Shake tab FIFO (shake_queued_at): 021 (5 min), 020 (1 min); Waiting (locked, by tea_queued_at): 014, 012, 013.
// 11 A8 (E-16 compat): 012's open tea is this phone's (`tea_is_mine`), so it keeps a primary ("Mark ready"); 021's
// open shake belongs to another staff member, so it shows no primary (spec "11-A compatibility strings" gating).
const V12 = row(12, { tea_state: 'preparing', tea_queued_at: ago(4 * MIN), tea_is_mine: true });
const V13 = row(13, { tea_state: 'served', tea_queued_at: ago(2 * MIN) });
const V14 = row(14, { tea_state: 'queued', tea_queued_at: ago(6 * MIN) });
const V20 = row(20, { tea_state: 'completed', tea_queued_at: ago(20 * MIN), shake_state: 'queued', shake_queued_at: ago(1 * MIN) });
const V21 = row(21, {
  tea_state: 'completed',
  tea_queued_at: ago(25 * MIN),
  shake_state: 'preparing',
  shake_queued_at: ago(5 * MIN),
  shake_is_mine: false,
  shake_owner_name: 'E2E Staff B',
});
const FULL = [V20, V13, V21, V14, V12];

// ---------- answers (supabase-js shapes) ----------
const okAdvance = (token: number, kind: 'tea' | 'shake', state: string, over: Record<string, unknown> = {}): Answer => ({
  data: {
    ok: true,
    noop: false,
    orderId: kind === 'tea' ? teaId(token) : shakeId(token),
    kind,
    state,
    visitId: visitId(token),
    visitStatus: kind === 'shake' && state === 'served' ? 'completed' : 'active',
    tokenNo: token,
    teaState: kind === 'tea' ? state : 'completed',
    shakeState: kind === 'shake' ? state : state === 'completed' ? 'queued' : 'locked',
    ...over,
  },
  error: null,
});
const refusal = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({
  data: null,
  error: new FunctionsHttpError(
    new Response(JSON.stringify({ ok: false, code, ...extra }), { status, headers: { 'Content-Type': 'application/json' } }),
  ),
});
const network = (): Answer => ({ data: null, error: new FunctionsFetchError(new TypeError('Network request failed')) });

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const answerNext = (a: Answer) => mockInvoke.mockImplementationOnce(async () => a);
const holdNext = () => {
  const d = deferred<Answer>();
  mockInvoke.mockImplementationOnce(() => d.promise);
  return d;
};
const requests = () => mockInvoke.mock.calls.length;
const bodyOf = (n: number) => mockInvoke.mock.calls[n]![1]?.body;
const reads = () => mockDb.queueReads;
const failNextRead = () => mockDb.next.push(() => Promise.resolve({ data: null, error: { message: 'read failed' } }));
const holdNextRead = () => {
  const d = deferred<ReadResult>();
  mockDb.next.push(() => d.promise);
  return d;
};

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
const settle = async (d: Deferred<Answer>, a: Answer) => {
  await act(async () => {
    d.resolve(a);
  });
  await flush();
};

// ---------- tree helpers ----------
const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const size = (el: unknown, dim: 'Height' | 'Width') => {
  const st = flat(el);
  return Number(st[`min${dim}`] ?? st[dim.toLowerCase()] ?? 0);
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
/** Readable text of a node handed to a focus call (a ref instance: walk `props.children`), else its label. */
const nodeText = (t: unknown): string => {
  const n = t as { props?: Record<string, unknown> } | null;
  if (!n || !n.props) return '';
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === 'object' && 'props' in c) walk((c as { props: Record<string, unknown> }).props.children);
  };
  walk(n.props.children);
  const text = out.join(' ').replace(/\s+/g, ' ').trim();
  return text || String(n.props.accessibilityLabel ?? '');
};
const nodeLabel = (t: unknown): string => {
  const n = t as { props?: Record<string, unknown> } | null;
  return n?.props && typeof n.props.accessibilityLabel === 'string' ? n.props.accessibilityLabel : '';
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
const contains = (outer: unknown, inner: unknown) => ancestors(inner).includes(outer as HostNode);
const inLiveRegion = (el: unknown) =>
  [el as HostNode, ...ancestors(el)].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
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
const scrollHost = (el: unknown): HostNode | null => {
  let n = (el as HostNode).parent;
  while (n && n.type !== 'RCTScrollView') n = n.parent;
  return n;
};
const HIDDEN_OK = { includeHiddenElements: true } as const;

const card = (kind: 'tea' | 'shake', token: string) => screen.getByTestId(`queue-card-${kind}-${token}`);
const primary = (kind: 'tea' | 'shake', token: string) => screen.getByTestId(`queue-action-${kind}-${token}`);
const tab = (kind: 'tea' | 'shake' | 'postserve') => screen.getByTestId(`queue-tab-${kind}`);
const cardOrder = (kind: 'tea' | 'shake') => {
  const els = screen.queryAllByTestId(new RegExp(`^queue-card-${kind}-\\d+$`));
  const ord = orderOf(rootOf(els[0] ?? screen.getByTestId('queue-tab-tea')));
  return [...els].sort((a, b) => ord(a) - ord(b)).map((e) => String((e as unknown as HostNode).props.testID).slice(-3));
};

const ERROR_RETRY = "We couldn't confirm this change. Try again to check.";
const RATE = 'Too many changes in a short time. Wait a minute and try again.';
const OFFLINE_REASON = 'Connect to the internet to update orders.';

// ---------- spies ----------
let sendEvent: jest.SpyInstance;
let setFocus: jest.SpyInstance;
let say: jest.SpyInstance;
let sayOpts: jest.SpyInstance;
let vibrate: jest.SpyInstance;
const focusNodes = (): unknown[] => [
  ...sendEvent.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => n),
  ...setFocus.mock.calls.map(([n]) => n),
];
const focused = (): string[] => focusNodes().map((n) => `${nodeLabel(n)} | ${nodeText(n)}`);
const announced = (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m));

let appStateHandlers: Array<(s: string) => void> = [];
const setAppState = async (state: string) => {
  await act(async () => {
    appStateHandlers.forEach((h) => h(state));
  });
  await flush();
};
const setFocused = async (v: boolean) => {
  mockFocus.current = v;
  await act(async () => {
    mockFocus.listeners.forEach((l) => l(v));
  });
  await flush();
};
const setNet = async (online: boolean) => {
  mockNet.current = { isConnected: online, isInternetReachable: online };
  await act(async () => {
    mockNet.listeners.forEach((l) => l(mockNet.current));
  });
};

const onChange = jest.fn();
const onMore = jest.fn();
const onAccessChanged = jest.fn();

type Over = Partial<{ canChange: boolean; online: boolean; centerName: string }>;
const element = (over: Over = {}): ReactElement => (
  <QueueScreen
    centerId={CENTER}
    centerName={over.centerName ?? 'E2E Center'}
    canChange={over.canChange ?? false}
    onChange={onChange}
    onMore={onMore}
    online={over.online ?? true}
    onAccessChanged={onAccessChanged}
  />
);
const mount = async (over: Over = {}) => {
  await render(element(over));
  await flush();
};
/** Device offline: NetInfo double and the `online` prop together (the parent passes the same value). */
const goOffline = async (over: Over = {}) => {
  await setNet(false);
  await screen.rerender(element({ ...over, online: false }));
  await flush();
};
const goOnline = async (over: Over = {}) => {
  await setNet(true);
  await screen.rerender(element({ ...over, online: true }));
  await flush();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockDb.rows = [];
  mockDb.next = [];
  mockDb.queueReads = 0;
  mockDb.settings = { staff_poll_interval_ms: 2000 };
  mockDb.settingsError = null;
  mockDb.otherTables = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async () => {
    throw new Error('unexpected queue-action call');
  });
  mockUuidN = 0;
  mockFocus.current = true;
  mockFocus.listeners.clear();
  mockParams.current = {};
  mockNet.current = { isConnected: true, isInternetReachable: true };
  mockNet.listeners.clear();
  appStateHandlers = [];
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, h: (s: string) => void) => {
    if (type === 'change') appStateHandlers.push(h);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((x) => x !== h);
      },
    };
  }) as unknown as typeof AppState.addEventListener);
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  setFocus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  sayOpts = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('QueueScreen — lists, labels, privacy (UX-AC-2, 7 badges)', () => {
  // 11 B2 (E-16; ux §2b, §2c): default My queue. Tea tab = "Your token" (012, this phone's preparing tea) then "New"
  // (014; Start is held back because this phone holds 012: "Finish token 012 first"); 013 (tea served) is not on the
  // Tea tab any more (Post-serve). Shake tab (My queue) = New 020 only; 021 is another staff member's (All only).
  it('FIFO, exact labels, no `90000`/`+91`/balance on screen', async () => {
    // Decoy fields the view never returns: the screen must not render arbitrary row fields.
    mockDb.rows = FULL.map((r) => ({ ...r, phone_e164: `+9190000${String(r.token_no).padStart(5, '0')}`, balance: 7 }));
    await mount();
    expect(mockDb.otherTables).toEqual([]);

    // Tea tab first; "Your token" before "New"; one primary per card; exact pill + action.
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(cardOrder('tea')).toEqual(['012', '014']);
    const expected: Array<[string, string, string]> = [
      ['012', 'Preparing', 'Mark ready'],
      ['014', 'New', 'Finish token 012 first'],
    ];
    for (const [token, pill, action] of expected) {
      const c = card('tea', token);
      expect(within(c).getByText(pill)).toBeOnTheScreen();
      expect(textOf(primary('tea', token))).toBe(action);
      expect(within(c).getAllByTestId(/^queue-action-/)).toHaveLength(1);
      expect(within(c).getByText(`E2E Member ${Number(token)}`)).toBeOnTheScreen();
      expect(within(c).getByText('Ginger · Warm')).toBeOnTheScreen();
    }
    expect(primary('tea', '014')).toBeDisabled();
    expect(screen.queryByTestId('queue-card-tea-013')).toBeNull();
    expect(textOf(tab('tea'))).toBe('Tea · 2');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 2 tokens');
    // Shake badge (My queue) = New shakes + this phone's shake: 020 only; the Post-serve badge = 013.
    expect(textOf(tab('shake'))).toBe('Shake · 1');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 1 token'); // B9 N-4: singular at n = 1 (was /tokens?/)
    expect(textOf(tab('postserve'))).toBe('Post-serve · 1');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve, 1 tea waiting for Tea done'); // B9 N-4 (was /teas?/)
    const heading = screen.getByLabelText('Tea queue, 2 tokens');
    expect(heading.props.accessibilityRole).toBe('header');
    expect(textOf(heading)).toBe('Tea queue');

    // Shake tab (My queue): New 020 only, held back too (this phone holds tea 012: one open token across kinds).
    await press(tab('shake'));
    expect(tab('shake').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(cardOrder('shake')).toEqual(['020']);
    expect(screen.queryByTestId('queue-card-shake-021')).toBeNull();
    expect(textOf(primary('shake', '020'))).toBe('Finish token 012 first');
    expect(within(card('shake', '020')).getByText('New')).toBeOnTheScreen();
    expect(within(card('shake', '020')).getByText('Vanilla')).toBeOnTheScreen();
    const shakeHeading = screen.getByLabelText('Shake queue, 1 token');
    expect(shakeHeading.props.accessibilityRole).toBe('header');
    expect(textOf(shakeHeading)).toBe('Shake queue');
    // 11 B3 (E-16; ux §2b, §2f): the 05 "Waiting for tea" section is gone from the Shake tab; the served tea 013 is on
    // Post-serve (with its "Tea done"); 014 and 012 (tea not served yet) are on the Tea tab only, never on Post-serve.
    expect(screen.queryByText(/^Waiting for tea/)).toBeNull();
    expect(screen.queryAllByTestId(/^waiting-/)).toHaveLength(0);
    // Non-selected tab lists are hidden (B2, ux §2b): select Post-serve before checking its cards (B3 same-step fix).
    await press(tab('postserve'));
    expect(screen.queryAllByTestId(/^postserve-card-/)).toHaveLength(1);
    expect(screen.getByTestId('postserve-card-013')).toBeOnTheScreen();
    expect(screen.getByTestId('postserve-action-013')).toBeOnTheScreen();
    expect(screen.queryByTestId('postserve-card-014')).toBeNull();
    expect(screen.queryByTestId('postserve-card-012')).toBeNull();
    await press(tab('shake'));

    // All: 021 (another staff member's preparing shake) shows under "Being made", pill only.
    await press(screen.getByTestId('queue-filter-all'));
    expect(cardOrder('shake')).toEqual(['021', '020']);
    expect(screen.queryByTestId('queue-action-shake-021')).toBeNull();
    expect(within(card('shake', '021')).getByText('Preparing')).toBeOnTheScreen();

    // Privacy: no phone digits, no +91, no balance anywhere (text or accessibility labels), in either tab.
    const everything = (() => {
      const root = rootOf(tab('tea'));
      const parts: string[] = [textOf(root)];
      const walk = (n: HostNode | string) => {
        if (typeof n === 'string') return;
        if (typeof n.props.accessibilityLabel === 'string') parts.push(n.props.accessibilityLabel);
        n.children.forEach(walk);
      };
      walk(root);
      return parts.join(' \n ');
    })();
    expect(everything).not.toContain('90000');
    expect(everything).not.toContain('+91');
    expect(everything).not.toMatch(/balance/i);
  });
});

describe('QueueScreen — polling (AC-19a, AC-28, UX-AC-15)', () => {
  it('polls at the platform interval 2000: one read on mount, then one per 2000 ms', async () => {
    mockDb.rows = [V14];
    await mount();
    expect(reads()).toBe(1);
    await advance(1999);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2);
    await advance(2000);
    expect(reads()).toBe(3);
  });

  it('polls at the platform interval 5000 when the setting says 5000', async () => {
    mockDb.settings = { staff_poll_interval_ms: 5000 };
    mockDb.rows = [V14];
    await mount();
    expect(reads()).toBe(1);
    await advance(4999);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2);
    await advance(5000);
    expect(reads()).toBe(3);
  });

  it.each([
    ['999 (below 1000)', { staff_poll_interval_ms: 999 }, null],
    ['30001 (above 30000)', { staff_poll_interval_ms: 30001 }, null],
    ['a string', { staff_poll_interval_ms: '5000' }, null],
    ['no row', null, null],
    ['a failed settings read', null, { message: 'settings failed' }],
  ])('invalid setting → 2000 (%s)', async (_name, settings, error) => {
    mockDb.settings = settings;
    mockDb.settingsError = error;
    mockDb.rows = [V14];
    await mount();
    expect(reads()).toBe(1);
    await advance(1999);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2);
  });

  it('pause rules: no reads while the home route is unfocused or the app is backgrounded; one read on return', async () => {
    mockDb.rows = [V14];
    await mount();
    expect(reads()).toBe(1);

    // Not served pushed over the home route → unfocused.
    await setFocused(false);
    const before = reads();
    await advance(10 * 2000);
    expect(reads()).toBe(before);
    await setFocused(true);
    expect(reads()).toBe(before + 1);

    await setAppState('background');
    const bg = reads();
    await advance(10 * 2000);
    expect(reads()).toBe(bg);
    await setAppState('active');
    expect(reads()).toBe(bg + 1);
    // Polling resumes at the interval.
    await advance(2000);
    expect(reads()).toBe(bg + 2);
  });

  it('one read after each confirmed action (not waiting for the next poll)', async () => {
    mockDb.rows = [V14];
    await mount();
    await advance(100);
    expect(reads()).toBe(1);
    answerNext(okAdvance(14, 'tea', 'preparing'));
    mockDb.rows = [{ ...V14, tea_state: 'preparing' }];
    await press(primary('tea', '014'));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({ action: 'start', orderId: teaId(14), idempotencyKey: expect.any(String) });
    expect(reads()).toBe(2);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('status line copy: live time updates per read; one failure → Reconnecting; stale after 2 × interval → Couldn\'t update + Try again; list kept', async () => {
    mockDb.rows = [V14];
    await mount();
    expect(screen.getByText(`Live · updated ${formatClock(T0)}`)).toBeOnTheScreen();
    expect(screen.getByText('●', HIDDEN_OK)).toBeTruthy();

    await advance(60_000);
    const okAt = T0 + 60_000;
    expect(screen.getByText(`Live · updated ${formatClock(okAt)}`)).toBeOnTheScreen();

    // From now on every read fails.
    for (let i = 0; i < 20; i += 1) failNextRead();
    await advance(2000);
    expect(screen.getByText(`Reconnecting… · last updated ${formatClock(okAt)}`)).toBeOnTheScreen();
    await advance(2000);
    // now − lastOk = 4000 = 2 × interval → not yet stale
    expect(screen.getByText(`Reconnecting… · last updated ${formatClock(okAt)}`)).toBeOnTheScreen();
    await advance(2000);
    expect(screen.getByText(`Couldn't update. Last updated ${formatClock(okAt)}.`)).toBeOnTheScreen();
    // The list stays.
    expect(card('tea', '014')).toBeOnTheScreen();
    expect(textOf(primary('tea', '014'))).toBe('Start preparing');

    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(size(retry, 'Height')).toBeGreaterThanOrEqual(48);
    mockDb.next = [];
    const r = reads();
    await press(retry);
    expect(reads()).toBe(r + 1);
    expect(screen.getByText(`Live · updated ${formatClock(Date.now())}`)).toBeOnTheScreen();
  });
});

describe('QueueScreen — extra reads (AC-28; tester A-10)', () => {
  it('pull-to-refresh (label "Refresh queue") → exactly one read', async () => {
    mockDb.rows = [V14];
    await mount();
    await advance(100);
    const host = scrollHost(card('tea', '014'));
    expect(host).not.toBeNull();
    const rc = host!.props.refreshControl as ReactElement<{ accessibilityLabel?: string; onRefresh?: () => unknown }> | undefined;
    expect(rc).toBeDefined();
    expect(rc!.props.accessibilityLabel).toBe('Refresh queue');
    const r = reads();
    await act(async () => {
      await rc!.props.onRefresh!();
    });
    await flush();
    expect(reads()).toBe(r + 1);
  });

  // 11 B2 (E-16): one open token per person, so the three answers come from one card (014): Start, then Mark ready
  // twice (the 05 version pressed a second card, which now holds back while this phone holds 014).
  it('one read after each definite answer: ok, a 4xx refusal and state_changed; the answer is not repeated', async () => {
    mockDb.rows = [V14];
    await mount();
    await advance(100);

    let r = reads();
    answerNext(okAdvance(14, 'tea', 'preparing'));
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: true, tea_preparing_at: new Date(T0 + 100).toISOString() }];
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);

    await advance(900); // past the beat, still before the next poll (t = 1000)
    r = reads();
    expect(textOf(primary('tea', '014'))).toBe('Mark ready');
    answerNext(refusal(409, 'visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' }));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);

    await advance(2000);
    r = reads();
    answerNext(refusal(409, 'state_changed', { currentState: 'ready', tokenNo: 14, visitStatus: 'active' }));
    // 014 is still preparing in the rows; the press sends preparing → ready and the server says ready already.
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);
    expect(requests()).toBe(3);
  });
});

describe('QueueScreen — announcements and notices (UX-AC-15, UX-AC-24)', () => {
  it('new order announced once; background change never moves focus', async () => {
    mockDb.rows = [V14];
    await mount();
    // First load: nothing announced.
    expect(announced()).toEqual([]);

    const V15 = row(15, { tea_queued_at: new Date(T0 + 1000).toISOString() });
    mockDb.rows = [V14, V15];
    await advance(2000);
    // 11 B2 (E-16; ux §2h, §7 queue.announce): "order" → "token".
    expect(announced()).toEqual(['New tea token, 0 1 5.']);
    // New cards join at the bottom (FIFO).
    expect(cardOrder('tea')).toEqual(['014', '015']);
    await advance(4000);
    expect(announced()).toEqual(['New tea token, 0 1 5.']);

    const V16 = row(16, { tea_queued_at: new Date(T0 + 7000).toISOString() });
    const V17 = row(17, { tea_queued_at: new Date(T0 + 7500).toISOString() });
    mockDb.rows = [V14, V15, V16, V17];
    await advance(2000);
    expect(announced()).toEqual(['New tea token, 0 1 5.', '2 new tea tokens.']);

    // Another phone started 014 (11 B2, ux §2h): it leaves New in My queue; no notice, no announcement.
    const moved = { ...V14, tea_state: 'preparing', tea_is_mine: false, tea_owner_name: 'E2E Staff B', tea_preparing_at: new Date(T0 + 9000).toISOString() };
    mockDb.rows = [moved, V15, V16, V17];
    await advance(2000);
    expect(screen.queryByTestId('queue-card-tea-014')).toBeNull();
    expect(cardOrder('tea')).toEqual(['015', '016', '017']);
    expect(screen.queryByText(/ on the (tea|shake) counter: /)).toBeNull();
    expect(announced()).toHaveLength(2);

    // A new shake token while the Tea tab shows: not announced (visible tab only).
    mockDb.rows = [moved, V15, V16, V17, V20];
    await advance(2000);
    expect(announced()).toHaveLength(2);

    // On the Shake tab a new shake token is announced.
    await press(tab('shake'));
    const V22 = row(22, { tea_state: 'completed', shake_state: 'queued', shake_queued_at: new Date(T0 + 12_000).toISOString() });
    mockDb.rows = [moved, V15, V16, V17, V20, V22];
    await advance(2000);
    expect(announced()).toEqual(['New tea token, 0 1 5.', '2 new tea tokens.', 'New shake token, 0 2 2.']);

    // Background changes never moved focus; no vibration.
    expect(focusNodes()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('refusal for a card on the hidden tab → "Token 012 on the tea counter: {copy}" notice', async () => {
    mockDb.rows = [row(12, { tea_queued_at: ago(4 * MIN) }), V20];
    await mount();
    const held = holdNext();
    await press(primary('tea', '012'));
    await press(tab('shake'));
    await settle(held, refusal(429, 'rate_limited'));
    expect(screen.getByText(`Token 012 on the tea counter: ${RATE}`)).toBeOnTheScreen();
    expect(onAccessChanged).not.toHaveBeenCalled();
  });

  // 11 B2 (E-16): two tea cards can no longer both hold a request (only the first New card has Start, and one open
  // token per person), so the two notices come from the tea and the shake counter while Post-serve shows (both
  // counter tabs hidden). Same checks as 05: one slot, polite, not focused, order, 8 s, cleared by the next tap.
  it('notice slot: at most one, polite, not focused, between status line and heading, gone after 8 s or the next tap', async () => {
    mockDb.rows = [row(12, { tea_queued_at: ago(4 * MIN) }), row(13, { tea_queued_at: ago(2 * MIN) }), V20];
    await mount();
    const a = holdNext();
    await press(primary('tea', '012'));
    await press(tab('shake'));
    const b = holdNext();
    await press(primary('shake', '020'));
    expect(requests()).toBe(2);
    await press(tab('postserve'));

    await settle(a, refusal(429, 'rate_limited'));
    const first = screen.getByText(`Token 012 on the tea counter: ${RATE}`);
    expect(inLiveRegion(first)).toBe(true);

    // A newer notice replaces the older one: one slot.
    await settle(b, refusal(409, 'visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' }));
    expect(screen.queryByText(`Token 012 on the tea counter: ${RATE}`)).toBeNull();
    const notice = screen.getByText('Token 020 on the shake counter: This visit has already ended. Nothing was changed.');
    expect(screen.queryAllByText(/ on the (tea|shake) counter: /)).toHaveLength(1);
    expect(inLiveRegion(notice)).toBe(true);
    // Not focused.
    expect(focused().filter((t) => t.includes('counter:'))).toEqual([]);
    // Tree (TalkBack) order: status line → notice → tab heading.
    const ord = orderOf(rootOf(notice));
    expect(ord(screen.getByText(/^Live · updated /))).toBeLessThan(ord(notice));
    // 11 B2 (L-1 miss, owner default 23 Dec): the Post-serve tab label also starts "Post-serve, "; target the heading exactly.
    expect(ord(notice)).toBeLessThan(ord(screen.getByLabelText(/^Post-serve, \d+ teas?$/)));

    // Gone after 8 s.
    await advance(7999);
    expect(screen.queryByText(/ on the shake counter: /)).not.toBeNull();
    await advance(1);
    expect(screen.queryByText(/ on the shake counter: /)).toBeNull();

    // A notice from the shake counter while Tea shows, cleared by the next tap.
    await press(tab('shake'));
    const c = holdNext();
    await press(primary('shake', '020'));
    await press(tab('tea'));
    await settle(c, refusal(429, 'rate_limited'));
    expect(screen.getByText(`Token 020 on the shake counter: ${RATE}`)).toBeOnTheScreen();
    await press(tab('shake'));
    expect(screen.queryByText(/ on the (tea|shake) counter: /)).toBeNull();
  });
});

describe('QueueScreen — counter switch (UX-AC-7)', () => {
  it('tab switch keeps scroll position, causes no read; every mount opens Tea', async () => {
    mockDb.rows = FULL;
    await mount();
    await advance(100);
    const r = reads();

    const teaHost = scrollHost(card('tea', '014'));
    expect(teaHost).not.toBeNull();
    await fireEvent.scroll(teaHost as never, {
      nativeEvent: {
        contentOffset: { x: 0, y: 300 },
        contentSize: { width: 360, height: 2000 },
        layoutMeasurement: { width: 360, height: 600 },
      },
    });
    await flush();

    await press(tab('shake'));
    expect(reads()).toBe(r);
    expect(screen.queryByTestId('queue-card-tea-014')).toBeNull();
    // 11 B2 (E-16): 021 is another staff member's (All only); 020 is the Shake tab's New token in My queue.
    const shakeHost = scrollHost(card('shake', '020'));
    expect(shakeHost).not.toBeNull();

    await press(tab('tea'));
    expect(reads()).toBe(r);
    expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
    const teaHostAfter = scrollHost(card('tea', '014'));
    const sameList = teaHostAfter === teaHost && shakeHost !== teaHost;
    const offset = (teaHostAfter?.props.contentOffset ?? {}) as { y?: number };
    expect(sameList || offset.y === 300).toBe(true);

    // Every mount opens Tea (the last tab is memory only).
    await press(tab('shake'));
    await screen.unmount();
    await mount();
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(card('tea', '014')).toBeOnTheScreen();
  });
});

// 11 B2 (E-16; ux §2c "After Mark served is confirmed"): a served tea leaves the Tea tab (Post-serve), so the
// leaving tea card is this phone's ready tea after "Mark served" (05: a served tea after "Tea done").
describe('QueueScreen — leaving cards (UX §0 4, §0 9; B4a verifier note)', () => {
  it('a leaving card stays mounted in place for its 800 ms beat after the read already dropped its row', async () => {
    const A = row(12, { tea_state: 'ready', tea_queued_at: ago(4 * MIN), tea_is_mine: true, tea_preparing_at: ago(3 * MIN), tea_ready_at: ago(MIN) });
    const B = row(13, { tea_queued_at: ago(2 * MIN) });
    mockDb.rows = [A, B];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(okAdvance(12, 'tea', 'served'));
    // The read after the answer no longer lists 012 on the Tea tab (tea served → Post-serve).
    mockDb.rows = [{ ...A, tea_state: 'served', tea_is_mine: false, tea_served_at: new Date(T0 + 100).toISOString() }, B];
    await press(primary('tea', '012'));
    expect(reads()).toBe(r + 1);

    await advance(400);
    expect(card('tea', '012')).toBeOnTheScreen();
    expect(textOf(primary('tea', '012'))).toBe('✓ Served');
    const ord = orderOf(rootOf(card('tea', '012')));
    expect(ord(card('tea', '012'))).toBeLessThan(ord(card('tea', '013')));
    expect(cardOrder('tea')).toEqual(['012', '013']);

    await advance(400);
    expect(screen.queryByTestId('queue-card-tea-012')).toBeNull();
    expect(cardOrder('tea')).toEqual(['013']);

    // Shake served completes the visit: the read returns no row at all; the card still holds its beat.
    const S = row(20, { tea_state: 'completed', shake_state: 'ready', shake_queued_at: ago(MIN), shake_is_mine: true, shake_preparing_at: ago(50_000) });
    const S2 = row(21, { tea_state: 'completed', shake_state: 'queued', shake_queued_at: ago(30_000) });
    mockDb.rows = [B, S, S2];
    await advance(2000);
    await press(tab('shake'));
    expect(cardOrder('shake')).toEqual(['020', '021']);
    answerNext(okAdvance(20, 'shake', 'served'));
    mockDb.rows = [B, S2];
    const r2 = reads();
    await press(primary('shake', '020'));
    expect(reads()).toBe(r2 + 1);
    await advance(400);
    expect(card('shake', '020')).toBeOnTheScreen();
    expect(textOf(primary('shake', '020'))).toBe('✓ Served');
    expect(cardOrder('shake')).toEqual(['020', '021']);
    await advance(400);
    expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
    expect(cardOrder('shake')).toEqual(['021']);
  });

  it('collapsing the focused card → focus to the next card summary, else the tab heading; no announcement', async () => {
    const A = row(13, { tea_state: 'ready', tea_queued_at: ago(2 * MIN), tea_is_mine: true, tea_preparing_at: ago(MIN), tea_ready_at: ago(30_000) });
    const B = row(15, { tea_queued_at: ago(1 * MIN) });
    mockDb.rows = [A, B];
    await mount();
    await advance(100);
    answerNext(okAdvance(13, 'tea', 'served'));
    const servedA = { ...A, tea_state: 'served', tea_is_mine: false, tea_served_at: new Date(T0 + 100).toISOString() };
    mockDb.rows = [servedA, B];
    await press(primary('tea', '013'));
    await advance(800);
    expect(screen.queryByTestId('queue-card-tea-013')).toBeNull();
    const last = focusNodes().at(-1);
    expect(last).toBeDefined();
    expect(nodeLabel(last).startsWith('Token 0 1 5,') || nodeText(last).startsWith('015')).toBe(true);
    // Nothing announced (013 moved to Post-serve, a hidden tab).
    expect(announced()).toEqual([]);

    // The only card collapses → focus to the tab heading. 015 now starts (past any arming delay), then Ready, Served.
    await advance(200);
    sendEvent.mockClear();
    setFocus.mockClear();
    answerNext(okAdvance(15, 'tea', 'preparing'));
    mockDb.rows = [servedA, { ...B, tea_state: 'preparing', tea_is_mine: true, tea_preparing_at: new Date(Date.now()).toISOString() }];
    await press(primary('tea', '015'));
    await advance(800);
    answerNext(okAdvance(15, 'tea', 'ready'));
    mockDb.rows = [servedA, { ...B, tea_state: 'ready', tea_is_mine: true, tea_preparing_at: new Date(Date.now() - 800).toISOString(), tea_ready_at: new Date(Date.now()).toISOString() }];
    await press(primary('tea', '015'));
    await advance(800);
    sendEvent.mockClear();
    setFocus.mockClear();
    answerNext(okAdvance(15, 'tea', 'served'));
    mockDb.rows = [servedA, { ...B, tea_state: 'served', tea_is_mine: false, tea_served_at: new Date(Date.now()).toISOString() }];
    await press(primary('tea', '015'));
    await advance(800);
    expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
    const head = focusNodes().at(-1);
    expect(head).toBeDefined();
    expect(`${nodeLabel(head)} ${nodeText(head)}`).toMatch(/Tea queue/);
    expect(announced()).toEqual([]);
  });
});

describe('QueueScreen — header (UX §2a 2)', () => {
  it('"Change" only when canChange, label "Change center"; "More" → onMore; eyebrow and center name', async () => {
    mockDb.rows = [V14];
    await mount({ canChange: false });
    // 11 B2 (E-16; ux §2a 2): the eyebrow "COUNTER" is now the live clock line (T0 = Thu 10 Dec 2026, 10:30 am IST).
    expect(textOf(screen.getByTestId('queue-header-clock'))).toBe('COUNTER · Thu 10 Dec · 10:30 am');
    expect(screen.queryByText('COUNTER')).toBeNull();
    const name = screen.getByText('E2E Center');
    expect(name.props.accessibilityRole).toBe('header');
    expect(screen.queryByLabelText('Change center')).toBeNull();
    expect(screen.queryByText('Change')).toBeNull();
    const moreBtn = screen.getByLabelText('More options');
    expect(moreBtn.props.accessibilityRole).toBe('button');
    expect(textOf(moreBtn)).toBe('More');
    expect(size(moreBtn, 'Height')).toBeGreaterThanOrEqual(48);
    await press(moreBtn);
    expect(onMore).toHaveBeenCalledTimes(1);

    await screen.unmount();
    await mount({ canChange: true });
    const change = screen.getByLabelText('Change center');
    expect(change.props.accessibilityRole).toBe('button');
    expect(textOf(change)).toBe('Change');
    expect(size(change, 'Height')).toBeGreaterThanOrEqual(48);
    await press(change);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).not.toHaveBeenCalled();
  });
});

// 11 B2 (E-16; ux §2c New card table, §2l, UX-AC-19): only the first New card has a primary; 016 (in line) has none.
// The 05 fixture's served tea (Post-serve) and own preparing tea (which would hold Start back) are not on this tab.
describe('QueueScreen — offline (UX-AC-16)', () => {
  it('offline: banner, greyed pills, disabled + reason, resume without a tap, no auto-send', async () => {
    const N16 = row(16, { tea_queued_at: ago(1 * MIN) });
    mockDb.rows = [V14, N16];
    await mount();
    const okAt = T0;
    await goOffline();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByText(`Last updated ${formatClock(okAt)}`)).toBeOnTheScreen();
    // The list stays; the first card's "Start preparing" and every "⋯" disabled; the reason under the primary.
    expect(textOf(primary('tea', '014'))).toBe('Start preparing');
    expect(primary('tea', '014')).toBeDisabled();
    for (const t of ['014', '016']) expect(screen.getByTestId(`queue-more-tea-${t}`)).toBeDisabled();
    expect(screen.queryByTestId('queue-action-tea-016')).toBeNull();
    expect(within(card('tea', '014')).getByText(OFFLINE_REASON)).toBeOnTheScreen();
    const pill = within(card('tea', '014')).getByText('New');
    expect(flat(pill).color).toBe(colors.muted);
    await press(primary('tea', '014'));
    expect(requests()).toBe(0);

    const r = reads();
    await advance(10 * 2000);
    expect(reads()).toBe(r);

    // Reconnect: one read without a tap; nothing sent automatically.
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: true, tea_preparing_at: new Date(Date.now()).toISOString() }, N16];
    await goOnline();
    expect(reads()).toBe(r + 1);
    expect(requests()).toBe(0);
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.queryAllByText(OFFLINE_REASON)).toHaveLength(0);
    expect(within(card('tea', '014')).getByText('Preparing')).toBeOnTheScreen();
    expect(textOf(primary('tea', '014'))).toBe('Mark ready');
    expect(primary('tea', '014')).not.toBeDisabled();
  });
});

describe('QueueScreen — empty, loading, first-load error (UX-AC-18, §2f)', () => {
  // 11 B2 (E-16; ux §2g, §7 queue.empty): "orders" → "tokens"; the 05 "No shakes to make yet." line is replaced by the
  // My queue empty copy.
  it('empty Tea / Shake copy', async () => {
    mockDb.rows = [];
    await mount();
    expect(screen.getByText('No new tea tokens. New check-ins appear here.')).toBeOnTheScreen();
    await press(tab('shake'));
    expect(screen.getByText('No new shake tokens. A shake joins this queue when its tea is done.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Waiting for tea · /)).toBeNull();
    expect(screen.queryByText(/orders right now/)).toBeNull();
  });

  // 11 B3 (E-16; ux §2b, §2f): a tea not served yet (shake locked) is on the Tea tab only: the Shake tab shows its empty
  // copy and no "Waiting for tea" section; Post-serve shows its empty card.
  it('a visit whose tea is not served yet: Shake empty copy, no Waiting section, Post-serve empty ("No shakes to make yet." retired)', async () => {
    mockDb.rows = [V14];
    await mount();
    await press(tab('shake'));
    expect(screen.getByText('No new shake tokens. A shake joins this queue when its tea is done.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Waiting for tea/)).toBeNull();
    expect(screen.queryByText('No shakes to make yet.')).toBeNull();
    expect(screen.queryAllByTestId(/^waiting-/)).toHaveLength(0);
    await press(tab('postserve'));
    expect(screen.getByText('No teas waiting for Tea done. Members usually tap Done with tea themselves.')).toBeOnTheScreen();
    expect(screen.queryByTestId('postserve-card-014')).toBeNull();
  });

  it('loading copy, then first-load error copy + Try again (focus to the message) → one read', async () => {
    const first = holdNextRead();
    mockDb.rows = [V14];
    await render(element());
    await flush();
    expect(screen.getByText('Loading the queue…')).toBeOnTheScreen();
    await act(async () => {
      first.resolve({ data: null, error: { message: 'read failed' } });
    });
    await flush();
    expect(screen.getByText("We couldn't load the queue.")).toBeOnTheScreen();
    expect(screen.queryByText('Loading the queue…')).toBeNull();
    expect(focused().some((t) => t.includes("We couldn't load the queue."))).toBe(true);
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(size(retry, 'Height')).toBeGreaterThanOrEqual(48);
    const r = reads();
    await press(retry);
    expect(reads()).toBe(r + 1);
    expect(card('tea', '014')).toBeOnTheScreen();
    expect(screen.queryByText("We couldn't load the queue.")).toBeNull();
  });
});

describe('QueueScreen — access changed, center inactive, session (UX-AC-17, §2g)', () => {
  const pressAndAnswer = async (a: Answer) => {
    answerNext(a);
    await press(primary('tea', '014'));
  };

  it('forbidden → access-changed screen + onAccessChanged once, no sign-out; primary "OK" without canChange', async () => {
    mockDb.rows = [V14];
    await mount({ canChange: false });
    await pressAndAnswer(refusal(403, 'forbidden'));
    const h1 = screen.getByText('You no longer have access to the queue at E2E Center');
    expect(h1.props.accessibilityRole).toBe('header');
    expect(screen.getByText('Ask your center admin if this is a mistake.')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-card-tea-014')).toBeNull();
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith('forbidden');
    expect(focused().some((t) => t.includes('You no longer have access to the queue at E2E Center'))).toBe(true);
    expect(screen.queryByText('Choose another center')).toBeNull();
    await press(screen.getByRole('button', { name: 'OK' }));
    expect(onAccessChanged).toHaveBeenCalledTimes(2);
    expect(onAccessChanged).toHaveBeenLastCalledWith('forbidden');
    expect(onChange).not.toHaveBeenCalled();
    expect(mockAuthSignOut).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
  });

  it('forbidden with canChange → primary "Choose another center" → onChange', async () => {
    mockDb.rows = [V14];
    await mount({ canChange: true });
    await pressAndAnswer(refusal(403, 'forbidden'));
    expect(screen.getByText('You no longer have access to the queue at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    await press(screen.getByRole('button', { name: 'Choose another center' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(mockAuthSignOut).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
  });

  it('center_inactive → turned-off screen; "OK" → onAccessChanged("center_inactive"); canChange → "Choose another center"', async () => {
    mockDb.rows = [V14];
    await mount({ canChange: false });
    await pressAndAnswer(refusal(409, 'center_inactive'));
    const h1 = screen.getByText('E2E Center is turned off');
    expect(h1.props.accessibilityRole).toBe('header');
    expect(screen.getByText('Queue actions are paused while the center is turned off. Ask your center admin.')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-card-tea-014')).toBeNull();
    expect(focused().some((t) => t.includes('E2E Center is turned off'))).toBe(true);
    expect(onAccessChanged).not.toHaveBeenCalled();
    await press(screen.getByRole('button', { name: 'OK' }));
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith('center_inactive');

    await screen.unmount();
    onAccessChanged.mockClear();
    await mount({ canChange: true });
    await pressAndAnswer(refusal(409, 'center_inactive'));
    expect(screen.getByText('E2E Center is turned off')).toBeOnTheScreen();
    await press(screen.getByRole('button', { name: 'Choose another center' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(mockAuthSignOut).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
  });

  it.each([
    ['unauthorized', 401],
    ['pin_change_required', 403],
  ] as const)('%s → onAccessChanged(code) at once, no access screen, no sign-out', async (code, status) => {
    mockDb.rows = [V14];
    await mount({ canChange: true });
    await pressAndAnswer(refusal(status, code));
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith(code);
    expect(screen.queryByText(/You no longer have access/)).toBeNull();
    expect(screen.queryByText(/is turned off/)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(mockAuthSignOut).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
  });
});

// 11 B2 (E-16): the next card is 016, a later New token (05 used this phone's preparing 012, which would now hold
// 014's Start back: one open token per person).
describe('QueueScreen — refusal copy at its place (UX §7, UX-AC-19 render, UX-AC-24)', () => {
  const N16 = row(16, { tea_queued_at: ago(1 * MIN) });
  /** Copy at card 014's place: after its primary, before the next card (016); focused; not live; no notice. */
  const expectAtCardPlace = (copy: string) => {
    const el = screen.getByText(copy);
    const ord = orderOf(rootOf(el));
    expect(ord(el)).toBeGreaterThan(ord(primary('tea', '014')));
    expect(ord(el)).toBeLessThan(ord(card('tea', '016')));
    expect(inLiveRegion(el)).toBe(false);
    expect(focused().some((t) => t.includes(copy))).toBe(true);
    expect(announced()).toEqual([]);
    expect(screen.queryByText(/ on the (tea|shake) counter: /)).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
  };

  it('not_found → "Token 014 isn\'t in the queue any more." + one re-read; rate_limited → 02 copy', async () => {
    mockDb.rows = [V14, N16];
    await mount();
    await advance(100);
    let r = reads();
    answerNext(refusal(404, 'not_found'));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);
    expectAtCardPlace("Token 014 isn't in the queue any more.");

    await advance(2000);
    sendEvent.mockClear();
    setFocus.mockClear();
    r = reads();
    answerNext(refusal(429, 'rate_limited'));
    await press(primary('tea', '014'));
    expectAtCardPlace(RATE);
    expect(onAccessChanged).not.toHaveBeenCalled();
  });

  it.each([
    ['visit_not_active', 409, { visitStatus: 'cancelled', endReason: 'staff_cancelled' }, 'This visit has already ended. Nothing was changed.'],
    ['invalid_transition', 400, {}, ERROR_RETRY],
    ['idempotency_conflict', 409, {}, ERROR_RETRY],
    ['invalid_request', 400, {}, ERROR_RETRY],
  ] as const)('each 05 code renders its §7 copy at its place: %s', async (code, status, extra, copy) => {
    mockDb.rows = [V14, N16];
    await mount();
    answerNext(refusal(status, code, extra));
    await press(primary('tea', '014'));
    expectAtCardPlace(copy);
    expect(onAccessChanged).not.toHaveBeenCalled();
  });

  it('state_changed renders the card info line ("Already updated on another phone. Now: Preparing.")', async () => {
    mockDb.rows = [V14, N16];
    await mount();
    answerNext(refusal(409, 'state_changed', { currentState: 'preparing', tokenNo: 14, visitStatus: 'active' }));
    await press(primary('tea', '014'));
    const line = within(card('tea', '014')).getByText('Already updated on another phone. Now: Preparing.');
    expect(inLiveRegion(line)).toBe(false);
    // 11 A8 (E-16): another phone started 014, so it is not this phone's open token: no primary.
    expect(screen.queryByTestId('queue-action-tea-014')).toBeNull();
    expect(announced()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('no answer → the card line + Try again (same key and body)', async () => {
    mockDb.rows = [V14, N16];
    await mount();
    answerNext(network());
    await press(primary('tea', '014'));
    expect(within(card('tea', '014')).getByText(ERROR_RETRY)).toBeOnTheScreen();
    answerNext(okAdvance(14, 'tea', 'preparing'));
    await press(within(card('tea', '014')).getByRole('button', { name: 'Try again' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));
  });
});

describe('QueueScreen — 320 dp × 200 % (UX-AC-26)', () => {
  it('list above the fixed bar, bottom padding = bar height, token maxFontSizeMultiplier 1.5, names wrap', async () => {
    jest.spyOn(Dimensions, 'get').mockImplementation((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
    jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(2);
    const longName = 'E2E Member With A Rather Long Display Name For Wrapping';
    // 11 B2 (E-16): 013 (served) is on Post-serve now; the Tea tab shows 012 (Your token) and 014 (New).
    mockDb.rows = [{ ...V14, member_name: longName }, V12, V13];
    await mount();

    const host = scrollHost(card('tea', '014'));
    expect(host).not.toBeNull();
    const bar = screen.getByRole('tablist');
    expect(contains(host, bar)).toBe(false);
    const ord = orderOf(rootOf(bar));
    expect(ord(bar)).toBeGreaterThan(ord(host));

    // Bar overlaying the list (absolute) → the list's bottom padding follows the bar's measured height.
    const shared = ancestors(bar).find((n) => contains(n, host));
    const chain: HostNode[] = [];
    for (let n: HostNode | null = bar as unknown as HostNode; n && n !== shared; n = n.parent) chain.push(n);
    const absolute = chain.some((n) => flat(n).position === 'absolute');
    if (absolute) {
      const withLayout = chain.find((n) => typeof n.props.onLayout === 'function');
      expect(withLayout).toBeDefined();
      await act(async () => {
        (withLayout!.props.onLayout as (e: unknown) => void)({ nativeEvent: { layout: { x: 0, y: 510, width: 320, height: 130 } } });
      });
      await flush();
      const h = scrollHost(card('tea', '014'))!;
      const pb = Number((StyleSheet.flatten(h.props.contentContainerStyle as never) ?? {}).paddingBottom ?? 0);
      expect(pb).toBeGreaterThanOrEqual(130);
    }

    // Tabs grow (no fixed height), ≥ 64 dp, labels capped at 1.3.
    const tabText = { tea: 'Tea · 2', shake: 'Shake · 0', postserve: 'Post-serve · 1' } as const;
    for (const k of ['tea', 'shake', 'postserve'] as const) {
      expect(flat(tab(k)).height).toBeUndefined();
      expect(size(tab(k), 'Height')).toBeGreaterThanOrEqual(64);
      expect(within(tab(k)).getByText(tabText[k]).props.maxFontSizeMultiplier).toBe(1.3);
    }
    // Tokens never wrap (capped at 1.5); names and headings wrap.
    for (const t of ['014', '012']) {
      expect(within(card('tea', t)).getByText(t).props.maxFontSizeMultiplier).toBe(1.5);
    }
    const name = within(card('tea', '014')).getByText(longName);
    expect(name.props.numberOfLines ?? 0).toBe(0);
    expect(name.props.ellipsizeMode).toBeUndefined();
    expect(screen.getByLabelText('Tea queue, 2 tokens').props.numberOfLines ?? 0).toBe(0);
    expect(screen.getByText('E2E Center').props.numberOfLines ?? 0).toBe(0);
  });
});

// 11 B2 (E-16; ux §2a, UX-AC-20): + header clock before the center name, "Add guest" (07-B), the filter radiogroup
// "Show" (My queue checked) before the tab heading, section headings before their cards, three tabs.
describe('QueueScreen — TalkBack element order (UX-AC-22)', () => {
  it('banner → clock → center name → Add guest → Change → More → status → filter → heading → sections and cards → tab bar', async () => {
    mockDb.rows = FULL;
    await mount({ canChange: true });
    await goOffline({ canChange: true });

    const seq: unknown[] = [
      screen.getByText('No connection'),
      screen.getByTestId('queue-header-clock'),
      screen.getByRole('header', { name: 'E2E Center' }),
      screen.getByTestId('queue-add-guest'),
      screen.getByLabelText('Change center'),
      screen.getByLabelText('More options'),
      screen.getByText(`Last updated ${formatClock(T0)}`),
      screen.getByRole('radiogroup'),
      screen.getByLabelText('Tea queue, 2 tokens'),
      screen.getByRole('header', { name: 'Your token' }),
    ];
    const cardSeq = (t: string) => {
      const digits = t.split('').join(' ');
      seq.push(screen.getByLabelText(new RegExp(`^Token ${digits}, `)));
      seq.push(screen.getByTestId(`queue-action-tea-${t}`));
      seq.push(screen.getByLabelText(`More for token ${digits}`));
    };
    cardSeq('012');
    seq.push(screen.getByRole('header', { name: 'New, 1 token' }));
    cardSeq('014');
    seq.push(tab('tea'), tab('shake'), tab('postserve'));
    const ord = orderOf(rootOf(tab('tea')));
    const idx = seq.map((e) => ord(e));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(screen.getByRole('radiogroup').props.accessibilityLabel).toBe('Show');
    expect(screen.getByTestId('queue-filter-mine').props.accessibilityState?.checked).toBe(true);
    expect(primary('tea', '012').props.accessibilityLabel).toBe('Mark ready, token 0 1 2');
    // Glyphs are not read: the status/banner glyphs and pill glyphs are hidden from TalkBack.
    for (const g of screen.getAllByText(/^[○◐●!]$/, HIDDEN_OK)) {
      const hidden =
        (g as unknown as HostNode).props.importantForAccessibility === 'no' ||
        [g as unknown as HostNode, ...ancestors(g)].some((n) => n.props.importantForAccessibility === 'no-hide-descendants');
      expect(hidden).toBe(true);
    }
    expect(tab('tea').props.accessibilityRole).toBe('tab');
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));

    // Shake tab: filter → heading → New section → shake card → tab bar (11 B3: no Waiting section).
    await goOnline({ canChange: true });
    await press(tab('shake'));
    const o2 = orderOf(rootOf(tab('shake')));
    const shakeSeq = [
      screen.getByRole('radiogroup'),
      screen.getByLabelText('Shake queue, 1 token'),
      screen.getByRole('header', { name: 'New, 1 token' }),
      screen.getByLabelText(/^Token 0 2 0, /),
      tab('tea'),
    ].map((e) => o2(e));
    expect(shakeSeq.every((i) => i >= 0)).toBe(true);
    expect([...shakeSeq].sort((a, b) => a - b)).toEqual(shakeSeq);
    expect(screen.queryByText(/^Waiting for tea/)).toBeNull();

    // 11 B3 (ux §2f): Post-serve: heading → card summary → "Tea done" → "⋯" → tab bar; no filter.
    await press(tab('postserve'));
    const o3 = orderOf(rootOf(tab('postserve')));
    const postSeq = [
      screen.getByLabelText('Post-serve, 1 tea'),
      screen.getByLabelText(/^Token 0 1 3, E2E Member 13, tea served /),
      screen.getByTestId('postserve-action-013'),
      screen.getByTestId('postserve-more-013'),
      tab('tea'),
    ].map((e) => o3(e));
    expect(postSeq.every((i) => i >= 0)).toBe(true);
    expect([...postSeq].sort((a, b) => a - b)).toEqual(postSeq);
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});

// 05 B4b — designer ruling B4b (spec §2f, UX-AC-18): no counts before the first good read; no focus move on mount.
describe('QueueScreen — count-less until the first good read (designer ruling B4b, UX-AC-18)', () => {
  // 11 B2 (E-16): + the Post-serve tab ("Post-serve", no count); "orders" → "tokens"/"teas". The header clock line
  // ("COUNTER · {date} · {time}") is the one "·" text allowed before the first read.
  const expectCountLess = (kind: 'tea' | 'shake') => {
    expect(textOf(tab('tea'))).toBe('Tea');
    expect(textOf(tab('shake'))).toBe('Shake');
    expect(textOf(tab('postserve'))).toBe('Post-serve');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve');
    expect(screen.queryByText('Tea · 0')).toBeNull();
    expect(screen.queryByText('Shake · 0')).toBeNull();
    expect(screen.queryAllByText(/·/).filter((e) => !/^COUNTER · /.test(textOf(e)))).toHaveLength(0);
    expect(screen.queryAllByLabelText(/orders|tokens|teas/)).toHaveLength(0);
    // The filter shows and works before the first read (ux §2g).
    expect(screen.getByTestId('queue-filter-mine')).toBeOnTheScreen();
    const heading = screen.getByRole('header', { name: kind === 'tea' ? 'Tea queue' : 'Shake queue' });
    expect(textOf(heading)).toBe(kind === 'tea' ? 'Tea queue' : 'Shake queue');
  };

  it('first read held → count-less tabs and heading, tabs switch, no focus move; good read → counts, still no focus move', async () => {
    const first = holdNextRead();
    await render(element());
    await flush();
    expect(screen.getByText('Loading the queue…')).toBeOnTheScreen();
    expectCountLess('tea');
    expect(setFocus).not.toHaveBeenCalled();
    expect(focusNodes()).toEqual([]);

    await press(tab('shake'));
    expect(tab('shake').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expectCountLess('shake');
    await press(tab('tea'));
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expectCountLess('tea');

    await act(async () => {
      first.resolve({ data: FULL.map((r) => ({ ...r })), error: null });
    });
    await flush();
    expect(screen.queryByText('Loading the queue…')).toBeNull();
    expect(textOf(tab('tea'))).toBe('Tea · 2');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 2 tokens');
    expect(textOf(tab('shake'))).toBe('Shake · 1');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 1 token'); // B9 N-4: singular at n = 1 (was /tokens?/)
    expect(textOf(tab('postserve'))).toBe('Post-serve · 1');
    expect(screen.getByLabelText('Tea queue, 2 tokens')).toBeOnTheScreen();
    expect(setFocus).not.toHaveBeenCalled();
    expect(focusNodes()).toEqual([]);
  });

  it('failed first read → still count-less (tabs switch); the next good read brings the counts', async () => {
    mockDb.rows = FULL;
    const first = holdNextRead();
    await render(element());
    await flush();
    await act(async () => {
      first.resolve({ data: null, error: { message: 'read failed' } });
    });
    await flush();
    expect(screen.getByText("We couldn't load the queue.")).toBeOnTheScreen();
    expectCountLess('tea');
    await press(tab('shake'));
    expect(tab('shake').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expectCountLess('shake');
    await press(tab('tea'));

    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByText("We couldn't load the queue.")).toBeNull();
    expect(textOf(tab('tea'))).toBe('Tea · 2');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 2 tokens');
    expect(textOf(tab('shake'))).toBe('Shake · 1');
    expect(screen.getByLabelText('Tea queue, 2 tokens')).toBeOnTheScreen();
  });
});

// 05 B9 (i) — designer ruling, 10 Dec (#90 fix now in 05; spec UX §2a 2 top inset): the Queue is edge-to-edge (status
// bar 0–24 dp) and "More" is the only way to Not served and Sign out, so "Change center", "More options" and the
// offline "No connection" banner must sit below the status bar. Same contract as the B8 Not served "Back" case: the sum
// of paddingTop/marginTop of the element and all its ancestors (a `SafeAreaView` with a top edge counts insets.top)
// ≥ max(24, insets.top), with insets from react-native-safe-area-context (top = 24). Implementation-tolerant.
// Harness (B9, appended; hoisted by babel-jest): the library's own jest mock, as in NotServedScreen.test.tsx, so a
// `SafeAreaProvider` with given insets renders and `useSafeAreaInsets` works with or without a provider.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
describe('QueueScreen — header and offline banner clear of the status bar (B9 i, #90)', () => {
  const STATUS_BAR_DP = 24;
  const INSETS = { top: STATUS_BAR_DP, bottom: 0, left: 0, right: 0 };
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);
  const topClearance = (el: unknown): number => {
    const own = flat(el);
    let sum = num(own.paddingTop ?? own.paddingVertical ?? own.padding) + num(own.marginTop ?? own.marginVertical ?? own.margin);
    for (const n of ancestors(el)) {
      const st = flat(n);
      sum += num(st.paddingTop ?? st.paddingVertical ?? st.padding);
      sum += num(st.marginTop ?? st.marginVertical ?? st.margin);
      if (/SafeAreaView/.test(String(n.type))) {
        const edges = n.props.edges as unknown;
        const hasTop =
          edges == null ||
          (Array.isArray(edges)
            ? edges.includes('top')
            : typeof edges === 'object' && (edges as { top?: unknown }).top !== 'off' && (edges as { top?: unknown }).top != null);
        if (hasTop) sum += INSETS.top;
      }
    }
    return sum;
  };
  const withInsets = (over: Over = {}): ReactElement => {
    const { SafeAreaProvider } = jest.requireMock('react-native-safe-area-context') as {
      SafeAreaProvider: (p: { initialMetrics?: unknown; children?: unknown }) => ReactElement;
    };
    return (
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 320, height: 640 }, insets: INSETS }}>
        {element(over)}
      </SafeAreaProvider>
    );
  };
  const need = Math.max(STATUS_BAR_DP, INSETS.top);

  it('"Change center" and "More options" clear the status bar: ≥ max(24, insets.top)', async () => {
    mockDb.rows = [V14];
    await render(withInsets({ canChange: true }));
    await flush();
    expect(topClearance(screen.getByLabelText('Change center'))).toBeGreaterThanOrEqual(need);
    expect(topClearance(screen.getByLabelText('More options'))).toBeGreaterThanOrEqual(need);
  });

  it('offline: the "No connection" banner clears the status bar: ≥ max(24, insets.top)', async () => {
    mockDb.rows = [V14];
    await render(withInsets({ canChange: true }));
    await flush();
    await setNet(false);
    await screen.rerender(withInsets({ canChange: true, online: false }));
    await flush();
    expect(topClearance(screen.getByText('No connection'))).toBeGreaterThanOrEqual(need);
    expect(topClearance(screen.getByLabelText('More options'))).toBeGreaterThanOrEqual(need);
  });
});

// fix/05-bottom-inset (owner B9(g), real phone with Android 3-button navigation; #68 class): the app is edge-to-edge,
// and the counter tab bar ("Tea · n" / "Shake · n") was drawn under the system navigation bar, so the Shake tab could
// not be tapped and its label was unreadable. The CI emulator uses gesture navigation (bottom inset ≈ 0), so Maestro
// passed. Contract: each tab's pressable area lies fully above `useSafeAreaInsets().bottom` (react-native-safe-area-
// context; dynamic, because the nav bar is ~48 dp with buttons and 0 with gestures). Measured with
// `bottomClearance` (test-utils/bottomInset): the tab's own marginBottom + paddingBottom/marginBottom of every
// ancestor up to the render root (a `SafeAreaView` with a bottom edge counts insets.bottom); the tab's OWN padding
// does not count (an inset inside the tab would put its touch area under the nav bar). The padding must live in
// QueueScreen or CounterTabBar (not only in the route), because the screen is rendered here without the route.
// Inset 48 → clearance ≥ 48; inset 0 → no gap beyond today's design (≤ TAB_BASE, the value measured before the fix).
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../../test-utils/bottomInset';
describe('QueueScreen — counter tab bar above the Android navigation bar (owner B9(g), #68)', () => {
  const TAB_BASE = 0; // bottom clearance of the tabs before the fix (nothing below the bar)
  const mountInset = async (bottom: number) => {
    mockDb.rows = FULL;
    await render(b9gWithInsets(element(), bottom));
    await flush();
  };

  it('3-button navigation (insets.bottom = 48): both tabs sit fully above the nav bar, and Shake still selects', async () => {
    await mountInset(B9G_NAV);
    for (const kind of ['tea', 'shake', 'postserve'] as const) {
      expect(b9gClearance(tab(kind), B9G_NAV)).toBeGreaterThanOrEqual(B9G_NAV);
      // The tab keeps its own design (≥ 64 dp, 8 dp vertical padding): the inset is not added inside the touch area.
      expect(size(tab(kind), 'Height')).toBeGreaterThanOrEqual(64);
      expect(Number(flat(tab(kind)).paddingBottom ?? flat(tab(kind)).paddingVertical ?? flat(tab(kind)).padding ?? 0)).toBeLessThanOrEqual(8);
    }
    await press(tab('shake'));
    expect(tab('shake').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
  });

  it('gesture navigation (insets.bottom = 0): no extra gap below the tab bar', async () => {
    await mountInset(0);
    for (const kind of ['tea', 'shake', 'postserve'] as const) {
      expect(b9gClearance(tab(kind), 0)).toBeLessThanOrEqual(TAB_BASE);
    }
  });

  it('the clearance follows the inset (dynamic, not a fixed number): 48 → +48 over 0', async () => {
    await mountInset(B9G_NAV);
    const with48 = b9gClearance(tab('shake'), B9G_NAV);
    await screen.rerender(b9gWithInsets(element(), 0));
    await flush();
    const with0 = b9gClearance(tab('shake'), 0);
    expect(with48 - with0).toBeGreaterThanOrEqual(B9G_NAV);
  });
});

// ---------------------------------------------------------------------------------------------
// 07-B B9 append — "Add guest" in the Queue header and the `GuestVisitSheet` host (spec-07b UX §B1, §B2.5, §B4;
// UX-AC-B1, B5 (Queue half), B7 (notice), B8 (access), B20 (header); T-B4; D-29 amended, D-51; plan-07b B9).
// Contract (tester, B9): the header reads `[center] [Add guest] [Change] [More]` ("Change" only with canChange);
// "Add guest" = `HeaderButton` with testID `queue-add-guest`, role button, label "Add guest visit", text "Add guest",
// ≥ 48 × 48, always enabled while the workspace shows (loading, failed, stale, offline); a press clears the notice
// and mounts the sheet (`guest-sheet`). The sheet gets `centerId` = the Queue's prop. Leaving the result → the sheet
// unmounts, focus goes back to "Add guest", the toast "Guest token 015 added." shows (polite), the Queue reads once at
// once, and this phone never announces "New tea order, token 0 1 5." for its own guest (the `ownGuests` set, filled
// from the sheet's `onCreated` at the 200 — designer ruling 15 Dec, §B2.5 — so also for polls while the result still
// shows), while another new visit in the same read is still announced. Closing on no answer → the notice "We couldn't confirm the
// last guest visit. Check the Tea queue for a new guest token before adding it again."; a re-opened sheet sends a
// new key. Access codes from the sheet take the existing §2g paths. Existing cases above are unchanged: this block
// adds one hoisted `lib/menu` double (the existing `lib/supabase` double refuses `menu_items`; no case above reads a
// menu) and its own cases.
// ---------------------------------------------------------------------------------------------
const mockFetchMenu = jest.fn<Promise<unknown[]>, [string]>();
jest.mock('../../lib/menu', () => ({ fetchMenu: (centerId: string) => mockFetchMenu(centerId) }));

describe('QueueScreen — 07-B Add guest', () => {
  const B9_MENU = [
    { id: '66666666-0000-4000-8000-000000000001', kind: 'tea_flavor', code: 'ginger', label: 'Ginger' },
    { id: '66666666-0000-4000-8000-000000000002', kind: 'tea_flavor', code: 'lemon', label: 'Lemon' },
    { id: '66666666-0000-4000-8000-000000000011', kind: 'tea_temperature', code: 'hot', label: 'Hot' },
    { id: '66666666-0000-4000-8000-000000000012', kind: 'tea_temperature', code: 'cold', label: 'Cold' },
    { id: '66666666-0000-4000-8000-000000000021', kind: 'shake', code: 'vanilla', label: 'Vanilla' },
    { id: '66666666-0000-4000-8000-000000000022', kind: 'shake', code: 'mango', label: 'Mango' },
  ];
  const G15 = row(15, { visit_kind: 'guest', member_name: null, tea_queued_at: new Date(T0 + 1000).toISOString() });
  const V16 = row(16, { visit_kind: 'member', tea_queued_at: new Date(T0 + 1500).toISOString() });
  const NOTICE_UNCONFIRMED =
    "We couldn't confirm the last guest visit. Check the Tea queue for a new guest token before adding it again.";
  const okGuest = (): Answer => ({
    data: {
      ok: true,
      visitId: visitId(15),
      centerId: CENTER,
      tokenNo: 15,
      serviceDay: '2026-12-10',
      acceptedAt: new Date(T0).toISOString(),
      tea: { orderId: teaId(15), state: 'queued', flavorId: B9_MENU[0]!.id, label: 'Ginger', temperatureLabel: 'Hot', surprise: false },
      shake: { orderId: shakeId(15), state: 'locked', shakeId: B9_MENU[4]!.id, label: 'Vanilla' },
    },
    error: null,
  });
  const addGuest = () => screen.getByTestId('queue-add-guest');
  const guestModal = () => ancestors(screen.getByTestId('guest-sheet')).find((n) => n.type === 'Modal') ?? null;
  const inGuestSheet = (els: unknown[]) => els.find((e) => ancestors(e).find((n) => n.type === 'Modal') === guestModal());
  const isDisabled = (el: unknown) =>
    Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean } | undefined)?.disabled) ||
    Boolean((el as HostNode).props.disabled);
  const chooseDrinks = async () => {
    for (const name of ['Ginger', 'Hot', 'Vanilla']) await press(screen.getByRole('radio', { name }));
  };
  const openSheet = async () => {
    await press(addGuest());
    await flush();
    expect(screen.getByTestId('guest-sheet')).toBeOnTheScreen();
  };
  const closeSheetBy = async (how: 'Done' | 'Close' | 'back' | 'scrim' | 'Cancel') => {
    if (how === 'Done') await press(screen.getByTestId('guest-done'));
    else if (how === 'Cancel') await press(screen.getByRole('button', { name: 'Cancel' }));
    else if (how === 'Close') await press(inGuestSheet(screen.getAllByRole('button', { name: 'Close' })));
    else if (how === 'scrim') await press(inGuestSheet(screen.getAllByTestId('bottom-sheet-scrim')));
    else {
      const m = guestModal();
      expect(m).not.toBeNull();
      await act(async () => {
        (m!.props.onRequestClose as () => void)();
      });
      await flush();
    }
    await flush();
  };
  /** Lowest common host ancestor of the given nodes. */
  const commonAncestor = (els: unknown[]): HostNode => {
    const chains = els.map((e) => [e as HostNode, ...ancestors(e)]);
    const found = chains[0]!.find((n) => chains.every((c) => c.includes(n)));
    expect(found).toBeDefined();
    return found!;
  };

  beforeEach(() => {
    mockFetchMenu.mockReset();
    mockFetchMenu.mockImplementation(async () => B9_MENU.map((m) => ({ ...m })));
  });

  it('UX-AC-B1 header order, one center / two centers', async () => {
    mockDb.rows = [V14];
    await mount({ canChange: false });
    const name = screen.getByRole('header', { name: 'E2E Center' });
    const add = addGuest();
    const more = screen.getByLabelText('More options');
    expect(add.props.accessibilityRole).toBe('button');
    expect(add.props.accessibilityLabel).toBe('Add guest visit');
    expect(textOf(add)).toBe('Add guest');
    expect(size(add, 'Height')).toBeGreaterThanOrEqual(48);
    expect(size(add, 'Width')).toBeGreaterThanOrEqual(48);
    let ord = orderOf(rootOf(add));
    expect([ord(name), ord(add), ord(more)]).toEqual([...[ord(name), ord(add), ord(more)]].sort((a, b) => a - b));
    expect(ord(name)).toBeGreaterThanOrEqual(0);
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    expect(mockFetchMenu).not.toHaveBeenCalled();

    await screen.unmount();
    await mount({ canChange: true });
    const seq = [
      screen.getByRole('header', { name: 'E2E Center' }),
      addGuest(),
      screen.getByLabelText('Change center'),
      screen.getByLabelText('More options'),
    ];
    ord = orderOf(rootOf(seq[1]));
    const idx = seq.map((e) => ord(e));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it('UX-AC-B1 enabled while loading, failed, stale, offline: each press opens the sheet for the Queue\'s center', async () => {
    // Loading: the first read is held.
    holdNextRead();
    await mount();
    expect(screen.getByText('Loading the queue…')).toBeOnTheScreen();
    expect(isDisabled(addGuest())).toBe(false);
    await openSheet();
    expect(mockFetchMenu).toHaveBeenLastCalledWith(CENTER);
    await closeSheetBy('Cancel');
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    await screen.unmount();

    // Failed first read.
    failNextRead();
    await mount();
    expect(screen.getByText("We couldn't load the queue.")).toBeOnTheScreen();
    expect(isDisabled(addGuest())).toBe(false);
    await openSheet();
    await closeSheetBy('Cancel');
    await screen.unmount();

    // Stale: every read fails after a good one.
    mockDb.rows = [V14];
    await mount();
    for (let i = 0; i < 20; i += 1) failNextRead();
    await advance(6000);
    expect(screen.getByText(/^Couldn't update\. Last updated /)).toBeOnTheScreen();
    expect(isDisabled(addGuest())).toBe(false);
    await openSheet();
    await closeSheetBy('Cancel');
    await screen.unmount();

    // Offline.
    mockDb.next = [];
    await mount();
    await goOffline();
    expect(isDisabled(addGuest())).toBe(false);
    await openSheet();
    expect(screen.getByText('Connect to the internet to add a guest.')).toBeOnTheScreen();
    expect(requests()).toBe(0);
  });

  it.each(['Done', 'Close', 'back', 'scrim'] as const)(
    'UX-AC-B5 %s → sheet gone, focus to "Add guest", toast, one read, no self-announcement while another new visit is announced',
    async (how) => {
      mockDb.rows = [V14];
      await mount();
      await openSheet();
      await chooseDrinks();
      answerNext(okGuest());
      await press(screen.getByTestId('guest-submit'));
      expect(screen.getByTestId('guest-token')).toBeOnTheScreen();
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toEqual(expect.objectContaining({ action: 'guest', centerId: CENTER }));

      // The read after the close lists this phone's guest (015) and another phone's new visit (016).
      mockDb.rows = [V14, G15, V16];
      say.mockClear();
      sayOpts.mockClear();
      sendEvent.mockClear();
      setFocus.mockClear();
      const r = reads();
      await closeSheetBy(how);
      await flush();
      expect(screen.queryByTestId('guest-sheet')).toBeNull();
      expect(reads()).toBe(r + 1);
      const toast = screen.getByText('Guest token 015 added.');
      expect(inLiveRegion(toast)).toBe(true);
      expect(announced()).toEqual(['New tea token, 0 1 6.']);
      await advance(500);
      expect(focusNodes().some((n) => nodeLabel(n) === 'Add guest visit')).toBe(true);
      expect(cardOrder('tea')).toEqual(['014', '015', '016']);

      // Later polls never announce 015 either.
      await advance(4000);
      expect(announced().some((m) => /0 1 5/.test(m))).toBe(false);
      expect(onAccessChanged).not.toHaveBeenCalled();
    },
  );

  it('UX-AC-B5 poll during the result: no self-announcement before Done (suppression from the 200, §B2.5 ruling)', async () => {
    mockDb.rows = [V14];
    await mount();
    await openSheet();
    await chooseDrinks();
    answerNext(okGuest());
    await press(screen.getByTestId('guest-submit'));
    expect(screen.getByTestId('guest-token')).toBeOnTheScreen();

    // While the result shows, a regular poll returns this phone's guest (015) and another phone's new visit (016).
    mockDb.rows = [V14, G15, V16];
    say.mockClear();
    sayOpts.mockClear();
    const r = reads();
    await advance(2000);
    expect(reads()).toBeGreaterThan(r);
    expect(screen.getByTestId('guest-token')).toBeOnTheScreen();
    expect(announced()).toEqual(['New tea token, 0 1 6.']);
    expect(screen.queryByText('Guest token 015 added.')).toBeNull();

    // Done: toast, one read, focus back to "Add guest"; still never "0 1 5".
    sendEvent.mockClear();
    setFocus.mockClear();
    const r2 = reads();
    await closeSheetBy('Done');
    await flush();
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    expect(reads()).toBe(r2 + 1);
    expect(inLiveRegion(screen.getByText('Guest token 015 added.'))).toBe(true);
    await advance(500);
    expect(focusNodes().some((n) => nodeLabel(n) === 'Add guest visit')).toBe(true);
    await advance(4000);
    expect(announced()).toEqual(['New tea token, 0 1 6.']);
    expect(announced().some((m) => /0 1 5/.test(m))).toBe(false);
  });

  it('UX-AC-B7 Queue notice after an unconfirmed close; a re-opened sheet clears it and sends a new key', async () => {
    mockDb.rows = [V14];
    await mount();
    await openSheet();
    await chooseDrinks();
    answerNext(network());
    await press(screen.getByTestId('guest-submit'));
    expect(screen.getByText("We couldn't confirm the guest visit. Try again to check.")).toBeOnTheScreen();
    sendEvent.mockClear();
    setFocus.mockClear();
    await closeSheetBy('Cancel');
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    const notice = screen.getByText(NOTICE_UNCONFIRMED);
    expect(inLiveRegion(notice)).toBe(true);
    expect(requests()).toBe(1);
    await advance(500);
    expect(focusNodes().some((n) => nodeLabel(n) === 'Add guest visit')).toBe(true);
    expect(focusNodes().some((n) => nodeText(n).includes(NOTICE_UNCONFIRMED))).toBe(false);

    await openSheet();
    expect(screen.queryByText(NOTICE_UNCONFIRMED)).toBeNull();
    await chooseDrinks();
    answerNext(okGuest());
    await press(screen.getByTestId('guest-submit'));
    expect(requests()).toBe(2);
    expect((bodyOf(1) as Record<string, unknown>).idempotencyKey).not.toBe((bodyOf(0) as Record<string, unknown>).idempotencyKey);
  });

  it('UX-AC-B8 forbidden / center_inactive from the sheet → the §2g access screens, no "Add guest" there (UX-AC-B1)', async () => {
    mockDb.rows = [V14];
    await mount();
    await openSheet();
    await chooseDrinks();
    answerNext(refusal(403, 'forbidden'));
    await press(screen.getByTestId('guest-submit'));
    await flush();
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    expect(screen.getByText('You no longer have access to the queue at E2E Center')).toBeOnTheScreen();
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith('forbidden');
    expect(screen.queryByTestId('queue-add-guest')).toBeNull();
    expect(screen.queryByText('Add guest')).toBeNull();
    await screen.unmount();

    onAccessChanged.mockClear();
    await mount();
    await openSheet();
    await chooseDrinks();
    answerNext(refusal(409, 'center_inactive'));
    await press(screen.getByTestId('guest-submit'));
    await flush();
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    expect(screen.getByText('E2E Center is turned off')).toBeOnTheScreen();
    expect(onAccessChanged).not.toHaveBeenCalled();
    expect(screen.queryByTestId('queue-add-guest')).toBeNull();
    expect(mockAuthSignOut).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
  });

  it.each([
    ['unauthorized', 401],
    ['pin_change_required', 403],
  ] as const)('UX-AC-B8 %s from the sheet → onAccessChanged(code) once, the sheet closes, nothing else shows', async (code, status) => {
    mockDb.rows = [V14];
    await mount();
    await openSheet();
    await chooseDrinks();
    answerNext(refusal(status, code));
    await press(screen.getByTestId('guest-submit'));
    await flush();
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith(code);
    expect(screen.queryByTestId('guest-sheet')).toBeNull();
    expect(screen.queryByText(/You no longer have access|is turned off/)).toBeNull();
    expect(screen.queryByText("We couldn't add the guest visit. Try again.")).toBeNull();
    expect(mockAuthSignOut).not.toHaveBeenCalled();
    expect(mockSignOutLocal).not.toHaveBeenCalled();
  });

  it('UX-AC-B20 header flexWrap, no numberOfLines on the three header labels', async () => {
    mockDb.rows = [V14];
    await mount({ canChange: true });
    const add = addGuest();
    const change = screen.getByLabelText('Change center');
    const more = screen.getByLabelText('More options');
    const row = commonAncestor([screen.getByRole('header', { name: 'E2E Center' }), add, change, more]);
    expect(flat(row).flexWrap).toBe('wrap');
    for (const btn of [add, change, more]) {
      const texts = within(btn).getAllByText(/.+/);
      expect(texts.length).toBeGreaterThanOrEqual(1);
      for (const t of texts) expect(t.props.numberOfLines).toBeUndefined();
      expect(size(btn, 'Height')).toBeGreaterThanOrEqual(48);
      expect(size(btn, 'Width')).toBeGreaterThanOrEqual(48);
    }
  });

  // 11 B2 (E-16): 012 is this phone's preparing tea, so it sits under "Your token" above New; FIFO among New unchanged.
  it('T-B4 FIFO: the guest with the latest tea_queued_at is last on the Tea tab', async () => {
    mockDb.rows = [G15, V14, V12];
    await mount();
    expect(cardOrder('tea')).toEqual(['012', '014', '015']);
  });
});

// 11 A8 — compat Queue (spec "11-A compatibility strings", C-3, C-4; AC-31 [A compat]; ux §2g refusal table; E-16).
// Contract (tester, A8):
//   - The Tea tab lists tea `queued | preparing | ready | served`; the Shake tab lists shake `queued | preparing |
//     ready`; "Waiting for tea" lists shake `locked` whose tea is open (incl. `ready`). Same FIFO; no filters, no
//     Post-serve tab, no takeover UI in 11-A. `ready` pill "Ready" with a hidden "●".
//   - Primary: Start preparing on `queued` (any owner); Mark ready / Mark served only on this phone's own open order
//     (`tea_is_mine` / `shake_is_mine` true); another staff member's open order shows no primary.
//   - Refusal copy (at the card's place, as 05; one re-read): `not_next {tokenNo}` → "Token {oldest} is older. Start
//     it first."; `open_token_exists {tokenNo, kind, orderId, centerId, centerName}` → same centre (centerId = this
//     Queue's) "Finish token {mine} first.", other centre "Finish your token at {centerName} first.", keys null
//     "Finish your open token first." (C-4); `not_owner {tokenNo}` → "Token {token} was taken over by {name}." with
//     the name from the re-read's `*_owner_name`, else "… by another staff member."; `state_changed` on a Start whose
//     re-read shows the order open and owned by someone else with a name → "Already started by {name}." (no name →
//     the 05 "Already updated on another phone. Now: Preparing."). Copy from `errorCopy(…, {surface:'queue'})`.
describe('QueueScreen — 11 A8 compat: ready rows, own-token primaries, refusal copy', () => {
  const OTHER_CENTER = '11111111-0000-4000-8000-000000000002';
  // 11 B2 (E-16): + `*_preparing_at` / `*_ready_at` (the All filter orders "Being made" by start time), and the 11-A
  // "no filters, no Post-serve tab" checks become their 11-B opposites (C-3: those strings stay only until 11-B).
  const R30 = row(30, {
    tea_state: 'ready',
    tea_queued_at: ago(8 * MIN),
    tea_preparing_at: ago(5 * MIN),
    tea_ready_at: ago(2 * MIN),
    tea_is_mine: true,
    tea_owner_name: 'E2E Staff',
  });
  const R31 = row(31, {
    tea_state: 'ready',
    tea_queued_at: ago(7 * MIN),
    tea_preparing_at: ago(4 * MIN),
    tea_ready_at: ago(MIN),
    tea_is_mine: false,
    tea_owner_name: 'E2E Staff B',
  });
  const R32 = row(32, {
    tea_state: 'preparing',
    tea_queued_at: ago(6 * MIN),
    tea_preparing_at: ago(3 * MIN),
    tea_is_mine: false,
    tea_owner_name: 'E2E Staff B',
  });
  const R33 = row(33, {
    tea_state: 'completed',
    tea_queued_at: ago(30 * MIN),
    shake_state: 'ready',
    shake_queued_at: ago(3 * MIN),
    shake_preparing_at: ago(2 * MIN),
    shake_ready_at: ago(MIN),
    shake_is_mine: false,
    shake_owner_name: 'E2E Staff B',
  });
  const Q34 = row(34, { tea_queued_at: ago(5 * MIN), tea_is_mine: false });
  const all = async () => press(screen.getByTestId('queue-filter-all'));

  it('Tea and Shake tabs list `ready` (pill "Ready", hidden ●), FIFO, counts; a ready tea is not on Post-serve (11 B3)', async () => {
    mockDb.rows = [Q34, R32, R31, R30, R33];
    await mount();
    // My queue: this phone's ready 030, then New 034; the colleague's 031/032 only in All.
    expect(cardOrder('tea')).toEqual(['030', '034']);
    expect(textOf(tab('tea'))).toBe('Tea · 2');
    expect(screen.getByLabelText('Tea queue, 2 tokens')).toBeOnTheScreen();
    await all();
    expect(cardOrder('tea')).toEqual(['030', '031', '032', '034']);
    expect(textOf(tab('tea'))).toBe('Tea · 4');
    expect(screen.getByLabelText('Tea queue, 4 tokens')).toBeOnTheScreen();
    for (const t of ['030', '031']) {
      expect(within(card('tea', t)).getByText('Ready')).toBeOnTheScreen();
      const glyph = within(card('tea', t)).getByText('●', HIDDEN_OK);
      expect(
        (glyph as unknown as HostNode).props.importantForAccessibility === 'no' ||
          [glyph as unknown as HostNode, ...ancestors(glyph)].some((n) => n.props.importantForAccessibility === 'no-hide-descendants'),
      ).toBe(true);
    }
    expect(within(card('tea', '032')).getByText('Preparing')).toBeOnTheScreen();
    expect(within(card('tea', '034')).getByText('New')).toBeOnTheScreen();
    // 11-B (B2): the filter and the Post-serve tab exist. 11 B4 (E-16; ux §2d; L-1 aligned edit, owner default under the
    // owner's 23 Dec rule): the colleagues' open tokens in All carry "Take over" (the 11-A "no takeover UI" check becomes
    // its 11-B opposite, C-3); this phone holds ready 030, so both are disabled with "Finish token 030 first." under them;
    // this phone's own 030 has none.
    expect(screen.getByTestId('queue-filter-mine')).toBeOnTheScreen();
    expect(screen.getByTestId('queue-tab-postserve')).toBeOnTheScreen();
    for (const t of ['031', '032']) {
      const takeOver = screen.getByTestId(`queue-takeover-tea-${t}`);
      expect(textOf(takeOver)).toBe('Take over');
      expect(takeOver).toBeDisabled();
      expect(within(card('tea', t)).getByText('Finish token 030 first.')).toBeOnTheScreen();
    }
    expect(screen.queryByTestId('queue-takeover-tea-030')).toBeNull();

    await press(tab('shake'));
    expect(cardOrder('shake')).toEqual(['033']);
    expect(within(card('shake', '033')).getByText('Ready')).toBeOnTheScreen();
    expect(textOf(tab('shake'))).toBe('Shake · 1');
    // 11 B3 (E-16; ux §2b, §2f): the four teas above are not served yet (ready ones included): no Waiting section on
    // the Shake tab, and none of them on Post-serve.
    expect(screen.queryAllByTestId(/^waiting-/)).toHaveLength(0);
    expect(screen.queryByText(/^Waiting for tea/)).toBeNull();
    await press(tab('postserve'));
    for (const t of ['030', '031', '032', '034']) expect(screen.queryByTestId(`postserve-card-${t}`)).toBeNull();
    expect(screen.getByText('No teas waiting for Tea done. Members usually tap Done with tea themselves.')).toBeOnTheScreen();
  });

  it("primaries: Start on the first New token when this phone holds none; Mark ready / Mark served only on own open orders; none on others'", async () => {
    // No open token of this phone: 034 (first New) has "Start preparing"; the colleague's 031/032 have none.
    mockDb.rows = [Q34, R32, R31];
    await mount();
    await all();
    expect(textOf(primary('tea', '034'))).toBe('Start preparing');
    expect(primary('tea', '034')).toBeEnabled();
    expect(screen.queryByTestId('queue-action-tea-031')).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-032')).toBeNull();
    await screen.unmount();

    // This phone holds ready 030: "Mark served" on it; 034's Start is held back.
    mockDb.rows = [Q34, R32, R31, R30];
    await mount();
    await all();
    expect(textOf(primary('tea', '030'))).toBe('Mark served');
    expect(primary('tea', '030').props.accessibilityLabel).toBe('Mark served, token 0 3 0');
    expect(textOf(primary('tea', '034'))).toBe('Finish token 030 first');
    expect(primary('tea', '034')).toBeDisabled();
    expect(screen.queryByTestId('queue-action-tea-031')).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-032')).toBeNull();
    await screen.unmount();

    // This phone holds preparing 012: "Mark ready".
    mockDb.rows = [V12, Q34, R32, R33];
    await mount();
    expect(textOf(primary('tea', '012'))).toBe('Mark ready');
    expect(primary('tea', '012').props.accessibilityLabel).toBe('Mark ready, token 0 1 2');
    await press(tab('shake'));
    await all();
    expect(screen.queryByTestId('queue-action-shake-033')).toBeNull();
  });

  it('own preparing → Mark ready sends step preparing; own ready → Mark served sends step ready', async () => {
    mockDb.rows = [V12];
    await mount();
    answerNext(okAdvance(12, 'tea', 'ready'));
    mockDb.rows = [{ ...V12, tea_state: 'ready', tea_ready_at: new Date(T0).toISOString() }];
    await press(primary('tea', '012'));
    expect(bodyOf(0)).toEqual({ action: 'step', orderId: teaId(12), expectedState: 'preparing', idempotencyKey: expect.any(String) });
    expect(textOf(primary('tea', '012'))).toBe('✓ Ready');
    await advance(800);
    expect(textOf(primary('tea', '012'))).toBe('Mark served');
    expect(within(card('tea', '012')).getByText('Ready')).toBeOnTheScreen();

    answerNext(okAdvance(12, 'tea', 'served'));
    await press(primary('tea', '012'));
    expect(bodyOf(1)).toEqual({ action: 'step', orderId: teaId(12), expectedState: 'ready', idempotencyKey: expect.any(String) });
  });

  const atPlace = (copy: string) => {
    const el = screen.getByText(copy);
    expect(screen.getAllByText(copy)).toHaveLength(1);
    expect(inLiveRegion(el)).toBe(false);
    expect(focused().some((t) => t.includes(copy))).toBe(true);
    expect(announced()).toEqual([]);
    expect(screen.queryByText(/ on the (tea|shake) counter: /)).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
    expect(onAccessChanged).not.toHaveBeenCalled();
    return el;
  };

  // 11 B2 (E-16): the card after 014 is a later New token (016); this phone's own 012 would hold 014's Start back.
  it('not_next → "Token 011 is older. Start it first." at the card + one re-read', async () => {
    mockDb.rows = [V14, row(16, { tea_queued_at: ago(1 * MIN) })];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'not_next', { tokenNo: 11 }));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);
    const el = atPlace('Token 011 is older. Start it first.');
    const ord = orderOf(rootOf(el));
    expect(ord(el)).toBeGreaterThan(ord(primary('tea', '014')));
    expect(ord(el)).toBeLessThan(ord(card('tea', '016')));
  });

  it.each([
    [
      'same centre',
      { tokenNo: 12, kind: 'tea', orderId: teaId(12), centerId: CENTER, centerName: 'E2E Center' },
      'Finish token 012 first.',
    ],
    [
      'other centre',
      { tokenNo: 7, kind: 'shake', orderId: shakeId(7), centerId: OTHER_CENTER, centerName: 'E2E Center B' },
      'Finish your token at E2E Center B first.',
    ],
    [
      'keys null (race, C-4)',
      { tokenNo: null, kind: null, orderId: null, centerId: null, centerName: null },
      'Finish your open token first.',
    ],
  ] as const)('open_token_exists, %s → its copy at the card + one re-read', async (_case, extra, copy) => {
    mockDb.rows = [V14, row(16, { tea_queued_at: ago(1 * MIN) })];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'open_token_exists', extra));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);
    const el = atPlace(copy);
    const ord = orderOf(rootOf(el));
    expect(ord(el)).toBeGreaterThan(ord(primary('tea', '014')));
    expect(ord(el)).toBeLessThan(ord(card('tea', '016')));
    // The refusal names the caller's own token, never the pressed one.
    expect(screen.queryByText('Finish token 014 first.')).toBeNull();
  });

  it.each([
    ['E2E Staff B', 'Token 012 was taken over by E2E Staff B.'],
    [null, 'Token 012 was taken over by another staff member.'],
  ] as const)('not_owner, re-read owner name %s → "%s"', async (name, copy) => {
    // 11 B2 (E-16): in All, so the re-read keeps 012 on screen as the colleague's card (My queue drops it: B4).
    mockDb.rows = [V14, V12];
    await mount();
    await all();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'not_owner', { tokenNo: 12 }));
    // The re-read after the answer shows 012 held by someone else.
    mockDb.rows = [V14, { ...V12, tea_is_mine: false, tea_owner_name: name }];
    await press(primary('tea', '012'));
    await flush();
    expect(reads()).toBe(r + 1);
    atPlace(copy);
    expect(screen.queryByTestId('queue-action-tea-012')).toBeNull();
  });

  it('state_changed on Start, re-read shows another owner with a name → "Already started by E2E Staff B."', async () => {
    // 11 B2 (E-16): All (the started card re-renders as theirs, ux §2i); 016 replaces this phone's 012 (no held token).
    mockDb.rows = [V14, row(16, { tea_queued_at: ago(1 * MIN) })];
    await mount();
    await all();
    await advance(100);
    answerNext(refusal(409, 'state_changed', { currentState: 'preparing', tokenNo: 14, visitStatus: 'active' }));
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: false, tea_owner_name: 'E2E Staff B' }, row(16, { tea_queued_at: ago(1 * MIN) })];
    await press(primary('tea', '014'));
    await flush();
    const el = within(card('tea', '014')).getByText('Already started by E2E Staff B.');
    expect(inLiveRegion(el)).toBe(false);
    expect(screen.queryByText(/Already updated on another phone/)).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-014')).toBeNull();
    expect(announced()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    expect(onAccessChanged).not.toHaveBeenCalled();
  });

  it('state_changed on Start, re-read shows another owner without a name → the 05 "Already updated on another phone. Now: Preparing."', async () => {
    mockDb.rows = [V14, row(16, { tea_queued_at: ago(1 * MIN) })];
    await mount();
    await all();
    await advance(100);
    answerNext(refusal(409, 'state_changed', { currentState: 'preparing', tokenNo: 14, visitStatus: 'active' }));
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: false, tea_owner_name: null }, row(16, { tea_queued_at: ago(1 * MIN) })];
    await press(primary('tea', '014'));
    await flush();
    expect(within(card('tea', '014')).getByText('Already updated on another phone. Now: Preparing.')).toBeOnTheScreen();
    expect(screen.queryByText(/Already started by/)).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-014')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 11 B2 (batch W-B-QUEUE) — staff Queue structure: filter, sections, FIFO gating, arming, elsewhere line, header clock,
// three tabs (ux §0 5–11, §2a–§2d, §2g, §2i rows 2–4, §7; UX-AC-1, -2, -3, -6, -12, -19, -20, -21, -23, -24; plan B2).
// Contract (tester, B2; [open→pinned] = a detail ux/plan left open):
//   - Filter: one `QueueFilter` (testIDs `queue-filter-mine` / `queue-filter-all`, radiogroup "Show") between the
//     notice slot and the tab heading, shown on Tea and Shake, hidden on Post-serve; one choice shared by both tabs;
//     every mount opens Tea / My queue (screen memory only, no param, no storage); a filter or tab switch never reads.
//   - Sections (h3, role header, hidden when empty). My queue: "Your token" (this phone's preparing/ready order of the
//     tab's kind; text "Your token"), the elsewhere line (this phone's open order of the OTHER kind, `ElsewhereLine`),
//     "New · {n}" (label "New, {n} tokens"; queued orders, strict FIFO). All: "Being made · {n}" (label "Being made,
//     {n} tokens"; every preparing/ready order of the kind, ordered by `*_preparing_at`, oldest first — never by
//     `*_owner_since`, which a takeover resets), then "New · {n}".
//   - FIFO order = `queued_at` with every fraction digit (µs, A13 N-4), then token, then order id (SQL's order).
//   - Start only on the first New card, and only when the last read holds no open (preparing/ready) order of this
//     phone (`tea_is_mine`/`shake_is_mine`, either kind). Holding one → that card's primary reads "Finish token
//     {mine} first" (disabled; label "Finish token {mine} first, token {digits}") with the muted helper "You can start
//     the next token after you mark token {mine} served."; a press sends nothing. Other New cards: no primary, the
//     muted line "In line. Start the oldest token first." (summary gains ", in line" after the pill word).
//   - Arming (ux §0 5): when a different card moves into first place after a read (not on the first read), its
//     "Start preparing" shows disabled for 800 ms, a press then sends nothing, then it is enabled. [open→pinned] the
//     first card of the first good read is enabled at once; this suite checks disabled at +700 ms and enabled by +850 ms.
//   - Badges and headings per filter (ux §2b): My queue = New + this phone's order of the kind; All = New + every
//     preparing/ready of the kind; Post-serve = served teas whose shake is locked; heading labels "Tea queue, {n}
//     tokens" / "Shake queue, {n} tokens" / "Post-serve, {n} teas".
//   - Empty (ux §2g): My queue with nothing new and no token of this phone → the empty card; when colleagues hold
//     orders of the kind, plus the muted line "{n} being made by others. Choose All to see them."; All empty → "No tea
//     tokens open right now." / "No shake tokens open right now.".
//   - Refusal lines at a card carry testID `queue-card-line-<kind>-<token>` on the line's Text. `not_next` with
//     `tokenNo` null (A13 N-1) → the generic line "Something went wrong. Try again." (owner default, standing
//     instruction 22 Dec 23:09), at the card, focused, one re-read. `open_token_exists` for another centre also shows
//     the elsewhere line "You have an open token at {center}." on Tea and Shake until 2 min have passed.
//   - Header: `HeaderClock` (testID `queue-header-clock`) replaces the static "COUNTER" eyebrow.
// Times: T0 = 05:00Z = 10:30 am IST (Thursday 10 December 2026).
// ---------------------------------------------------------------------------------------------
import { forceNonIstDeviceZone as b2ForceZone } from '../../test-utils/deviceZone';

describe('QueueScreen — 11 B2 structure: filter, sections, FIFO gating, arming, elsewhere, clock', () => {
  let restoreZone: () => void;
  beforeAll(() => {
    restoreZone = b2ForceZone();
  });
  afterAll(() => {
    restoreZone();
  });

  // Three New teas: 011 (10:24 am), 012 (10:26 am), 013 (10:28 am).
  const N11 = row(11, { tea_queued_at: ago(6 * MIN) });
  const N12 = row(12, { tea_queued_at: ago(4 * MIN) });
  const N13 = row(13, { tea_queued_at: ago(2 * MIN) });
  const IN_LINE = 'In line. Start the oldest token first.';
  const filter = (v: 'mine' | 'all') => screen.getByTestId(`queue-filter-${v}`);
  const sectionHeader = (name: string | RegExp) => screen.getByRole('header', { name });
  const isDisabled = (el: unknown) =>
    Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean } | undefined)?.disabled) ||
    Boolean((el as HostNode).props.disabled);
  const summary = (kind: 'tea' | 'shake', token: string) =>
    String(within(card(kind, token)).getByLabelText(new RegExp(`^Token ${token.split('').join(' ')}, `)).props.accessibilityLabel);
  const startedBy = (r: Record<string, unknown>, kind: 'tea' | 'shake', who: 'me' | string, at: string) =>
    kind === 'tea'
      ? { ...r, tea_state: 'preparing', tea_preparing_at: at, tea_is_mine: who === 'me', tea_owner_name: who === 'me' ? 'E2E Staff' : who }
      : { ...r, shake_state: 'preparing', shake_preparing_at: at, shake_is_mine: who === 'me', shake_owner_name: who === 'me' ? 'E2E Staff' : who };

  it('UX-AC-1: only the oldest New token has an enabled "Start preparing"; the others "In line…"; every card "Checked in"', async () => {
    mockDb.rows = [N13, N11, N12];
    await mount();
    expect(cardOrder('tea')).toEqual(['011', '012', '013']);
    expect(textOf(primary('tea', '011'))).toBe('Start preparing');
    expect(isDisabled(primary('tea', '011'))).toBe(false);
    for (const t of ['012', '013']) {
      expect(screen.queryByTestId(`queue-action-tea-${t}`)).toBeNull();
      expect(within(card('tea', t)).getByText(IN_LINE)).toBeOnTheScreen();
      expect(within(card('tea', t)).getByLabelText(`More for token ${t.split('').join(' ')}`)).toBeOnTheScreen();
    }
    expect(within(card('tea', '011')).queryByText(IN_LINE)).toBeNull();
    expect(within(card('tea', '011')).getByText('Checked in 10:24 am')).toBeOnTheScreen();
    expect(within(card('tea', '012')).getByText('Checked in 10:26 am')).toBeOnTheScreen();
    expect(within(card('tea', '013')).getByText('Checked in 10:28 am')).toBeOnTheScreen();
    expect(summary('tea', '012')).toBe('Token 0 1 2, E2E Member 12, Ginger, warm, new, in line, checked in 10:26 am, waiting 4 minutes.');
    expect(summary('tea', '011')).toBe('Token 0 1 1, E2E Member 11, Ginger, warm, new, checked in 10:24 am, waiting 6 minutes.');
    // One "New" section, no "Your token" section (hidden when empty).
    const newHead = sectionHeader('New, 3 tokens');
    expect(textOf(newHead)).toBe('New · 3');
    expect(screen.queryByRole('header', { name: 'Your token' })).toBeNull();
    const ord = orderOf(rootOf(newHead));
    expect(ord(screen.getByLabelText('Tea queue, 3 tokens'))).toBeLessThan(ord(newHead));
    expect(ord(newHead)).toBeLessThan(ord(card('tea', '011')));
    // Start goes out for 011 only.
    answerNext(okAdvance(11, 'tea', 'preparing'));
    await press(primary('tea', '011'));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({ action: 'start', orderId: teaId(11), idempotencyKey: expect.any(String) });
  });

  it('UX-AC-2: Start 011 → "Starting…" → "✓ Preparing" → "Your token" with "You started this" + "Mark ready"; 012 "Finish token 011 first"', async () => {
    mockDb.rows = [N11, N12, N13];
    await mount();
    const held = holdNext();
    await press(primary('tea', '011'));
    expect(textOf(primary('tea', '011'))).toBe('Starting…');
    mockDb.rows = [startedBy(N11, 'tea', 'me', new Date(T0).toISOString()), N12, N13];
    await settle(held, okAdvance(11, 'tea', 'preparing'));
    expect(textOf(primary('tea', '011'))).toBe('✓ Preparing');
    await advance(800);

    const yours = sectionHeader('Your token');
    expect(textOf(yours)).toBe('Your token');
    const newHead = sectionHeader('New, 2 tokens');
    expect(textOf(newHead)).toBe('New · 2');
    const ord = orderOf(rootOf(yours));
    expect(ord(yours)).toBeLessThan(ord(card('tea', '011')));
    expect(ord(card('tea', '011'))).toBeLessThan(ord(newHead));
    expect(ord(newHead)).toBeLessThan(ord(card('tea', '012')));
    expect(cardOrder('tea')).toEqual(['011', '012', '013']);
    expect(within(card('tea', '011')).getByText('Preparing')).toBeOnTheScreen();
    expect(within(card('tea', '011')).getByTestId('queue-owner-tea-011')).toBeOnTheScreen();
    expect(textOf(screen.getByTestId('queue-owner-tea-011'))).toBe('You started this');
    expect(textOf(primary('tea', '011'))).toBe('Mark ready');

    // 012 is first in line but this phone holds 011.
    const p12 = primary('tea', '012');
    expect(textOf(p12)).toBe('Finish token 011 first');
    expect(p12.props.accessibilityLabel).toBe('Finish token 011 first, token 0 1 2');
    expect(isDisabled(p12)).toBe(true);
    expect(flat(p12).backgroundColor).toBe(colors.line);
    expect(within(card('tea', '012')).getByText('You can start the next token after you mark token 011 served.')).toBeOnTheScreen();
    expect(within(card('tea', '013')).getByText(IN_LINE)).toBeOnTheScreen();
    const before = requests();
    await press(p12);
    expect(requests()).toBe(before);
    expect(textOf(tab('tea'))).toBe('Tea · 3');
  });

  it('UX-AC-3 arming: after another phone starts 011, 012 shows "Start preparing" disabled for 800 ms (presses send nothing), then enabled', async () => {
    mockDb.rows = [N11, N12, N13];
    await mount();
    // First read: the first card is usable at once.
    expect(isDisabled(primary('tea', '011'))).toBe(false);

    mockDb.rows = [startedBy(N11, 'tea', 'E2E Staff B', new Date(T0 + 1000).toISOString()), N12, N13];
    await advance(2000);
    expect(screen.queryByTestId('queue-card-tea-011')).toBeNull();
    const p12 = primary('tea', '012');
    expect(textOf(p12)).toBe('Start preparing');
    expect(isDisabled(p12)).toBe(true);
    await press(primary('tea', '012'));
    await advance(700);
    expect(isDisabled(primary('tea', '012'))).toBe(true);
    await press(primary('tea', '012'));
    expect(requests()).toBe(0);
    await advance(150);
    expect(isDisabled(primary('tea', '012'))).toBe(false);
    answerNext(okAdvance(12, 'tea', 'preparing'));
    await press(primary('tea', '012'));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({ action: 'start', orderId: teaId(12), idempotencyKey: expect.any(String) });
  });

  it('UX-AC-3 arming also after a cancel removes the first card', async () => {
    mockDb.rows = [N11, N12];
    await mount();
    mockDb.rows = [N12];
    await advance(2000);
    expect(isDisabled(primary('tea', '012'))).toBe(true);
    await advance(850);
    expect(isDisabled(primary('tea', '012'))).toBe(false);
  });

  it('one open token across kinds: holding shake 020 holds tea Start back; UX-AC-6 elsewhere line + "Go to Shake"', async () => {
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(20 * MIN),
      shake_state: 'ready',
      shake_queued_at: ago(5 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_ready_at: ago(2 * MIN),
      shake_is_mine: true,
      shake_owner_name: 'E2E Staff',
    });
    mockDb.rows = [N11, S20];
    await mount();
    const r = reads();
    expect(textOf(primary('tea', '011'))).toBe('Finish token 020 first');
    expect(isDisabled(primary('tea', '011'))).toBe(true);
    const line = screen.getByText('Your token: Shake 020 · Ready');
    const go = screen.getByTestId('queue-goto-mine');
    expect(go.props.accessibilityLabel).toBe('Go to your shake token 0 2 0');
    expect(textOf(go)).toBe('Go to Shake');
    expect(size(go, 'Height')).toBeGreaterThanOrEqual(48);
    // Between the (absent) "Your token" section and "New" in reading order.
    const ord = orderOf(rootOf(line));
    expect(ord(line)).toBeLessThan(ord(sectionHeader('New, 1 token')));
    expect(screen.queryByRole('header', { name: 'Your token' })).toBeNull();

    await press(go);
    expect(tab('shake').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(sectionHeader('Your token')).toBeOnTheScreen();
    expect(cardOrder('shake')).toEqual(['020']);
    expect(textOf(primary('shake', '020'))).toBe('Mark served');
    // On the Shake tab the elsewhere line is gone (the token is on this tab); no read was made.
    expect(screen.queryByText('Your token: Shake 020 · Ready')).toBeNull();
    expect(screen.queryByTestId('queue-goto-mine')).toBeNull();
    expect(reads()).toBe(r);
  });

  it('the elsewhere line on the Shake tab for this phone\'s tea: "Your token: Tea 011 · Preparing" + "Go to Tea"', async () => {
    const S21 = row(21, { tea_state: 'completed', tea_queued_at: ago(20 * MIN), shake_state: 'queued', shake_queued_at: ago(MIN) });
    mockDb.rows = [startedBy(N11, 'tea', 'me', ago(MIN)), S21];
    await mount();
    await press(tab('shake'));
    expect(screen.getByText('Your token: Tea 011 · Preparing')).toBeOnTheScreen();
    expect(textOf(primary('shake', '021'))).toBe('Finish token 011 first');
    await press(screen.getByTestId('queue-goto-mine'));
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(textOf(primary('tea', '011'))).toBe('Mark ready');
  });

  it('FIFO with microseconds (A13 N-4): two check-ins in one millisecond keep the SQL order', async () => {
    // 007 was queued 0.8 ms after 009 inside the same millisecond: SQL starts 009 first.
    const A7 = row(7, { tea_queued_at: '2026-12-10T04:55:00.000900+00:00' });
    const B9 = row(9, { tea_queued_at: '2026-12-10T04:55:00.000100+00:00' });
    mockDb.rows = [A7, B9];
    await mount();
    expect(cardOrder('tea')).toEqual(['009', '007']);
    expect(textOf(primary('tea', '009'))).toBe('Start preparing');
    expect(screen.queryByTestId('queue-action-tea-007')).toBeNull();
  });

  it('filter: My queue on every mount; All lists "Being made" by start time (not owner_since, not token); counts per filter; no read on switch', async () => {
    // Being made: 016 started 10:20 (taken over at 10:29, owner_since later), 014 started 10:22 (mine), 015 started 10:25.
    const P14 = row(14, { tea_queued_at: ago(15 * MIN), tea_state: 'preparing', tea_preparing_at: ago(8 * MIN), tea_owner_since: ago(8 * MIN), tea_is_mine: true, tea_owner_name: 'E2E Staff' });
    const P15 = row(15, { tea_queued_at: ago(14 * MIN), tea_state: 'ready', tea_preparing_at: ago(5 * MIN), tea_ready_at: ago(2 * MIN), tea_owner_since: ago(5 * MIN), tea_is_mine: false, tea_owner_name: 'E2E Staff B' });
    const P16 = row(16, { tea_queued_at: ago(16 * MIN), tea_state: 'preparing', tea_preparing_at: ago(10 * MIN), tea_owner_since: ago(MIN), tea_is_mine: false, tea_owner_name: 'E2E Staff C' });
    mockDb.rows = [N11, P15, P14, N12, P16];
    await mount();
    expect(filter('mine').props.accessibilityState?.checked).toBe(true);
    expect(filter('all').props.accessibilityState?.checked ?? false).toBe(false);
    expect(screen.getAllByTestId('queue-filter-mine')).toHaveLength(1);
    expect(cardOrder('tea')).toEqual(['014', '011', '012']);
    expect(textOf(tab('tea'))).toBe('Tea · 3');
    expect(screen.getByLabelText('Tea queue, 3 tokens')).toBeOnTheScreen();

    const r = reads();
    await press(filter('all'));
    expect(reads()).toBe(r);
    expect(filter('all').props.accessibilityState?.checked).toBe(true);
    const made = sectionHeader('Being made, 3 tokens');
    expect(textOf(made)).toBe('Being made · 3');
    expect(cardOrder('tea')).toEqual(['016', '014', '015', '011', '012']);
    const ord = orderOf(rootOf(made));
    expect(ord(made)).toBeLessThan(ord(card('tea', '016')));
    expect(ord(card('tea', '015'))).toBeLessThan(ord(sectionHeader('New, 2 tokens')));
    expect(screen.queryByRole('header', { name: 'Your token' })).toBeNull();
    expect(textOf(tab('tea'))).toBe('Tea · 5');
    expect(screen.getByLabelText('Tea queue, 5 tokens')).toBeOnTheScreen();
    // Colleagues' cards in All: owner line, no Ready/Served primary.
    expect(textOf(screen.getByTestId('queue-owner-tea-016'))).toBe('With E2E Staff C');
    expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('With E2E Staff B');
    expect(screen.queryByTestId('queue-action-tea-015')).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-016')).toBeNull();
    expect(textOf(primary('tea', '014'))).toBe('Mark ready');

    // One choice for Tea and Shake; hidden on Post-serve; still All when Tea shows again.
    await press(tab('shake'));
    expect(filter('all').props.accessibilityState?.checked).toBe(true);
    await press(tab('postserve'));
    expect(screen.queryByTestId('queue-filter-mine')).toBeNull();
    expect(screen.queryByTestId('queue-filter-all')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    await press(tab('tea'));
    expect(filter('all').props.accessibilityState?.checked).toBe(true);
    expect(reads()).toBe(r);

    // Screen memory only: a new mount opens Tea / My queue.
    await screen.unmount();
    await mount();
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(filter('mine').props.accessibilityState?.checked).toBe(true);
  });

  it('Post-serve tab: heading "Post-serve" (label "Post-serve, 2 teas"), badge = served teas with a locked shake', async () => {
    const T21 = row(21, { tea_state: 'served', tea_queued_at: ago(9 * MIN), tea_served_at: ago(3 * MIN) });
    const T22 = row(22, { tea_state: 'served', tea_queued_at: ago(8 * MIN), tea_served_at: ago(2 * MIN), visit_kind: 'guest', member_name: null });
    mockDb.rows = [N11, T21, T22];
    await mount();
    expect(textOf(tab('postserve'))).toBe('Post-serve · 2');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve, 2 teas waiting for Tea done');
    // Served teas are not on the Tea tab.
    expect(cardOrder('tea')).toEqual(['011']);
    await press(tab('postserve'));
    expect(tab('postserve').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    const head = screen.getByLabelText('Post-serve, 2 teas');
    expect(head.props.accessibilityRole).toBe('header');
    expect(textOf(head)).toBe('Post-serve');
  });

  it('empty states per filter (ux §2g): My queue empty + "{n} being made by others. Choose All to see them."; All empty copy', async () => {
    const O14 = startedBy(row(14, { tea_queued_at: ago(9 * MIN) }), 'tea', 'E2E Staff B', ago(5 * MIN));
    const O15 = { ...startedBy(row(15, { tea_queued_at: ago(8 * MIN) }), 'tea', 'E2E Staff C', ago(4 * MIN)), tea_state: 'ready', tea_ready_at: ago(MIN) };
    mockDb.rows = [O14, O15];
    await mount();
    expect(screen.getByText('No new tea tokens. New check-ins appear here.')).toBeOnTheScreen();
    expect(screen.getByText('2 being made by others. Choose All to see them.')).toBeOnTheScreen();
    expect(textOf(tab('tea'))).toBe('Tea · 0');
    await press(filter('all'));
    expect(cardOrder('tea')).toEqual(['014', '015']);
    expect(screen.queryByText(/being made by others/)).toBeNull();
    expect(screen.queryByText('No new tea tokens. New check-ins appear here.')).toBeNull();

    await screen.unmount();
    mockDb.rows = [];
    await mount();
    await press(filter('all'));
    expect(screen.getByText('No tea tokens open right now.')).toBeOnTheScreen();
    await press(tab('shake'));
    expect(screen.getByText('No shake tokens open right now.')).toBeOnTheScreen();
    await press(filter('mine'));
    expect(screen.getByText('No new shake tokens. A shake joins this queue when its tea is done.')).toBeOnTheScreen();
    expect(screen.queryByText(/being made by others/)).toBeNull();
  });

  it('UX-AC-12: not_next → "Token 011 is older. Start it first." on the card line (testID), focused, one re-read', async () => {
    mockDb.rows = [N12, N13];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'not_next', { tokenNo: 11 }));
    await press(primary('tea', '012'));
    expect(reads()).toBe(r + 1);
    const line = screen.getByTestId('queue-card-line-tea-012');
    expect(textOf(line)).toBe('Token 011 is older. Start it first.');
    expect(focused().some((t) => t.includes('Token 011 is older. Start it first.'))).toBe(true);
    expect(announced()).toEqual([]);
  });

  it('A13 N-1: not_next with tokenNo null → the generic line "Something went wrong. Try again." at the card, one re-read', async () => {
    mockDb.rows = [N12, N13];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'not_next', { tokenNo: null }));
    await press(primary('tea', '012'));
    expect(reads()).toBe(r + 1);
    expect(textOf(screen.getByTestId('queue-card-line-tea-012'))).toBe('Something went wrong. Try again.');
    expect(focused().some((t) => t.includes('Something went wrong. Try again.'))).toBe(true);
    expect(screen.queryByText(/is older/)).toBeNull();
  });

  it('open_token_exists at another centre → refusal line + "You have an open token at E2E Center B." on Tea and Shake, gone after 2 min', async () => {
    mockDb.rows = [N12];
    await mount();
    answerNext(refusal(409, 'open_token_exists', { tokenNo: 7, kind: 'shake', orderId: shakeId(7), centerId: '11111111-0000-4000-8000-000000000002', centerName: 'E2E Center B' }));
    await press(primary('tea', '012'));
    expect(textOf(screen.getByTestId('queue-card-line-tea-012'))).toBe('Finish your token at E2E Center B first.');
    expect(screen.getByText('You have an open token at E2E Center B.')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-goto-mine')).toBeNull();
    await press(tab('shake'));
    expect(screen.getByText('You have an open token at E2E Center B.')).toBeOnTheScreen();
    await advance(110_000);
    expect(screen.queryByText('You have an open token at E2E Center B.')).not.toBeNull();
    await advance(15_000);
    expect(screen.queryByText('You have an open token at E2E Center B.')).toBeNull();
  });

  it('UX-AC-19 offline: filter and tabs still switch over the last read, nothing is read or sent', async () => {
    mockDb.rows = [N11, startedBy(N12, 'tea', 'E2E Staff B', ago(MIN))];
    await mount();
    await goOffline();
    const r = reads();
    expect(isDisabled(primary('tea', '011'))).toBe(true);
    expect(within(card('tea', '011')).getByText(OFFLINE_REASON)).toBeOnTheScreen();
    await press(filter('all'));
    expect(cardOrder('tea')).toEqual(['012', '011']);
    expect(textOf(screen.getByTestId('queue-owner-tea-012'))).toBe('With E2E Staff B');
    await press(tab('postserve'));
    await press(tab('tea'));
    await press(filter('mine'));
    expect(cardOrder('tea')).toEqual(['011']);
    expect(reads()).toBe(r);
    expect(requests()).toBe(0);
  });

  it('UX-AC-20 / -21: header clock first in the header; filter segments ≥ 48, primaries ≥ 56, tabs ≥ 64; selected by checked/selected', async () => {
    mockDb.rows = [N11, N12];
    await mount({ canChange: true });
    const clock = screen.getByTestId('queue-header-clock');
    expect(textOf(clock)).toBe('COUNTER · Thu 10 Dec · 10:30 am');
    expect(clock.props.accessibilityLabel).toBe('Counter, Thursday 10 December, 10:30 am');
    const ord = orderOf(rootOf(clock));
    expect(ord(clock)).toBeLessThan(ord(screen.getByRole('header', { name: 'E2E Center' })));
    expect(inLiveRegion(clock)).toBe(false);
    for (const v of ['mine', 'all'] as const) expect(size(filter(v), 'Height')).toBeGreaterThanOrEqual(48);
    expect(size(primary('tea', '011'), 'Height')).toBeGreaterThanOrEqual(56);
    for (const k of ['tea', 'shake', 'postserve'] as const) expect(size(tab(k), 'Height')).toBeGreaterThanOrEqual(64);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    // The clock moves on the minute without a prop change.
    await act(async () => {
      jest.setSystemTime(T0 + 59_000);
    });
    await advance(1_000);
    expect(textOf(screen.getByTestId('queue-header-clock'))).toBe('COUNTER · Thu 10 Dec · 10:31 am');
  });

  it('UX-AC-23: new texts wrap (no numberOfLines): section headings, In line, helper, owner, Checked in, clock, elsewhere', async () => {
    const S20 = row(20, { tea_state: 'completed', tea_queued_at: ago(20 * MIN), shake_state: 'preparing', shake_queued_at: ago(5 * MIN), shake_preparing_at: ago(4 * MIN), shake_is_mine: true });
    mockDb.rows = [N11, N12, S20];
    await mount();
    const texts = [
      screen.getByTestId('queue-header-clock'),
      sectionHeader('New, 2 tokens'),
      within(card('tea', '012')).getByText(IN_LINE),
      within(card('tea', '011')).getByText('You can start the next token after you mark token 020 served.'),
      within(card('tea', '011')).getByText(/^Checked in /),
      screen.getByText('Your token: Shake 020 · Preparing'),
    ];
    for (const t of texts) {
      expect(t.props.numberOfLines ?? 0).toBe(0);
      expect(t.props.ellipsizeMode).toBeUndefined();
    }
    await press(tab('shake'));
    const own = screen.getByTestId('queue-owner-shake-020');
    expect(own.props.numberOfLines ?? 0).toBe(0);
  });

  it('UX-AC-24 (D-51): link params never pick a filter, tab or token; nothing is sent', async () => {
    mockParams.current = { filter: 'all', tab: 'shake', token: '012', center: 'x' };
    mockDb.rows = [N11, startedBy(N12, 'tea', 'E2E Staff B', ago(MIN))];
    await mount();
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(filter('mine').props.accessibilityState?.checked).toBe(true);
    expect(cardOrder('tea')).toEqual(['011']);
    await advance(2000);
    expect(requests()).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 11 B3 (batch W-B-POST) — Post-serve tab content (ux §2b, §2f, §2g, §2j, §2k, §7 queue.postserve; UX-AC-13 screen
// part; spec FR-6, AC-31 [B]; E-16; plan B3).
// Contract (tester, B3; [open→pinned] = a detail ux/plan left open):
//   - Post-serve lists every row with tea `served` and shake `locked`, one `PostServeCard` each (testIDs
//     `postserve-card-<token>`, `postserve-action-<token>`, `postserve-more-<token>`), ordered by `tea_served_at`,
//     oldest first (not by check-in); the same list under My queue and All (no filter on this tab); such a row is on no
//     other tab, and the Shake tab has no "Waiting for tea" section.
//   - "Tea done" works whatever this phone holds (ownership does not apply): one press = `step` `served`, then one read;
//     after the 800 ms beat the card leaves, the badge drops, and the read's shake shows at the end of Shake "New".
//     [open→pinned, 05 §0 9] focus then goes to the next Post-serve card's summary.
//   - Empty: "No teas waiting for Tea done. Members usually tap Done with tea themselves."
//   - Refusals at a Post-serve card use the 05 mechanics (line at the card, one re-read).
// Times: T0 = 05:00Z = 10:30 am IST.
// ---------------------------------------------------------------------------------------------
describe('QueueScreen — 11 B3 Post-serve tab (UX-AC-13)', () => {
  let restoreZone: () => void;
  beforeAll(() => {
    restoreZone = b2ForceZone();
  });
  afterAll(() => {
    restoreZone();
  });

  const EMPTY = 'No teas waiting for Tea done. Members usually tap Done with tea themselves.';
  const GUEST_HINT = 'No app for guests: tap Tea done when they finish.';
  const servedTea = (token: number, checkedInAgo: number, servedAgo: number, over: Record<string, unknown> = {}) =>
    row(token, {
      tea_state: 'served',
      tea_queued_at: ago(checkedInAgo),
      tea_preparing_at: ago(checkedInAgo - MIN),
      tea_ready_at: ago(servedAgo + 30_000),
      tea_served_at: ago(servedAgo),
      tea_state_changed_at: ago(servedAgo),
      tea_is_mine: false,
      ...over,
    });
  // 021 checked in first but was served last; 022 served first → Post-serve order 022, 021, 023.
  const P21 = servedTea(21, 12 * MIN, 3 * MIN);
  const P22 = servedTea(22, 9 * MIN, 7 * MIN);
  const P23 = servedTea(23, 8 * MIN, MIN, { visit_kind: 'guest', member_name: null });
  const N14 = row(14, { tea_queued_at: ago(4 * MIN) });
  // This phone's open shake (one open token per person): Tea done must still work.
  const S20 = row(20, {
    tea_state: 'completed',
    tea_queued_at: ago(30 * MIN),
    shake_state: 'preparing',
    shake_queued_at: ago(6 * MIN),
    shake_preparing_at: ago(5 * MIN),
    shake_state_changed_at: ago(5 * MIN),
    shake_is_mine: true,
    shake_owner_name: 'E2E Staff',
  });
  const S24 = row(24, { tea_state: 'completed', tea_queued_at: ago(25 * MIN), shake_state: 'queued', shake_queued_at: ago(2 * MIN) });
  const postOrder = () => {
    const els = screen.queryAllByTestId(/^postserve-card-\d+$/);
    if (els.length === 0) return [];
    const ord = orderOf(rootOf(els[0]));
    return [...els].sort((a, b) => ord(a) - ord(b)).map((e) => String((e as unknown as HostNode).props.testID).slice(-3));
  };

  it('UX-AC-13: served teas (shake locked) only on Post-serve, by served time; "Served, drinking", "Next: Vanilla", "Served n min ago", "Tea done"', async () => {
    mockDb.rows = [P21, N14, P23, S20, P22, S24];
    await mount();
    expect(textOf(tab('postserve'))).toBe('Post-serve · 3');
    // Not on the Tea or the Shake tab, in either filter; no 05 Waiting section anywhere.
    for (const f of ['mine', 'all'] as const) {
      await press(screen.getByTestId(`queue-filter-${f}`));
      for (const t of ['021', '022', '023']) {
        expect(screen.queryByTestId(`queue-card-tea-${t}`)).toBeNull();
        expect(screen.queryByTestId(`queue-card-shake-${t}`)).toBeNull();
      }
      await press(tab('shake'));
      for (const t of ['021', '022', '023']) expect(screen.queryByTestId(`queue-card-shake-${t}`)).toBeNull();
      expect(screen.queryByText(/^Waiting for tea/)).toBeNull();
      expect(screen.queryAllByTestId(/^waiting-/)).toHaveLength(0);
      await press(tab('tea'));
    }

    await press(tab('postserve'));
    expect(screen.getByLabelText('Post-serve, 3 teas')).toBeOnTheScreen();
    expect(postOrder()).toEqual(['022', '021', '023']);
    const c = screen.getByTestId('postserve-card-022');
    expect(within(c).getByText('Served, drinking')).toBeOnTheScreen();
    expect(within(c).getByText('E2E Member 22')).toBeOnTheScreen();
    expect(within(c).getByText('Next: Vanilla')).toBeOnTheScreen();
    expect(textOf(c)).toContain('Checked in 10:21 am · Served 7 min ago');
    expect(textOf(screen.getByTestId('postserve-card-021'))).toContain('Checked in 10:18 am · Served 3 min ago');
    expect(textOf(screen.getByTestId('postserve-action-022'))).toBe('Tea done');
    expect(screen.getByTestId('postserve-action-022')).toBeEnabled();
    // No preparation-list parts on Post-serve: no Start, owner line, section headings or empty copy.
    expect(screen.queryAllByTestId(/^queue-card-(tea|shake)-02[123]$/)).toHaveLength(0);
    expect(screen.queryByText(EMPTY)).toBeNull();
    // The tea not served yet (014) is not on Post-serve.
    expect(screen.queryByTestId('postserve-card-014')).toBeNull();
  });

  it('the same Post-serve list under My queue and All (no filter on the tab); a filter switch reads nothing', async () => {
    mockDb.rows = [P21, P22, N14];
    await mount();
    await advance(100);
    const r = reads();
    await press(tab('postserve'));
    expect(postOrder()).toEqual(['022', '021']);
    expect(screen.queryByTestId('queue-filter-mine')).toBeNull();
    await press(tab('tea'));
    await press(screen.getByTestId('queue-filter-all'));
    await press(tab('postserve'));
    expect(postOrder()).toEqual(['022', '021']);
    expect(textOf(tab('postserve'))).toBe('Post-serve · 2');
    expect(reads()).toBe(r);
  });

  it('UX-AC-13: holding an open token, "Tea done" still sends step served; beat, card leaves, badge drops, shake at the end of Shake New, focus to the next card', async () => {
    mockDb.rows = [P21, S20, P22, S24];
    await mount();
    await advance(100);
    await press(tab('postserve'));
    expect(screen.getByTestId('postserve-action-022')).toBeEnabled();
    const r = reads();
    const held = holdNext();
    await press(screen.getByTestId('postserve-action-022'));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({ action: 'step', orderId: teaId(22), expectedState: 'served', idempotencyKey: expect.any(String) });
    expect(textOf(screen.getByTestId('postserve-action-022'))).toBe('Saving…');
    // The read after the answer: 022's tea completed, its shake queued now (the newest New shake).
    mockDb.rows = [
      P21,
      S20,
      { ...P22, tea_state: 'completed', tea_state_changed_at: new Date(T0).toISOString(), shake_state: 'queued', shake_queued_at: new Date(T0).toISOString() },
      S24,
    ];
    await settle(held, okAdvance(22, 'tea', 'completed'));
    expect(reads()).toBe(r + 1);
    expect(textOf(screen.getByTestId('postserve-action-022'))).toBe('✓ Tea done');
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(799);
    expect(screen.getByTestId('postserve-card-022')).toBeOnTheScreen();
    await advance(1);
    expect(screen.queryByTestId('postserve-card-022')).toBeNull();
    expect(postOrder()).toEqual(['021']);
    expect(textOf(tab('postserve'))).toBe('Post-serve · 1');
    const last = focusNodes().at(-1);
    expect(last).toBeDefined();
    expect(nodeLabel(last).startsWith('Token 0 2 1,') || nodeText(last).startsWith('021')).toBe(true);
    // The shake joined the end of the Shake tab's New list (after 024); this phone's 020 stays "Your token".
    await press(tab('shake'));
    expect(cardOrder('shake')).toEqual(['020', '024', '022']);
  });

  it('UX-AC-13 guest: Guest tag and "No app for guests: tap Tea done when they finish." on the Post-serve card only', async () => {
    const G16 = row(16, { tea_queued_at: ago(2 * MIN), visit_kind: 'guest', member_name: null });
    mockDb.rows = [P23, P21, G16];
    await mount();
    // The guest's tea not served yet (016) is on the Tea tab without the hint.
    expect(within(card('tea', '016')).queryByText(GUEST_HINT)).toBeNull();
    await press(tab('postserve'));
    const g = screen.getByTestId('postserve-card-023');
    expect(within(g).getByText('Guest')).toBeOnTheScreen();
    expect(within(g).getByText(GUEST_HINT)).toBeOnTheScreen();
    expect(within(screen.getByTestId('postserve-card-021')).queryByText(GUEST_HINT)).toBeNull();
    expect(screen.getAllByText(GUEST_HINT)).toHaveLength(1);
  });

  it('UX-AC-13 empty: "No teas waiting for Tea done. Members usually tap Done with tea themselves."; heading "Post-serve, 0 teas"', async () => {
    mockDb.rows = [N14, S24];
    await mount();
    await press(tab('postserve'));
    const empty = screen.getByText(EMPTY);
    expect(empty.props.numberOfLines ?? 0).toBe(0);
    expect(screen.getByLabelText(/^Post-serve, 0 teas$/)).toBeOnTheScreen();
    expect(screen.queryAllByTestId(/^postserve-card-/)).toHaveLength(0);
    // Not shown on the other tabs.
    await press(tab('tea'));
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('offline: "Tea done" and "⋯" disabled with "Connect to the internet to update orders."; nothing sent', async () => {
    mockDb.rows = [P21];
    await mount();
    await goOffline();
    await press(tab('postserve'));
    const a = screen.getByTestId('postserve-action-021');
    expect(a).toBeDisabled();
    expect(within(screen.getByTestId('postserve-card-021')).getByText(OFFLINE_REASON)).toBeOnTheScreen();
    expect(screen.getByTestId('postserve-more-021')).toBeDisabled();
    await press(a);
    expect(requests()).toBe(0);
  });

  it('refusal at a Post-serve card: not_found → "Token 021 isn\'t in the queue any more." at the card + one re-read', async () => {
    mockDb.rows = [P21, P22];
    await mount();
    await advance(100);
    await press(tab('postserve'));
    const r = reads();
    answerNext(refusal(404, 'not_found'));
    await press(screen.getByTestId('postserve-action-021'));
    const line = screen.getByText("Token 021 isn't in the queue any more.");
    const ord = orderOf(rootOf(line));
    expect(ord(screen.getByTestId('postserve-action-021'))).toBeLessThan(ord(line));
    expect(reads()).toBe(r + 1);
    expect(screen.queryByText(/ on the (tea|shake) counter: /)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 11 B4 (batch W-B-TAKEOVER) — takeover UI, background notices, refusals, cancel consequence (ux §0 3, §0 10, §2d "A
// colleague's card", §2e, §2h, §2i, §2j, §2l, §7 queue.takeover / queue.notice / queue.refusal; UX-AC-7, -8, -9, -10,
// -11, -14 (Queue part), -19 (Take over), -21, -22; spec AC-16, AC-22, AC-31 "takeover = 2 taps"; plan B4).
// Contract (tester, B4; [open→pinned] = a detail ux/plan left open):
//   - A colleague's open (preparing/ready) card in All carries a secondary "Take over" button, testID
//     `queue-takeover-<kind>-<token>`, label "Take over token 0 1 5 from {name}" ("another staff member" without a
//     name), ≥ 48 dp, outline (paper fill, green border) when usable; inside the card, in TalkBack order summary →
//     Take over → "⋯". Never on this phone's own card, a New card or in My queue. Disabled ("line" fill) with the
//     muted line "Finish token {mine} first." under it while this phone holds an open token; offline: disabled with
//     "Connect to the internet to update orders.". A disabled button opens nothing and sends nothing.
//   - Tap 1 opens `TakeOverSheet` (see TakeOverSheet.test.tsx; title testID `takeover-title`); tap 2
//     (`takeover-confirm`) sends exactly one `{action:'takeover', orderId, expectedOwnerId: <kind>_owner_id}`. 200 →
//     sheet closes; the card stays in place under "Being made" with the owner line `queue-owner-<kind>-<token>` "You
//     took this over" and this phone's primary: beat "✓ Yours" for 800 ms, then "Mark ready" / "Mark served"; one
//     vibration; toast "Token 015 is yours now." (polite); focus on the card's primary; one re-read. Keep / back closes
//     the sheet and returns focus to the "Take over" button. A definite refusal in the sheet → one re-read.
//   - Background notice in the notice slot (polite live region, never focused; the notice Text has testID
//     `queue-notice`), seen by a read, never by this phone's own tap:
//       · this phone's open token is open in the read but no longer this phone's → the card leaves WITHOUT a beat and
//         "Token 015 was taken over by {owner name | another staff member}." shows; it is STICKY (no 8 s timer, stays
//         across polls, shown once) until the next tap on the Queue (here: a tab press);
//       · this phone's open token is gone from the read (cancelled by a colleague, day closed) → "Token 015 is no longer
//         in the queue." for 8 s (05 rule);
//       · nothing when this phone's own tap ended it (Mark served, own cancel: toast only).
//     After a takeover notice the next New card arms (800 ms, ux §0 5) and can be started.
//   - Stale tap (UX-AC-10 second half): Mark served answered `not_owner` → the card line `queue-card-line-<kind>-<token>`
//     "Token 015 was taken over by {name from the re-read}." focused (no notice), and in My queue the card leaves after
//     the 800 ms beat.
//   - UX-AC-11 in My queue: Start answered `state_changed` (preparing) with a re-read naming the starter → "Already
//     started by E2E Staff B." on the card, focused; the card leaves My queue after the beat; the next card arms.
describe('QueueScreen — 11 B4 takeover, notices, refusals (UX-AC-7..-11, -14, -19, -22)', () => {
  let restoreZone: () => void;
  beforeAll(() => {
    restoreZone = b2ForceZone();
  });
  afterAll(() => {
    restoreZone();
  });

  const ME_ID = '88888888-0000-4000-8000-00000000000a';
  const B_ID = '88888888-0000-4000-8000-00000000000b';
  const A_ID = '88888888-0000-4000-8000-0000000000aa';
  // T0 = 10:30 am IST. 015: E2E Staff B's ready tea (checked in 10:18 am, ready 9 min).
  const C15 = row(15, {
    tea_state: 'ready',
    tea_queued_at: ago(12 * MIN),
    tea_preparing_at: ago(11 * MIN),
    tea_ready_at: ago(9 * MIN),
    tea_state_changed_at: ago(9 * MIN),
    tea_owner_id: B_ID,
    tea_owner_name: 'E2E Staff B',
    tea_is_mine: false,
    tea_owner_since: ago(11 * MIN),
  });
  const N16 = row(16, { tea_queued_at: ago(5 * MIN) });
  const N17 = row(17, { tea_queued_at: ago(4 * MIN) });
  // This phone's preparing tea 011.
  const M11 = row(11, {
    tea_state: 'preparing',
    tea_queued_at: ago(20 * MIN),
    tea_preparing_at: ago(3 * MIN),
    tea_state_changed_at: ago(3 * MIN),
    tea_owner_id: ME_ID,
    tea_owner_name: 'E2E Staff',
    tea_is_mine: true,
    tea_owner_since: ago(3 * MIN),
  });
  // This phone's ready tea 015 (the "Your token" of UX-AC-10).
  const Y15 = { ...C15, tea_owner_id: ME_ID, tea_owner_name: 'E2E Staff', tea_is_mine: true };
  const takenBy = (r: Record<string, unknown>, id: string, name: string | null) => ({
    ...r,
    tea_owner_id: id,
    tea_owner_name: name,
    tea_is_mine: false,
    tea_owner_since: new Date(Date.now()).toISOString(),
  });
  const okTakeover = (token: number, state: string, over: Record<string, unknown> = {}): Answer => ({
    data: { ok: true, noop: false, orderId: teaId(token), kind: 'tea', state, visitId: visitId(token), tokenNo: token, ownerId: ME_ID, ...over },
    error: null,
  });
  const okCancelVisit = (token: number): Answer => ({
    data: {
      ok: true,
      visitId: visitId(token),
      tokenNo: token,
      visitStatus: 'cancelled',
      endReason: 'staff_cancelled',
      teaState: 'cancelled',
      shakeState: 'cancelled',
      refundEntryId: null,
    },
    error: null,
  });
  const all = async () => press(screen.getByTestId('queue-filter-all'));
  const takeOver = (kind: 'tea' | 'shake', token: string) => screen.getByTestId(`queue-takeover-${kind}-${token}`);
  const isDisabled = (el: unknown) =>
    Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean } | undefined)?.disabled) ||
    Boolean((el as HostNode).props.disabled);
  const notice = () => screen.queryByTestId('queue-notice');
  const noticeAnnouncedTimes = (copy: string) => announced().filter((m) => m === copy).length;

  it('UX-AC-7: All lists B\'s ready 015 under "Being made" with "With E2E Staff B", "Ready 9 min" and "Take over", no Mark served; My queue hides it', async () => {
    mockDb.rows = [C15, N16];
    await mount();
    expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
    expect(screen.queryByTestId('queue-takeover-tea-015')).toBeNull();

    await all();
    const made = screen.getByRole('header', { name: 'Being made, 1 token' });
    const ord = orderOf(rootOf(made));
    expect(ord(made)).toBeLessThan(ord(card('tea', '015')));
    expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('With E2E Staff B');
    expect(within(card('tea', '015')).getByText('Ready 9 min')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-action-tea-015')).toBeNull();
    expect(within(card('tea', '015')).queryByText(/^Mark (ready|served)$/)).toBeNull();
    const summary = within(card('tea', '015')).getByLabelText(/^Token 0 1 5, /);
    expect(summary.props.accessibilityLabel).toBe(
      'Token 0 1 5, E2E Member 15, Ginger, warm, ready, with E2E Staff B, checked in 10:18 am, ready 9 minutes.',
    );

    const btn = takeOver('tea', '015');
    expect(textOf(btn)).toBe('Take over');
    expect(btn.props.accessibilityRole).toBe('button');
    expect(btn.props.accessibilityLabel).toBe('Take over token 0 1 5 from E2E Staff B');
    expect(isDisabled(btn)).toBe(false);
    expect(size(btn, 'Height')).toBeGreaterThanOrEqual(48);
    expect(flat(btn).backgroundColor).toBe(colors.paper);
    expect(flat(btn).borderColor).toBe(colors.green);
    expect(contains(card('tea', '015'), btn)).toBe(true);
    // TalkBack order inside the card: summary → Take over → "⋯".
    const more = within(card('tea', '015')).getByLabelText('More for token 0 1 5');
    expect(ord(summary)).toBeLessThan(ord(btn));
    expect(ord(btn)).toBeLessThan(ord(more));
    // A New card never carries Take over.
    expect(screen.queryByTestId('queue-takeover-tea-016')).toBeNull();
    expect(requests()).toBe(0);
  });

  it('UX-AC-7: a colleague without a visible name → label "… from another staff member"; a colleague\'s shake on the Shake tab', async () => {
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(25 * MIN),
      shake_state: 'preparing',
      shake_queued_at: ago(6 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_state_changed_at: ago(4 * MIN),
      shake_owner_id: B_ID,
      shake_owner_name: 'E2E Staff B',
      shake_is_mine: false,
      shake_owner_since: ago(4 * MIN),
    });
    mockDb.rows = [{ ...C15, tea_owner_name: null }, S20];
    await mount();
    await all();
    expect(takeOver('tea', '015').props.accessibilityLabel).toBe('Take over token 0 1 5 from another staff member');
    await press(tab('shake'));
    const s = takeOver('shake', '020');
    expect(s.props.accessibilityLabel).toBe('Take over token 0 2 0 from E2E Staff B');
    expect(contains(card('shake', '020'), s)).toBe(true);
    expect(screen.queryByTestId('queue-action-shake-020')).toBeNull();
  });

  it('UX-AC-8: Take over → sheet → Take over (2 taps, 1 request) → "✓ Yours", "You took this over", toast, one vibration, focus on the primary, then "Mark served"', async () => {
    mockDb.rows = [C15, N16];
    await mount();
    await all();
    await advance(100);
    const r = reads();

    await press(takeOver('tea', '015')); // tap 1
    await advance(200);
    expect(textOf(screen.getByTestId('takeover-title'))).toBe('Take over token 015 from E2E Staff B?');
    expect(screen.getByText("E2E Staff B's phone will stop showing it. You will finish it: mark it served.")).toBeOnTheScreen();
    expect(textOf(screen.getByTestId('takeover-keep'))).toBe('Keep with E2E Staff B');
    expect(requests()).toBe(0);

    answerNext(okTakeover(15, 'ready'));
    mockDb.rows = [{ ...C15, tea_owner_id: ME_ID, tea_owner_name: 'E2E Staff', tea_is_mine: true, tea_owner_since: new Date(T0).toISOString() }, N16];
    await press(screen.getByTestId('takeover-confirm')); // tap 2
    expect(requests()).toBe(1);
    expect(Object.keys(bodyOf(0)!).sort()).toEqual(['action', 'expectedOwnerId', 'idempotencyKey', 'orderId']);
    expect(bodyOf(0)).toEqual({ action: 'takeover', orderId: teaId(15), expectedOwnerId: B_ID, idempotencyKey: expect.any(String) });
    expect(reads()).toBe(r + 1);

    // Sheet closed; the card stays in place under "Being made", now this phone's.
    expect(screen.queryByTestId('takeover-title')).toBeNull();
    expect(screen.getByRole('header', { name: 'Being made, 1 token' })).toBeOnTheScreen();
    expect(cardOrder('tea')).toEqual(['015', '016']);
    expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('You took this over');
    expect(textOf(primary('tea', '015'))).toBe('✓ Yours');
    expect(screen.queryByTestId('queue-takeover-tea-015')).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    const toast = screen.getByText('Token 015 is yours now.');
    expect(inLiveRegion(toast) || announced().includes('Token 015 is yours now.')).toBe(true);
    expect(focusNodes().some((n) => /^(Yours|Mark served), token 0 1 5$/.test(nodeLabel(n)))).toBe(true);

    await advance(800);
    expect(textOf(primary('tea', '015'))).toBe('Mark served');
    expect(primary('tea', '015')).toBeEnabled();
    expect(within(card('tea', '015')).getByText(/You took this over/)).toBeOnTheScreen();
    // 016 is now held back by 015.
    expect(textOf(primary('tea', '016'))).toBe('Finish token 015 first');
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(requests()).toBe(1);
  });

  it('UX-AC-22: the sheet traps focus; Keep and hardware back close it and focus returns to "Take over"; nothing sent', async () => {
    mockDb.rows = [C15, N16];
    await mount();
    await all();
    await press(takeOver('tea', '015'));
    await advance(300);
    const title = screen.getByTestId('takeover-title');
    expect(ancestors(title).some((n) => n.props.accessibilityViewIsModal === true)).toBe(true);
    expect(focused().some((t) => t.includes('Take over token 015 from E2E Staff B?'))).toBe(true);
    sendEvent.mockClear();
    setFocus.mockClear();
    await press(screen.getByTestId('takeover-keep'));
    await advance(300);
    expect(screen.queryByTestId('takeover-title')).toBeNull();
    expect(focusNodes().some((n) => nodeLabel(n) === 'Take over token 0 1 5 from E2E Staff B')).toBe(true);

    await press(takeOver('tea', '015'));
    await advance(300);
    sendEvent.mockClear();
    setFocus.mockClear();
    const modal = ancestors(screen.getByTestId('takeover-title')).find((n) => n.type === 'Modal');
    await act(async () => {
      (modal!.props.onRequestClose as () => void)();
    });
    await advance(300);
    expect(screen.queryByTestId('takeover-title')).toBeNull();
    expect(focusNodes().some((n) => nodeLabel(n) === 'Take over token 0 1 5 from E2E Staff B')).toBe(true);
    expect(requests()).toBe(0);
    expect(announced()).toEqual([]);
  });

  it('UX-AC-9: holding 011, every Take over is disabled with "Finish token 011 first." and opens nothing; offline: disabled + offline line (UX-AC-19)', async () => {
    mockDb.rows = [M11, C15, N16];
    await mount();
    await all();
    const btn = takeOver('tea', '015');
    expect(isDisabled(btn)).toBe(true);
    expect(textOf(btn)).toBe('Take over');
    expect(flat(btn).backgroundColor).toBe(colors.line);
    expect(within(card('tea', '015')).getByText('Finish token 011 first.')).toBeOnTheScreen();
    await press(btn);
    await advance(300);
    expect(screen.queryByTestId('takeover-title')).toBeNull();
    expect(requests()).toBe(0);
    await screen.unmount();

    mockDb.rows = [C15, N16];
    await mount();
    await all();
    await goOffline();
    const off = takeOver('tea', '015');
    expect(isDisabled(off)).toBe(true);
    expect(within(card('tea', '015')).getByText(OFFLINE_REASON)).toBeOnTheScreen();
    await press(off);
    await advance(300);
    expect(screen.queryByTestId('takeover-title')).toBeNull();
    expect(requests()).toBe(0);
  });

  it('UX-AC-9: the double answers open_token_exists → "Finish token 011 first. Nothing was changed." in the sheet, focused; one re-read; Keep closes', async () => {
    mockDb.rows = [C15, N16];
    await mount();
    await all();
    await advance(100);
    const r = reads();
    await press(takeOver('tea', '015'));
    await advance(200);
    answerNext(refusal(409, 'open_token_exists', { tokenNo: 11, kind: 'tea', orderId: teaId(11), centerId: CENTER, centerName: 'E2E Center' }));
    mockDb.rows = [M11, C15, N16];
    await press(screen.getByTestId('takeover-confirm'));
    const copy = 'Finish token 011 first. Nothing was changed.';
    const line = screen.getByText(copy);
    expect(inLiveRegion(line)).toBe(false);
    expect(focused().some((t) => t.includes(copy))).toBe(true);
    expect(announced()).toEqual([]);
    expect(reads()).toBe(r + 1);
    expect(vibrate).not.toHaveBeenCalled();
    await press(screen.getByTestId('takeover-keep'));
    await advance(300);
    expect(screen.queryByTestId('takeover-title')).toBeNull();
    expect(isDisabled(takeOver('tea', '015'))).toBe(true);
    expect(within(card('tea', '015')).getByText('Finish token 011 first.')).toBeOnTheScreen();
    expect(requests()).toBe(1);
  });

  it.each([
    ['E2E Staff A', 'Token 015 was taken over by E2E Staff A.'],
    [null, 'Token 015 was taken over by another staff member.'],
  ] as const)(
    'UX-AC-10: a read shows my 015 taken over (%s) → card leaves without a beat; sticky polite notice "%s"; the next New card arms',
    async (name, copy) => {
      mockDb.rows = [Y15, N16, N17];
      await mount();
      expect(screen.getByRole('header', { name: 'Your token' })).toBeOnTheScreen();
      expect(textOf(primary('tea', '016'))).toBe('Finish token 015 first');
      sendEvent.mockClear();
      setFocus.mockClear();

      mockDb.rows = [takenBy(Y15, A_ID, name), N16, N17];
      await advance(2000);
      // Gone at once, no "✓" beat, no vibration.
      expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
      expect(screen.queryByText(/^✓/, HIDDEN_OK)).toBeNull();
      expect(vibrate).not.toHaveBeenCalled();
      // The notice: polite, never focused.
      const n = screen.getByTestId('queue-notice');
      expect(textOf(n)).toBe(copy);
      expect(inLiveRegion(n)).toBe(true);
      expect(focused().some((t) => t.includes(copy))).toBe(false);
      expect(noticeAnnouncedTimes(copy)).toBeLessThanOrEqual(1);
      // The next New card arms: disabled for 800 ms, then "Start preparing".
      expect(textOf(primary('tea', '016'))).toBe('Start preparing');
      expect(isDisabled(primary('tea', '016'))).toBe(true);
      await advance(850);
      expect(isDisabled(primary('tea', '016'))).toBe(false);

      // Sticky: no 8 s timer, stays across later polls, shown once.
      await advance(12_000);
      expect(screen.getAllByTestId('queue-notice')).toHaveLength(1);
      expect(textOf(screen.getByTestId('queue-notice'))).toBe(copy);
      expect(noticeAnnouncedTimes(copy)).toBeLessThanOrEqual(1);
      expect(screen.queryByText('Token 015 is no longer in the queue.')).toBeNull();
      // Until the next tap on the Queue.
      await press(tab('shake'));
      expect(notice()).toBeNull();
      expect(screen.queryByText(copy)).toBeNull();
      expect(requests()).toBe(0);
    },
  );

  // 11 B8 (Android run 51457514570, staff-takeover step 2): the own-tap rule above covers taps that END this phone's
  // token (Mark served, own cancel) and the stale-tap `not_owner` line. An own Start or Mark ready leaves the token
  // open and this phone's, so a colleague's takeover seen by a read a few seconds later is still a background change:
  // the sticky notice shows (ux §2h, UX-AC-10), however soon after the own tap.
  it.each([
    ['Start', 'queued'],
    ['Mark ready', 'preparing'],
  ] as const)(
    'UX-AC-10 within 10 s of own %s: a read shows my token taken over by E2E Staff A → card leaves, sticky notice "Token 016 was taken over by E2E Staff A."',
    async (_tap, from) => {
      const mine = (state: 'preparing' | 'ready') => ({
        ...N16,
        tea_state: state,
        tea_preparing_at: new Date(T0).toISOString(),
        tea_ready_at: state === 'ready' ? new Date(T0).toISOString() : null,
        tea_state_changed_at: new Date(T0).toISOString(),
        tea_owner_id: ME_ID,
        tea_owner_name: 'E2E Staff',
        tea_is_mine: true,
        tea_owner_since: new Date(T0).toISOString(),
      });
      mockDb.rows = from === 'queued' ? [N16, N17] : [mine('preparing'), N17];
      await mount();
      await advance(100);
      const after = from === 'queued' ? mine('preparing') : mine('ready');
      answerNext(okAdvance(16, 'tea', after.tea_state));
      mockDb.rows = [after, N17];
      await press(primary('tea', '016'));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: from === 'queued' ? 'start' : 'step', orderId: teaId(16) });
      await advance(900); // the "✓" beat ends; the token is this phone's open token
      expect(screen.getByRole('header', { name: 'Your token' })).toBeOnTheScreen();
      expect(textOf(primary('tea', '016'))).toBe(after.tea_state === 'ready' ? 'Mark served' : 'Mark ready');

      // A colleague takes it over 1–2 s later (well inside 10 s of the own tap); the next poll shows it.
      mockDb.rows = [takenBy(after, A_ID, 'E2E Staff A'), N17];
      await advance(2000);
      const copy = 'Token 016 was taken over by E2E Staff A.';
      expect(screen.queryByTestId('queue-card-tea-016')).toBeNull();
      const n = screen.getByTestId('queue-notice');
      expect(textOf(n)).toBe(copy);
      expect(inLiveRegion(n)).toBe(true);
      expect(focused().some((t) => t.includes(copy))).toBe(false);
      // Sticky past the 10 s mark and later polls.
      await advance(12_000);
      expect(textOf(screen.getByTestId('queue-notice'))).toBe(copy);
      expect(requests()).toBe(1);
    },
  );

  it('UX-AC-10 stale tap: Mark served answered not_owner → card line "Token 015 was taken over by E2E Staff A." focused, no notice; the card leaves My queue after the beat', async () => {
    mockDb.rows = [Y15, N16];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'not_owner', { tokenNo: 15 }));
    mockDb.rows = [takenBy(Y15, A_ID, 'E2E Staff A'), N16];
    await press(primary('tea', '015'));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({ action: 'step', orderId: teaId(15), expectedState: 'ready', idempotencyKey: expect.any(String) });
    expect(reads()).toBe(r + 1);
    const copy = 'Token 015 was taken over by E2E Staff A.';
    const line = screen.getByTestId('queue-card-line-tea-015');
    expect(textOf(line)).toBe(copy);
    expect(screen.getAllByText(copy)).toHaveLength(1);
    expect(inLiveRegion(line)).toBe(false);
    expect(focused().some((t) => t.includes(copy))).toBe(true);
    expect(notice()).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
    await advance(900);
    expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
    expect(notice()).toBeNull();
    expect(screen.queryByText(copy)).toBeNull();
  });

  it('UX-AC-11 (My queue): Start answered state_changed, the re-read names the starter → "Already started by E2E Staff B." focused; the card leaves after the beat; 017 arms', async () => {
    mockDb.rows = [N16, N17];
    await mount();
    await advance(100);
    answerNext(refusal(409, 'state_changed', { currentState: 'preparing', tokenNo: 16, visitStatus: 'active' }));
    mockDb.rows = [
      { ...N16, tea_state: 'preparing', tea_preparing_at: new Date(T0).toISOString(), tea_owner_id: B_ID, tea_owner_name: 'E2E Staff B', tea_is_mine: false, tea_owner_since: new Date(T0).toISOString() },
      N17,
    ];
    await press(primary('tea', '016'));
    const copy = 'Already started by E2E Staff B.';
    expect(within(card('tea', '016')).getByText(copy)).toBeOnTheScreen();
    expect(screen.queryByText(/Already updated on another phone/)).toBeNull();
    expect(focused().some((t) => t.includes(copy))).toBe(true);
    expect(announced()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    await advance(900);
    expect(screen.queryByTestId('queue-card-tea-016')).toBeNull();
    expect(textOf(primary('tea', '017'))).toBe('Start preparing');
    expect(isDisabled(primary('tea', '017'))).toBe(false);
    expect(notice()).toBeNull();
  });

  it('UX-AC-14: my open 015 leaves the read (a colleague cancelled it) → "Token 015 is no longer in the queue." (polite, not focused), gone after 8 s', async () => {
    mockDb.rows = [{ ...Y15, tea_state: 'preparing', tea_ready_at: null }, N16];
    await mount();
    mockDb.rows = [N16];
    await advance(2000);
    expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
    const copy = 'Token 015 is no longer in the queue.';
    const n = screen.getByTestId('queue-notice');
    expect(textOf(n)).toBe(copy);
    expect(inLiveRegion(n)).toBe(true);
    expect(focused().some((t) => t.includes(copy))).toBe(false);
    expect(screen.queryByText(/was taken over/)).toBeNull();
    await advance(7000);
    expect(screen.getByText(copy)).toBeOnTheScreen();
    await advance(1500);
    expect(screen.queryByText(copy)).toBeNull();
  });

  it("no background notice when this phone's own tap ended its token: own Mark served on its shake, own cancel (toast only)", async () => {
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(25 * MIN),
      shake_state: 'ready',
      shake_queued_at: ago(6 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_ready_at: ago(MIN),
      shake_state_changed_at: ago(MIN),
      shake_owner_id: ME_ID,
      shake_owner_name: 'E2E Staff',
      shake_is_mine: true,
      shake_owner_since: ago(4 * MIN),
    });
    mockDb.rows = [S20];
    await mount();
    await press(tab('shake'));
    answerNext(okAdvance(20, 'shake', 'served'));
    mockDb.rows = []; // the served shake ends the visit: it leaves staff_queue
    await press(primary('shake', '020'));
    await advance(5000);
    expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
    expect(notice()).toBeNull();
    expect(screen.queryByText(/is no longer in the queue|was taken over/)).toBeNull();
    await screen.unmount();

    // Own cancel of this phone's open 015: toast "Token 015 cancelled.", no "no longer in the queue" notice.
    mockDb.rows = [{ ...Y15, tea_state: 'preparing', tea_ready_at: null }, N16];
    await mount();
    await advance(100);
    await press(screen.getByTestId('queue-more-tea-015'));
    await press(screen.getByRole('button', { name: 'Cancel visit…' }));
    await advance(200);
    await press(screen.getByRole('radio', { name: 'Member left' }));
    answerNext(okCancelVisit(15));
    mockDb.rows = [N16];
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(screen.getByText('Token 015 cancelled.')).toBeOnTheScreen();
    await advance(3000);
    expect(screen.queryByText('Token 015 is no longer in the queue.')).toBeNull();
    expect(screen.queryByText(/was taken over/)).toBeNull();
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 11 B9 reviewer fixes (tester, 24 Dec). ux §2h / UX-AC-10, -14: a background notice is for a change this phone did
  // not make. The B8 rule stamps "own tap" only on a definite answer, so (I-1) a read landing before the answer of an
  // own ending tap (shake Mark served, own cancel) or after no answer that actually committed raises a false
  // "Token … is no longer in the queue."; (N-1) an own takeover suppressed a colleague taking it back within 10 s;
  // (N-2) "keeps the token open" was decided from the last read, not from the request, so Mark served tapped before
  // the post-Mark-ready read counted as Mark ready. Intended fix (orchestrator): stamp when an ending request is sent,
  // keep it on no answer, clear it on a definite refusal other than not_owner / state_changed; a takeover is not an
  // ending tap. (N-6, designer ruling d3d99fd, ux §2e/§13): after no answer, closing the take-over sheet re-reads once
  // at once (no toast, beat or announcement); focus returns as in UX-AC-22.
  // The l.3177 (stale not_owner) / l.3243 (own tap ended it) pins and the 69329ac own Start / Mark ready pins above
  // are unchanged.
  describe('11 B9 review fixes: own ending taps, own takeover, takeover close after no answer', () => {
    const NOTICE_GONE = /is no longer in the queue|was taken over/;
    // This phone's shake 020 (the tea is completed): ready, or preparing.
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(25 * MIN),
      shake_state: 'ready',
      shake_queued_at: ago(6 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_ready_at: ago(MIN),
      shake_state_changed_at: ago(MIN),
      shake_owner_id: ME_ID,
      shake_owner_name: 'E2E Staff',
      shake_is_mine: true,
      shake_owner_since: ago(4 * MIN),
    });
    const S20P = { ...S20, shake_state: 'preparing', shake_ready_at: null, shake_state_changed_at: ago(4 * MIN) };
    const Y15P = { ...Y15, tea_state: 'preparing', tea_ready_at: null };
    const openCancel = async () => {
      await press(screen.getByTestId('queue-more-tea-015'));
      await press(screen.getByRole('button', { name: 'Cancel visit…' }));
      await advance(200);
      await press(screen.getByRole('radio', { name: 'Member left' }));
    };

    it('I-1: own shake Mark served, a read lands BEFORE its answer (visit ended, row gone) → no notice, then none after the answer', async () => {
      mockDb.rows = [S20];
      await mount();
      await press(tab('shake'));
      await advance(100);
      const d = holdNext();
      mockDb.rows = []; // the served shake ends the visit: it leaves staff_queue
      await press(primary('shake', '020'));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'step', orderId: shakeId(20), expectedState: 'ready' });
      const r = reads();
      await advance(2000); // a poll while the request is still in flight
      expect(reads()).toBeGreaterThan(r);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await settle(d, okAdvance(20, 'shake', 'served'));
      await advance(9000);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      expect(requests()).toBe(1);
    });

    it('I-1: own cancel via the sheet, a read lands BEFORE its answer (visit gone) → no notice (not even for its 8 s), toast after the answer', async () => {
      mockDb.rows = [Y15P, N16];
      await mount();
      await advance(100);
      await openCancel();
      const d = holdNext();
      mockDb.rows = [N16];
      await press(screen.getByRole('button', { name: 'Cancel visit' }));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'cancel', visitId: visitId(15) });
      const r = reads();
      await advance(2000);
      expect(reads()).toBeGreaterThan(r);
      expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await settle(d, okCancelVisit(15));
      expect(screen.getByText('Token 015 cancelled.')).toBeOnTheScreen();
      await advance(9000);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
    });

    it('I-1: own shake Mark served with NO answer that actually committed → the next read (row gone) raises no notice', async () => {
      mockDb.rows = [S20];
      await mount();
      await press(tab('shake'));
      await advance(100);
      answerNext(network());
      mockDb.rows = []; // it committed: the visit has ended
      await press(primary('shake', '020'));
      expect(requests()).toBe(1);
      expect(within(card('shake', '020')).getByText(ERROR_RETRY)).toBeOnTheScreen();
      const r = reads();
      await advance(2000);
      expect(reads()).toBeGreaterThan(r);
      expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await advance(9000);
      expect(notice()).toBeNull();
      expect(requests()).toBe(1);
    });

    it('I-1: own cancel with NO answer that actually committed → the next read (visit gone) raises no notice, during or after the sheet', async () => {
      mockDb.rows = [Y15P, N16];
      await mount();
      await advance(100);
      await openCancel();
      answerNext(network());
      mockDb.rows = [N16]; // it committed
      await press(screen.getByRole('button', { name: 'Cancel visit' }));
      expect(requests()).toBe(1);
      expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
      const r = reads();
      await advance(2000);
      expect(reads()).toBeGreaterThan(r);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await press(screen.getByRole('button', { name: 'Keep visit' }));
      await advance(300);
      expect(notice()).toBeNull();
      await advance(9000);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      expect(requests()).toBe(1);
    });

    // Guard (green on arrival; pins the "clear on a definite refusal" half of the fix): a refused ending tap changed
    // nothing, so a colleague's cancel seen right after it is still a background change.
    it('I-1 guard: own shake Mark served refused rate_limited, then a colleague cancels within 10 s → "Token 020 is no longer in the queue."', async () => {
      mockDb.rows = [S20];
      await mount();
      await press(tab('shake'));
      await advance(100);
      answerNext(refusal(429, 'rate_limited'));
      await press(primary('shake', '020'));
      expect(requests()).toBe(1);
      await advance(900);
      expect(card('shake', '020')).toBeOnTheScreen();
      mockDb.rows = [];
      await advance(2000);
      expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
      expect(textOf(screen.getByTestId('queue-notice'))).toBe('Token 020 is no longer in the queue.');
    });

    it('I-1 guard: own cancel refused rate_limited, sheet kept, then a colleague cancels within 10 s → "Token 015 is no longer in the queue."', async () => {
      mockDb.rows = [Y15P, N16];
      await mount();
      await advance(100);
      await openCancel();
      answerNext(refusal(429, 'rate_limited'));
      await press(screen.getByRole('button', { name: 'Cancel visit' }));
      expect(requests()).toBe(1);
      await press(screen.getByRole('button', { name: 'Keep visit' }));
      await advance(300);
      expect(card('tea', '015')).toBeOnTheScreen();
      mockDb.rows = [N16];
      await advance(2000);
      expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
      expect(textOf(screen.getByTestId('queue-notice'))).toBe('Token 015 is no longer in the queue.');
    });

    it('N-1: own takeover of 015, then a colleague takes it again within 10 s → sticky "Token 015 was taken over by E2E Staff A."', async () => {
      mockDb.rows = [C15, N16];
      await mount();
      await all();
      await advance(100);
      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(okTakeover(15, 'ready'));
      const mine = { ...C15, tea_owner_id: ME_ID, tea_owner_name: 'E2E Staff', tea_is_mine: true, tea_owner_since: new Date(T0).toISOString() };
      mockDb.rows = [mine, N16];
      await press(screen.getByTestId('takeover-confirm'));
      expect(requests()).toBe(1);
      await advance(900); // beat over; the read shows 015 as this phone's
      expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('You took this over');
      expect(textOf(primary('tea', '015'))).toBe('Mark served');

      mockDb.rows = [takenBy(mine, A_ID, 'E2E Staff A'), N16];
      await advance(2000); // well inside 10 s of the own takeover
      const copy = 'Token 015 was taken over by E2E Staff A.';
      const n = screen.getByTestId('queue-notice');
      expect(textOf(n)).toBe(copy);
      expect(inLiveRegion(n)).toBe(true);
      expect(focused().some((t) => t.includes(copy))).toBe(false);
      await advance(12_000);
      expect(textOf(screen.getByTestId('queue-notice'))).toBe(copy);
      expect(requests()).toBe(1);
    });

    it('N-2: Mark served tapped before the post-Mark-ready read lands still counts as an ending tap → no notice when the visit leaves', async () => {
      mockDb.rows = [S20P];
      await mount();
      await press(tab('shake'));
      await advance(100);
      const held = holdNextRead(); // the read after the Mark ready answer
      answerNext(okAdvance(20, 'shake', 'ready'));
      await press(primary('shake', '020'));
      expect(bodyOf(0)).toMatchObject({ action: 'step', orderId: shakeId(20), expectedState: 'preparing' });
      await advance(900); // beat over; the confirmed state (ready) shows, the read has not landed
      expect(textOf(primary('shake', '020'))).toBe('Mark served');

      answerNext(okAdvance(20, 'shake', 'served'));
      await press(primary('shake', '020'));
      expect(requests()).toBe(2);
      expect(bodyOf(1)).toMatchObject({ action: 'step', orderId: shakeId(20), expectedState: 'ready' });
      // The held read (taken after Mark ready) lands now, then the next poll shows the visit gone.
      await act(async () => {
        held.resolve({ data: [{ ...S20 }], error: null });
      });
      await flush();
      mockDb.rows = [];
      await advance(2000);
      expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await advance(9000);
      expect(notice()).toBeNull();
    });

    it('N-6: no answer in the take-over sheet, Keep stays enabled; Keep closes → one read at once (no poll wait), no toast/beat/announcement; focus back to "Take over"; a new confirm sends a new key', async () => {
      mockDb.rows = [C15, N16];
      await mount();
      await all();
      await advance(100);
      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(network());
      await press(screen.getByTestId('takeover-confirm'));
      expect(requests()).toBe(1);
      expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
      expect(isDisabled(screen.getByTestId('takeover-keep'))).toBe(false);
      const r = reads();
      sendEvent.mockClear();
      setFocus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
      await press(screen.getByTestId('takeover-keep'));
      expect(reads()).toBe(r + 1); // at once, not on the 2 s poll
      await advance(300);
      expect(screen.queryByTestId('takeover-title')).toBeNull();
      expect(reads()).toBe(r + 1);
      expect(focusNodes().some((n) => nodeLabel(n) === 'Take over token 0 1 5 from E2E Staff B')).toBe(true);
      expect(announced()).toEqual([]);
      expect(screen.queryByText(/is yours now/)).toBeNull();
      expect(screen.queryByText('✓ Yours', HIDDEN_OK)).toBeNull();
      expect(vibrate).not.toHaveBeenCalled();
      expect(notice()).toBeNull();

      // The retry key was dropped with the sheet: a new confirm is a new request with a new key.
      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(okTakeover(15, 'ready'));
      await press(screen.getByTestId('takeover-confirm'));
      expect(requests()).toBe(2);
      expect((bodyOf(1) as { idempotencyKey: string }).idempotencyKey).not.toBe((bodyOf(0) as { idempotencyKey: string }).idempotencyKey);
    });

    it('N-6: no answer, the takeover had landed; hardware back closes → one read at once shows it mine ("You took this over"), no toast/beat/vibration/announcement; focus to the card summary', async () => {
      mockDb.rows = [C15, N16];
      await mount();
      await all();
      await advance(100);
      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(network());
      mockDb.rows = [
        { ...C15, tea_owner_id: ME_ID, tea_owner_name: 'E2E Staff', tea_is_mine: true, tea_owner_since: new Date(T0).toISOString() },
        N16,
      ];
      await press(screen.getByTestId('takeover-confirm'));
      expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
      const r = reads();
      sendEvent.mockClear();
      setFocus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
      const modal = ancestors(screen.getByTestId('takeover-title')).find((x) => x.type === 'Modal');
      await act(async () => {
        (modal!.props.onRequestClose as () => void)();
      });
      await flush();
      expect(reads()).toBe(r + 1);
      await advance(300);
      expect(screen.queryByTestId('takeover-title')).toBeNull();
      expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('You took this over');
      expect(textOf(primary('tea', '015'))).toBe('Mark served');
      expect(screen.queryByText('✓ Yours', HIDDEN_OK)).toBeNull();
      expect(screen.queryByText(/is yours now/)).toBeNull();
      expect(vibrate).not.toHaveBeenCalled();
      expect(announced()).toEqual([]);
      expect(notice()).toBeNull();
      expect(focusNodes().some((n) => /^Token 0 1 5, /.test(nodeLabel(n)))).toBe(true);
      expect(requests()).toBe(1);
    });

    it('N-6: the header Close after no answer also re-reads at once; Keep WITHOUT a no answer reads nothing extra', async () => {
      mockDb.rows = [C15, N16];
      await mount();
      await all();
      await advance(100);
      // Plain open → Keep: nothing sent, no extra read.
      await press(takeOver('tea', '015'));
      await advance(200);
      const r0 = reads();
      await press(screen.getByTestId('takeover-keep'));
      await advance(300);
      expect(reads()).toBe(r0);

      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(network());
      await press(screen.getByTestId('takeover-confirm'));
      const r = reads();
      await press(screen.getByRole('button', { name: 'Close' }));
      expect(reads()).toBe(r + 1);
      await advance(300);
      expect(screen.queryByTestId('takeover-title')).toBeNull();
      expect(focusNodes().some((n) => nodeLabel(n) === 'Take over token 0 1 5 from E2E Staff B')).toBe(true);
    });
  });

  // 11 B9 re-review (diff 042d201..e002c19). IR-1 Important: the own-tap stamp is set when an ending request is sent
  // and lasts ACTED_MS = 10 s, the same as QUEUE_ACTION_TIMEOUT_MS. On a black-holed link (D-53) the request only gives
  // up at 10 s ("no answer") and the polls fail too, so the first good read comes after the stamp has run out and must
  // still not raise "Token … is no longer in the queue." for this phone's own (possibly committed) tap. NR-1 (nit,
  // UX-AC-22): after an unconfirmed take-over close, focus goes where the re-read leaves the card — its summary if the
  // card is now this phone's — not to the "Take over" the read is about to remove.
  describe('11 B9 re-review: timeout path (IR-1) and focus after the unconfirmed close (NR-1)', () => {
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(25 * MIN),
      shake_state: 'ready',
      shake_queued_at: ago(6 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_ready_at: ago(MIN),
      shake_state_changed_at: ago(MIN),
      shake_owner_id: ME_ID,
      shake_owner_name: 'E2E Staff',
      shake_is_mine: true,
      shake_owner_since: ago(4 * MIN),
    });
    const Y15P = { ...Y15, tea_state: 'preparing', tea_ready_at: null };
    const NOTICE_GONE = /is no longer in the queue|was taken over/;
    // The link is black-holed: the request never answers (its own 10 s limit ends it) and the polls fail meanwhile.
    const blackHole = () => {
      holdNext();
      for (let i = 0; i < 6; i += 1) failNextRead();
    };
    // The link returns at ~12 s: the remaining failures are dropped, the next poll is a good read.
    const linkBack = async (rows: Record<string, unknown>[]) => {
      mockDb.next = [];
      mockDb.rows = rows;
      await advance(2500);
    };

    it('IR-1: own shake Mark served times out (10 s, no answer) while reads fail; the first good read at ~12 s shows the visit gone → no notice', async () => {
      mockDb.rows = [S20];
      await mount();
      await press(tab('shake'));
      await advance(100);
      blackHole();
      await press(primary('shake', '020'));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'step', orderId: shakeId(20), expectedState: 'ready' });
      await advance(10_000); // QUEUE_ACTION_TIMEOUT_MS: "no answer"
      expect(within(card('shake', '020')).getByText(ERROR_RETRY)).toBeOnTheScreen();
      expect(notice()).toBeNull();
      await linkBack([]); // it had committed: the served shake ended the visit
      expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await advance(9000);
      expect(notice()).toBeNull();
      expect(requests()).toBe(1);
    });

    it('IR-1: own cancel via the sheet times out (10 s, no answer) while reads fail; the first good read at ~12 s shows the visit gone → no notice, during or after the sheet', async () => {
      mockDb.rows = [Y15P, N16];
      await mount();
      await advance(100);
      await press(screen.getByTestId('queue-more-tea-015'));
      await press(screen.getByRole('button', { name: 'Cancel visit…' }));
      await advance(200);
      await press(screen.getByRole('radio', { name: 'Member left' }));
      blackHole();
      await press(screen.getByRole('button', { name: 'Cancel visit' }));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'cancel', visitId: visitId(15) });
      await advance(10_000);
      expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
      expect(notice()).toBeNull();
      await linkBack([N16]); // it had committed
      expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await press(screen.getByRole('button', { name: 'Keep visit' }));
      await advance(9000);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      expect(requests()).toBe(1);
    });

    it('NR-1: unconfirmed take-over close, the re-read lands later (1 s) and shows the token mine → focus on the card summary, never on "Take over"', async () => {
      mockDb.rows = [C15, N16];
      await mount();
      await all();
      await advance(100);
      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(network());
      await press(screen.getByTestId('takeover-confirm'));
      expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
      const reread = holdNextRead();
      const r = reads();
      sendEvent.mockClear();
      setFocus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
      await press(screen.getByTestId('takeover-keep'));
      expect(reads()).toBe(r + 1); // the re-read is under way
      await advance(1000); // past the 150 ms sheet focus delay, the read still in flight
      await act(async () => {
        reread.resolve({
          data: [
            { ...C15, tea_owner_id: ME_ID, tea_owner_name: 'E2E Staff', tea_is_mine: true, tea_owner_since: new Date(T0).toISOString() },
            { ...N16 },
          ],
          error: null,
        });
      });
      await flush();
      await advance(300);
      expect(screen.queryByTestId('takeover-title')).toBeNull();
      expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('You took this over');
      expect(focusNodes().some((n) => /^Token 0 1 5, /.test(nodeLabel(n)))).toBe(true);
      expect(focusNodes().some((n) => nodeLabel(n) === 'Take over token 0 1 5 from E2E Staff B')).toBe(false);
      expect(announced()).toEqual([]);
      expect(vibrate).not.toHaveBeenCalled();
      expect(requests()).toBe(1);
    });
  });

  // 11 B9 delta re-review (042d201..153774e). IR-1 Important, only partly closed: the own-tap rule is clock-based
  // (ACTED_MS = 10 s from the no-answer re-stamp). On a real black-holed link the polls do not fail at once (4c571ee used
  // failNextRead): each hangs until timedFetch's 10 s limit (D-53) and useStaffQueue skips ticks while a read is in
  // flight, so the first good read can land well over 10 s after the stamp. Ruling (orchestrator, owner default 22 Dec
  // 23:09): the rule becomes read-based as well — the first good read whose start is after the own tap (no good read has
  // completed since it) raises no "no longer in the queue" notice for this phone's own ending tap, in addition to the
  // 10 s rule; a colleague's takeover seen on a later read still raises the notice (B8 unchanged). Here a hung read is
  // held, then ended at its 10 s limit as a failed read; the link comes back just after a poll started, so that poll
  // hangs too and the next one is the first good read. Ticks run every 2000 ms from mount, i.e. 1900 ms + k × 2000 ms
  // after the tap below. The NR-1 poll-in-flight focus race is a logged follow-up and is not pinned here.
  describe('11 B9 delta re-review: IR-1 with hanging reads (read-based own-tap rule)', () => {
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(25 * MIN),
      shake_state: 'ready',
      shake_queued_at: ago(6 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_ready_at: ago(MIN),
      shake_state_changed_at: ago(MIN),
      shake_owner_id: ME_ID,
      shake_owner_name: 'E2E Staff',
      shake_is_mine: true,
      shake_owner_since: ago(4 * MIN),
    });
    const Y15P = { ...Y15, tea_state: 'preparing', tea_ready_at: null };
    const NOTICE_GONE = /is no longer in the queue|was taken over/;
    // timedFetch ends a hung read at its 10 s limit; the hook sees a failed read.
    const timeOut = async (d: Deferred<ReadResult>) => {
      await act(async () => {
        d.resolve({ data: null, error: { name: 'AbortError', message: 'Aborted' } });
      });
      await flush();
    };
    // Black-holed link from the tap (t = 0): the request never answers (the app's 10 s limit ends it); the poll at
    // t = 1900 hangs until t = 11 800 (ended as a failed read); the poll at t = 11 900 was sent on the dead link and
    // hangs until t = 21 800 although the link is back at t = 12 000; the poll at t = 21 900 is the first good read,
    // 11.9 s after the no-answer stamp at t = 10 000 (outside the 10 s rule) and 21.9 s after the tap. Assumes the
    // action was sent at t = 0 with the poll ticks at 1900 + k × 2000 ms.
    const hangThenLinkBack = async (r0: number, afterNoAnswer: () => void, rowsBack: Record<string, unknown>[]) => {
      const a = holdNextRead();
      const b = holdNextRead();
      return {
        a,
        b,
        run: async () => {
          await advance(10_000); // t = 10 000: QUEUE_ACTION_TIMEOUT_MS, "no answer"; read A in flight since t = 1900
          afterNoAnswer();
          expect(reads()).toBe(r0 + 1);
          await advance(1800); // t = 11 800
          await timeOut(a);
          await advance(200); // t = 12 000: the tick at t = 11 900 sent read B on the dead link
          expect(reads()).toBe(r0 + 2);
          mockDb.rows = rowsBack; // the link is back; the tap had committed
          await advance(9800); // t = 21 800: B still hung (ticks at 13 900 … 21 900 skipped)
          expect(reads()).toBe(r0 + 2);
          await timeOut(b);
          await advance(200); // t = 22 000: the tick at t = 21 900 is the first good read since the tap
          expect(reads()).toBe(r0 + 3);
        },
      };
    };

    it('IR-1 hanging reads: own shake Mark served gets no answer; polls hang (not fail) past 10 s, the link returns just after a poll started; the first good read (~11.9 s after the no-answer stamp) shows the visit gone → no notice', async () => {
      mockDb.rows = [S20];
      await mount();
      await press(tab('shake'));
      await advance(100);
      const r0 = reads();
      holdNext();
      const h = await hangThenLinkBack(
        r0,
        () => {
          expect(within(card('shake', '020')).getByText(ERROR_RETRY)).toBeOnTheScreen();
          expect(notice()).toBeNull();
        },
        [],
      );
      await press(primary('shake', '020'));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'step', orderId: shakeId(20), expectedState: 'ready' });
      await h.run();
      expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await advance(9000);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      expect(requests()).toBe(1);
    });

    it('IR-1 hanging reads: own cancel via the sheet gets no answer, the sheet stays open; polls hang past 10 s, the link returns just after a poll started; the first good read shows the visit gone → no notice, while the sheet is open or after it closes', async () => {
      mockDb.rows = [Y15P, N16];
      await mount();
      await advance(100);
      await press(screen.getByTestId('queue-more-tea-015'));
      await press(screen.getByRole('button', { name: 'Cancel visit…' }));
      await advance(200);
      await press(screen.getByRole('radio', { name: 'Member left' }));
      await advance(1800); // the tap lands 100 ms after a tick, as in the other two cases (ticks at 1900 + k × 2000)
      const r0 = reads();
      holdNext();
      const h = await hangThenLinkBack(
        r0,
        () => {
          expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
          expect(notice()).toBeNull();
        },
        [N16],
      );
      await press(screen.getByRole('button', { name: 'Cancel visit' }));
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'cancel', visitId: visitId(15) });
      await h.run();
      expect(screen.getByRole('button', { name: 'Keep visit' })).toBeOnTheScreen(); // the sheet is still open
      expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await press(screen.getByRole('button', { name: 'Keep visit' }));
      await advance(9000);
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      expect(requests()).toBe(1);
    });

    it('IR-1 guard: after the first good read since an unanswered own Mark served already shows the token still mine, a later read showing it taken over by E2E Staff A still raises the sticky takeover notice', async () => {
      mockDb.rows = [S20];
      await mount();
      await press(tab('shake'));
      await advance(100);
      const r0 = reads();
      holdNext();
      const h = await hangThenLinkBack(
        r0,
        () => {
          expect(notice()).toBeNull();
        },
        [S20], // the Mark served never reached the server: still ready and this phone's
      );
      await press(primary('shake', '020'));
      expect(requests()).toBe(1);
      await h.run();
      expect(card('shake', '020')).toBeOnTheScreen();
      expect(notice()).toBeNull();
      // A colleague takes 020 over; the next poll (t = 23 900) shows it.
      mockDb.rows = [
        { ...S20, shake_owner_id: A_ID, shake_owner_name: 'E2E Staff A', shake_is_mine: false, shake_owner_since: new Date(Date.now()).toISOString() },
      ];
      await advance(2000);
      expect(reads()).toBe(r0 + 4);
      const copy = 'Token 020 was taken over by E2E Staff A.';
      const n = screen.getByTestId('queue-notice');
      expect(textOf(n)).toBe(copy);
      expect(inLiveRegion(n)).toBe(true);
      await advance(12_000);
      expect(textOf(screen.getByTestId('queue-notice'))).toBe(copy);
      expect(requests()).toBe(1);
    });
  });

  // R1.1 follow-up Track B1 (maint 11-queue-polish; ruling architect 25 Dec, owner default).
  // NR-1 (logged 11-B follow-up): after an unconfirmed take-over close, the one read at once must be a read that STARTS
  // after the close. If a poll is in flight when Keep is pressed, that poll predates the close: the screen waits for it,
  // then reads once more (`refresh({ fresh: true })`), and chooses focus from that follow-up read — the card summary if
  // the token is now this phone's, otherwise "Take over". F-1: the own-tap rule is read-based by sequence number, not by
  // clock: a poll that started in the same millisecond as the own Mark served (frozen clock) was sent before the tap and
  // does not answer for it; the first read started after the tap does (rule `readSeq > tapSeq`; the 10 s rule unchanged).
  describe('11 maint queue polish: NR-1 poll in flight at the unconfirmed close; F-1 same-millisecond read', () => {
    const S20 = row(20, {
      tea_state: 'completed',
      tea_queued_at: ago(25 * MIN),
      shake_state: 'ready',
      shake_queued_at: ago(6 * MIN),
      shake_preparing_at: ago(4 * MIN),
      shake_ready_at: ago(MIN),
      shake_state_changed_at: ago(MIN),
      shake_owner_id: ME_ID,
      shake_owner_name: 'E2E Staff',
      shake_is_mine: true,
      shake_owner_since: ago(4 * MIN),
    });
    const NOTICE_GONE = /is no longer in the queue|was taken over/;
    const MINE15 = { ...C15, tea_owner_id: ME_ID, tea_owner_name: 'E2E Staff', tea_is_mine: true, tea_owner_since: new Date(T0).toISOString() };
    const TAKE_LABEL = 'Take over token 0 1 5 from E2E Staff B';
    const summaryFocused = () => focusNodes().some((n) => /^Token 0 1 5, /.test(nodeLabel(n)));
    const takeFocused = () => focusNodes().some((n) => nodeLabel(n) === TAKE_LABEL);

    // Takeover of 015 gets no answer; then a poll starts (t = 2000 from mount) and hangs; Keep is pressed while it is in
    // flight. Returns the held poll and the read count at Keep.
    const keepWithPollInFlight = async (rowsAfter: Record<string, unknown>[]) => {
      mockDb.rows = [C15, N16];
      await mount(); // read 1 at t = 0; ticks at 2000 + k × 2000
      await all();
      await advance(100);
      await press(takeOver('tea', '015'));
      await advance(200);
      answerNext(network());
      await press(screen.getByTestId('takeover-confirm'));
      expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
      const poll = holdNextRead();
      const r0 = reads();
      await advance(1700); // t = 2000: the poll starts and hangs
      expect(reads()).toBe(r0 + 1);
      mockDb.rows = rowsAfter; // what the server holds now
      sendEvent.mockClear();
      setFocus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
      const r = reads();
      await press(screen.getByTestId('takeover-keep'));
      return { poll, r };
    };

    it('NR-1: poll in flight when Keep is pressed after a no answer; the follow-up read shows 015 now mine → focus on the card summary, never on "Take over"', async () => {
      const { poll, r } = await keepWithPollInFlight([MINE15, N16]);
      expect(reads()).toBe(r); // one read in flight: no second request yet
      await advance(1000); // past the 150 ms sheet focus delay; the poll still hangs
      expect(screen.queryByTestId('takeover-title')).toBeNull();
      expect(takeFocused()).toBe(false); // focus waits for a read started after the close
      expect(summaryFocused()).toBe(false);
      await act(async () => {
        poll.resolve({ data: [{ ...C15 }, { ...N16 }], error: null }); // the old poll: still B's (it predates the close)
      });
      await flush();
      expect(reads()).toBe(r + 1); // exactly one follow-up read, at once
      await advance(300);
      expect(textOf(screen.getByTestId('queue-owner-tea-015'))).toBe('You took this over');
      expect(summaryFocused()).toBe(true);
      expect(takeFocused()).toBe(false);
      expect(announced()).toEqual([]);
      expect(vibrate).not.toHaveBeenCalled();
      expect(requests()).toBe(1);
      expect(reads()).toBe(r + 1);
    });

    it('NR-1: poll in flight when Keep is pressed after a no answer; the follow-up read still shows E2E Staff B → focus on "Take over"', async () => {
      const { poll, r } = await keepWithPollInFlight([C15, N16]);
      expect(reads()).toBe(r);
      await advance(1000);
      expect(takeFocused()).toBe(false);
      await act(async () => {
        poll.resolve({ data: [{ ...C15 }, { ...N16 }], error: null });
      });
      await flush();
      expect(reads()).toBe(r + 1);
      await advance(300);
      expect(takeFocused()).toBe(true);
      expect(summaryFocused()).toBe(false);
      expect(announced()).toEqual([]);
      expect(requests()).toBe(1);
    });

    it('F-1: a poll starts in the same millisecond as the own shake Mark served (frozen clock); reads hang past 10 s; the first read started after the tap shows the visit gone → no notice', async () => {
      mockDb.rows = [S20];
      await mount(); // read 1 at t = 0; ticks at 2000 + k × 2000
      await press(tab('shake'));
      const a = holdNextRead();
      const r0 = reads();
      await advance(2000); // t = 2000: poll A starts and hangs
      expect(reads()).toBe(r0 + 1);
      const tapAt = Date.now();
      holdNext(); // the request never answers (black-holed link)
      await press(primary('shake', '020')); // same millisecond as poll A's start
      expect(Date.now()).toBe(tapAt);
      expect(requests()).toBe(1);
      expect(bodyOf(0)).toMatchObject({ action: 'step', orderId: shakeId(20), expectedState: 'ready' });
      await advance(10_000); // t = 12 000: QUEUE_ACTION_TIMEOUT_MS, "no answer" (re-stamp at 12 000)
      expect(reads()).toBe(r0 + 1); // A still in flight: every tick skipped
      expect(notice()).toBeNull();
      await advance(10_100); // t = 22 100: past the 10 s rule from the no-answer stamp
      await act(async () => {
        a.resolve({ data: [{ ...S20 }], error: null }); // A was sent before the tap: 020 still ready and mine
      });
      await flush();
      expect(card('shake', '020')).toBeOnTheScreen();
      expect(notice()).toBeNull();
      mockDb.rows = []; // the tap had committed: the served shake ended the visit
      await advance(1900); // t = 24 000: the first read started after the tap
      expect(reads()).toBe(r0 + 2);
      expect(screen.queryByTestId('queue-card-shake-020')).toBeNull();
      expect(notice()).toBeNull();
      expect(screen.queryByText(NOTICE_GONE)).toBeNull();
      await advance(9000);
      expect(notice()).toBeNull();
      expect(requests()).toBe(1);
    });
  });
});

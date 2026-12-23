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
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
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
const tab = (kind: 'tea' | 'shake') => screen.getByTestId(`queue-tab-${kind}`);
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
  it('FIFO, exact labels, no `90000`/`+91`/balance on screen', async () => {
    // Decoy fields the view never returns: the screen must not render arbitrary row fields.
    mockDb.rows = FULL.map((r) => ({ ...r, phone_e164: `+9190000${String(r.token_no).padStart(5, '0')}`, balance: 7 }));
    await mount();
    expect(mockDb.otherTables).toEqual([]);

    // Tea tab first; strict FIFO by tea_queued_at (not token order); one primary per card; exact pill + action.
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(cardOrder('tea')).toEqual(['014', '012', '013']);
    const expected: Array<[string, string, string]> = [
      ['014', 'In queue', 'Start preparing'],
      ['012', 'Preparing', 'Mark ready'],
      ['013', 'Served, drinking', 'Tea done'],
    ];
    for (const [token, pill, action] of expected) {
      const c = card('tea', token);
      expect(within(c).getByText(pill)).toBeOnTheScreen();
      expect(textOf(primary('tea', token))).toBe(action);
      expect(within(c).getAllByTestId(/^queue-action-/)).toHaveLength(1);
      expect(within(c).getByText(`E2E Member ${Number(token)}`)).toBeOnTheScreen();
      expect(within(c).getByText('Ginger · Warm')).toBeOnTheScreen();
    }
    expect(textOf(tab('tea'))).toBe('Tea · 3');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 orders');
    // Shake badge excludes "Waiting for tea"; the label speaks it.
    expect(textOf(tab('shake'))).toBe('Shake · 2');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 2 orders, 3 waiting for tea');
    const heading = screen.getByLabelText('Tea queue, 3 orders');
    expect(heading.props.accessibilityRole).toBe('header');
    expect(textOf(heading)).toBe('Tea queue');

    // Shake tab: shake queue FIFO by shake_queued_at, then the Waiting section FIFO by tea_queued_at.
    await press(tab('shake'));
    expect(tab('shake').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(cardOrder('shake')).toEqual(['021', '020']);
    expect(screen.queryByTestId('queue-action-shake-021')).toBeNull();
    expect(within(card('shake', '021')).getByText('Preparing')).toBeOnTheScreen();
    expect(textOf(primary('shake', '020'))).toBe('Start preparing');
    expect(within(card('shake', '020')).getByText('In queue')).toBeOnTheScreen();
    expect(within(card('shake', '020')).getByText('Vanilla')).toBeOnTheScreen();
    const shakeHeading = screen.getByLabelText('Shake queue, 2 orders');
    expect(shakeHeading.props.accessibilityRole).toBe('header');
    expect(textOf(shakeHeading)).toBe('Shake queue');
    const waitingHeading = screen.getByText('Waiting for tea · 3');
    const wh = [waitingHeading as unknown as HostNode, ...ancestors(waitingHeading)].find((n) => n.props.accessibilityRole === 'header');
    expect(wh).toBeDefined();
    expect(String(wh!.props.accessibilityLabel ?? textOf(wh))).toMatch(/^Waiting for tea(, 3 visits| · 3)$/);
    const ord = orderOf(rootOf(waitingHeading));
    const waiting = ['014', '012', '013'].map((t) => screen.getByTestId(`waiting-card-${t}`));
    expect(ord(card('shake', '020'))).toBeLessThan(ord(waitingHeading));
    expect(ord(waitingHeading)).toBeLessThan(ord(waiting[0]));
    expect(ord(waiting[0])).toBeLessThan(ord(waiting[1]));
    expect(ord(waiting[1])).toBeLessThan(ord(waiting[2]));
    expect(screen.getByTestId('waiting-action-013')).toBeOnTheScreen();
    expect(screen.queryByTestId('waiting-action-014')).toBeNull();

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

  it('one read after each definite answer: ok, a 4xx refusal and state_changed; the answer is not repeated', async () => {
    mockDb.rows = [V14, V12];
    await mount();
    await advance(100);

    let r = reads();
    answerNext(okAdvance(14, 'tea', 'preparing'));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);

    await advance(900); // past the beat, still before the next poll (t = 1000)
    r = reads();
    answerNext(refusal(409, 'visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' }));
    await press(primary('tea', '012'));
    expect(reads()).toBe(r + 1);

    await advance(2000);
    r = reads();
    answerNext(refusal(409, 'state_changed', { currentState: 'served', tokenNo: 12, visitStatus: 'active' }));
    // 012 is still preparing in the rows; the press sends preparing → ready and the server says served already.
    mockDb.rows = [{ ...V14, tea_state: 'preparing' }, { ...V12, tea_state: 'served' }];
    await press(primary('tea', '012'));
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
    expect(announced()).toEqual(['New tea order, token 0 1 5.']);
    // New cards join at the bottom (FIFO).
    expect(cardOrder('tea')).toEqual(['014', '015']);
    await advance(4000);
    expect(announced()).toEqual(['New tea order, token 0 1 5.']);

    const V16 = row(16, { tea_queued_at: new Date(T0 + 7000).toISOString() });
    const V17 = row(17, { tea_queued_at: new Date(T0 + 7500).toISOString() });
    mockDb.rows = [V14, V15, V16, V17];
    await advance(2000);
    expect(announced()).toEqual(['New tea order, token 0 1 5.', '2 new tea orders.']);

    // Another phone moved 014: the card updates in place, no notice, no announcement.
    mockDb.rows = [{ ...V14, tea_state: 'preparing' }, V15, V16, V17];
    await advance(2000);
    expect(within(card('tea', '014')).getByText('Preparing')).toBeOnTheScreen();
    expect(announced()).toHaveLength(2);

    // A new shake order while the Tea tab shows: not announced (visible tab only).
    mockDb.rows = [{ ...V14, tea_state: 'preparing' }, V15, V16, V17, V20];
    await advance(2000);
    expect(announced()).toHaveLength(2);

    // On the Shake tab a new shake order is announced.
    await press(tab('shake'));
    const V22 = row(22, { tea_state: 'completed', shake_state: 'queued', shake_queued_at: new Date(T0 + 12_000).toISOString() });
    mockDb.rows = [{ ...V14, tea_state: 'preparing' }, V15, V16, V17, V20, V22];
    await advance(2000);
    expect(announced()).toEqual(['New tea order, token 0 1 5.', '2 new tea orders.', 'New shake order, token 0 2 2.']);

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

  it('notice slot: at most one, polite, not focused, between status line and heading, gone after 8 s or the next tap', async () => {
    mockDb.rows = [row(12, { tea_queued_at: ago(4 * MIN) }), row(13, { tea_queued_at: ago(2 * MIN) }), V20];
    await mount();
    const a = holdNext();
    await press(primary('tea', '012'));
    const b = holdNext();
    await press(primary('tea', '013'));
    expect(requests()).toBe(2);
    await press(tab('shake'));

    await settle(a, refusal(429, 'rate_limited'));
    const first = screen.getByText(`Token 012 on the tea counter: ${RATE}`);
    expect(inLiveRegion(first)).toBe(true);

    // A newer notice replaces the older one: one slot.
    await settle(b, refusal(409, 'visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' }));
    expect(screen.queryByText(`Token 012 on the tea counter: ${RATE}`)).toBeNull();
    const notice = screen.getByText('Token 013 on the tea counter: This visit has already ended. Nothing was changed.');
    expect(screen.queryAllByText(/ on the (tea|shake) counter: /)).toHaveLength(1);
    expect(inLiveRegion(notice)).toBe(true);
    // Not focused.
    expect(focused().filter((t) => t.includes('counter:'))).toEqual([]);
    // Tree (TalkBack) order: status line → notice → tab heading.
    const ord = orderOf(rootOf(notice));
    expect(ord(screen.getByText(/^Live · updated /))).toBeLessThan(ord(notice));
    expect(ord(notice)).toBeLessThan(ord(screen.getByLabelText(/^Shake queue, /)));

    // Gone after 8 s.
    await advance(7999);
    expect(screen.queryByText(/ on the tea counter: /)).not.toBeNull();
    await advance(1);
    expect(screen.queryByText(/ on the tea counter: /)).toBeNull();

    // A notice from the shake counter while Tea shows, cleared by the next tap.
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
    const shakeHost = scrollHost(card('shake', '021'));
    expect(shakeHost).not.toBeNull();

    await press(tab('tea'));
    expect(reads()).toBe(r);
    expect(screen.queryByTestId('queue-card-shake-021')).toBeNull();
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

describe('QueueScreen — leaving cards (UX §0 4, §0 9; B4a verifier note)', () => {
  it('a leaving card stays mounted in place for its 800 ms beat after the read already dropped its row', async () => {
    const A = row(12, { tea_state: 'served', tea_queued_at: ago(4 * MIN) });
    const B = row(13, { tea_queued_at: ago(2 * MIN) });
    mockDb.rows = [A, B];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(okAdvance(12, 'tea', 'completed'));
    // The read after the answer no longer lists 012 on the Tea tab (tea completed, shake unlocked).
    mockDb.rows = [{ ...A, tea_state: 'completed', shake_state: 'queued', shake_queued_at: new Date(T0 + 100).toISOString() }, B];
    await press(primary('tea', '012'));
    expect(reads()).toBe(r + 1);

    await advance(400);
    expect(card('tea', '012')).toBeOnTheScreen();
    expect(textOf(primary('tea', '012'))).toBe('✓ Tea done');
    const ord = orderOf(rootOf(card('tea', '012')));
    expect(ord(card('tea', '012'))).toBeLessThan(ord(card('tea', '013')));
    expect(cardOrder('tea')).toEqual(['012', '013']);

    await advance(400);
    expect(screen.queryByTestId('queue-card-tea-012')).toBeNull();
    expect(cardOrder('tea')).toEqual(['013']);

    // Shake served completes the visit: the read returns no row at all; the card still holds its beat.
    const S = row(20, { tea_state: 'completed', shake_state: 'ready', shake_queued_at: ago(MIN), shake_is_mine: true });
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
    const A = row(13, { tea_state: 'served', tea_queued_at: ago(2 * MIN) });
    const B = row(15, { tea_queued_at: ago(1 * MIN) });
    mockDb.rows = [A, B];
    await mount();
    await advance(100);
    answerNext(okAdvance(13, 'tea', 'completed'));
    mockDb.rows = [{ ...A, tea_state: 'completed', shake_state: 'queued', shake_queued_at: new Date(T0 + 100).toISOString() }, B];
    await press(primary('tea', '013'));
    await advance(800);
    expect(screen.queryByTestId('queue-card-tea-013')).toBeNull();
    const last = focusNodes().at(-1);
    expect(last).toBeDefined();
    expect(nodeLabel(last).startsWith('Token 0 1 5,') || nodeText(last).startsWith('015')).toBe(true);
    // The unlocked shake joined the hidden Shake tab: not announced; nothing else announced either.
    expect(announced()).toEqual([]);

    // The only card collapses → focus to the tab heading.
    sendEvent.mockClear();
    setFocus.mockClear();
    answerNext(okAdvance(15, 'tea', 'preparing'));
    mockDb.rows = [{ ...A, tea_state: 'completed', shake_state: 'queued' }, { ...B, tea_state: 'preparing', tea_is_mine: true }];
    await press(primary('tea', '015'));
    await advance(800);
    answerNext(okAdvance(15, 'tea', 'ready'));
    mockDb.rows = [{ ...A, tea_state: 'completed', shake_state: 'queued' }, { ...B, tea_state: 'ready', tea_is_mine: true }];
    await press(primary('tea', '015'));
    await advance(800);
    answerNext(okAdvance(15, 'tea', 'served'));
    mockDb.rows = [{ ...A, tea_state: 'completed', shake_state: 'queued' }, { ...B, tea_state: 'served' }];
    await press(primary('tea', '015'));
    await advance(800);
    sendEvent.mockClear();
    setFocus.mockClear();
    answerNext(okAdvance(15, 'tea', 'completed'));
    mockDb.rows = [
      { ...A, tea_state: 'completed', shake_state: 'queued' },
      { ...B, tea_state: 'completed', shake_state: 'queued', shake_queued_at: new Date(Date.now()).toISOString() },
    ];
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
    expect(screen.getByText('COUNTER')).toBeOnTheScreen();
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

describe('QueueScreen — offline (UX-AC-16)', () => {
  it('offline: banner, greyed pills, disabled + reason, resume without a tap, no auto-send', async () => {
    mockDb.rows = [V14, V12, V13];
    await mount();
    const okAt = T0;
    await goOffline();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByText(`Last updated ${formatClock(okAt)}`)).toBeOnTheScreen();
    // The list stays; every primary and "⋯" disabled; the reason under each primary; pills greyed.
    for (const t of ['014', '012', '013']) {
      expect(primary('tea', t)).toBeDisabled();
      expect(screen.getByTestId(`queue-more-tea-${t}`)).toBeDisabled();
    }
    expect(screen.getAllByText(OFFLINE_REASON)).toHaveLength(3);
    const pill = within(card('tea', '014')).getByText('In queue');
    expect(flat(pill).color).toBe(colors.muted);
    await press(primary('tea', '014'));
    expect(requests()).toBe(0);

    const r = reads();
    await advance(10 * 2000);
    expect(reads()).toBe(r);

    // Reconnect: one read without a tap; nothing sent automatically.
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: true }, V12, V13];
    await goOnline();
    expect(reads()).toBe(r + 1);
    expect(requests()).toBe(0);
    expect(screen.queryByText('No connection')).toBeNull();
    expect(screen.queryAllByText(OFFLINE_REASON)).toHaveLength(0);
    expect(within(card('tea', '014')).getByText('Preparing')).toBeOnTheScreen();
    expect(primary('tea', '014')).not.toBeDisabled();
  });
});

describe('QueueScreen — empty, loading, first-load error (UX-AC-18, §2f)', () => {
  it('empty Tea / Shake copy', async () => {
    mockDb.rows = [];
    await mount();
    expect(screen.getByText('No tea orders right now. New check-ins appear here.')).toBeOnTheScreen();
    await press(tab('shake'));
    expect(screen.getByText('No shake orders right now. A shake joins this queue when its tea is done.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Waiting for tea · /)).toBeNull();
  });

  it('"No shakes to make yet." above the Waiting section when only waiting visits exist', async () => {
    mockDb.rows = [V14];
    await mount();
    await press(tab('shake'));
    const empty = screen.getByText('No shakes to make yet.');
    const heading = screen.getByText('Waiting for tea · 1');
    const ord = orderOf(rootOf(empty));
    expect(ord(empty)).toBeLessThan(ord(heading));
    expect(screen.queryByText('No shake orders right now. A shake joins this queue when its tea is done.')).toBeNull();
    expect(screen.getByTestId('waiting-card-014')).toBeOnTheScreen();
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

describe('QueueScreen — refusal copy at its place (UX §7, UX-AC-19 render, UX-AC-24)', () => {
  /** Copy at card 014's place: after its primary, before the next card (012); focused; not live; no notice. */
  const expectAtCardPlace = (copy: string) => {
    const el = screen.getByText(copy);
    const ord = orderOf(rootOf(el));
    expect(ord(el)).toBeGreaterThan(ord(primary('tea', '014')));
    expect(ord(el)).toBeLessThan(ord(card('tea', '012')));
    expect(inLiveRegion(el)).toBe(false);
    expect(focused().some((t) => t.includes(copy))).toBe(true);
    expect(announced()).toEqual([]);
    expect(screen.queryByText(/ on the (tea|shake) counter: /)).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
  };

  it('not_found → "Token 014 isn\'t in the queue any more." + one re-read; rate_limited → 02 copy', async () => {
    mockDb.rows = [V14, V12];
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
    mockDb.rows = [V14, V12];
    await mount();
    answerNext(refusal(status, code, extra));
    await press(primary('tea', '014'));
    expectAtCardPlace(copy);
    expect(onAccessChanged).not.toHaveBeenCalled();
  });

  it('state_changed renders the card info line ("Already updated on another phone. Now: Preparing.")', async () => {
    mockDb.rows = [V14, V12];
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
    mockDb.rows = [V14, V12];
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
    for (const k of ['tea', 'shake'] as const) {
      expect(flat(tab(k)).height).toBeUndefined();
      expect(size(tab(k), 'Height')).toBeGreaterThanOrEqual(64);
      expect(within(tab(k)).getByText(k === 'tea' ? 'Tea · 3' : 'Shake · 0').props.maxFontSizeMultiplier).toBe(1.3);
    }
    // Tokens never wrap (capped at 1.5); names and headings wrap.
    for (const t of ['014', '012', '013']) {
      expect(within(card('tea', t)).getByText(t).props.maxFontSizeMultiplier).toBe(1.5);
    }
    const name = within(card('tea', '014')).getByText(longName);
    expect(name.props.numberOfLines ?? 0).toBe(0);
    expect(name.props.ellipsizeMode).toBeUndefined();
    expect(screen.getByLabelText('Tea queue, 3 orders').props.numberOfLines ?? 0).toBe(0);
    expect(screen.getByText('E2E Center').props.numberOfLines ?? 0).toBe(0);
  });
});

describe('QueueScreen — TalkBack element order (UX-AC-22)', () => {
  it('banner → center name → Change → More → status → heading → per card summary, primary, More → tab bar', async () => {
    mockDb.rows = FULL;
    await mount({ canChange: true });
    await goOffline({ canChange: true });

    const seq: unknown[] = [
      screen.getByText('No connection'),
      screen.getByRole('header', { name: 'E2E Center' }),
      screen.getByLabelText('Change center'),
      screen.getByLabelText('More options'),
      screen.getByText(`Last updated ${formatClock(T0)}`),
      screen.getByLabelText('Tea queue, 3 orders'),
    ];
    for (const t of ['014', '012', '013']) {
      const digits = t.split('').join(' ');
      seq.push(screen.getByLabelText(new RegExp(`^Token ${digits}, `)));
      seq.push(screen.getByTestId(`queue-action-tea-${t}`));
      seq.push(screen.getByLabelText(`More for token ${digits}`));
    }
    seq.push(tab('tea'), tab('shake'));
    const ord = orderOf(rootOf(tab('tea')));
    const idx = seq.map((e) => ord(e));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(primary('tea', '014').props.accessibilityLabel).toBe('Start preparing, token 0 1 4');
    // Glyphs are not read: the status/banner glyphs and pill glyphs are hidden from TalkBack.
    for (const g of screen.getAllByText(/^[○◐●!]$/, HIDDEN_OK)) {
      const hidden =
        (g as unknown as HostNode).props.importantForAccessibility === 'no' ||
        [g as unknown as HostNode, ...ancestors(g)].some((n) => n.props.importantForAccessibility === 'no-hide-descendants');
      expect(hidden).toBe(true);
    }
    expect(tab('tea').props.accessibilityRole).toBe('tab');
    expect(tab('tea').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));

    // Shake tab: shake cards → Waiting section → tab bar.
    await goOnline({ canChange: true });
    await press(tab('shake'));
    const o2 = orderOf(rootOf(tab('shake')));
    const shakeSeq = [
      screen.getByLabelText('Shake queue, 2 orders'),
      screen.getByLabelText(/^Token 0 2 1, /),
      screen.getByLabelText(/^Token 0 2 0, /),
      screen.getByText('Waiting for tea · 3'),
      screen.getByTestId('waiting-card-014'),
      tab('tea'),
    ].map((e) => o2(e));
    expect(shakeSeq.every((i) => i >= 0)).toBe(true);
    expect([...shakeSeq].sort((a, b) => a - b)).toEqual(shakeSeq);
  });
});

// 05 B4b — designer ruling B4b (spec §2f, UX-AC-18): no counts before the first good read; no focus move on mount.
describe('QueueScreen — count-less until the first good read (designer ruling B4b, UX-AC-18)', () => {
  const expectCountLess = (kind: 'tea' | 'shake') => {
    expect(textOf(tab('tea'))).toBe('Tea');
    expect(textOf(tab('shake'))).toBe('Shake');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter');
    expect(screen.queryByText('Tea · 0')).toBeNull();
    expect(screen.queryByText('Shake · 0')).toBeNull();
    expect(screen.queryAllByText(/·/)).toHaveLength(0);
    expect(screen.queryAllByLabelText(/orders/)).toHaveLength(0);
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
    expect(textOf(tab('tea'))).toBe('Tea · 3');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 orders');
    expect(textOf(tab('shake'))).toBe('Shake · 2');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 2 orders, 3 waiting for tea');
    expect(screen.getByLabelText('Tea queue, 3 orders')).toBeOnTheScreen();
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
    expect(textOf(tab('tea'))).toBe('Tea · 3');
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 orders');
    expect(textOf(tab('shake'))).toBe('Shake · 2');
    expect(screen.getByLabelText('Tea queue, 3 orders')).toBeOnTheScreen();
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
    for (const kind of ['tea', 'shake'] as const) {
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
    for (const kind of ['tea', 'shake'] as const) {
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
      expect(announced()).toEqual(['New tea order, token 0 1 6.']);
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
    expect(announced()).toEqual(['New tea order, token 0 1 6.']);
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
    expect(announced()).toEqual(['New tea order, token 0 1 6.']);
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

  it('T-B4 FIFO: the guest with the latest tea_queued_at is last on the Tea tab', async () => {
    mockDb.rows = [G15, V14, V12];
    await mount();
    expect(cardOrder('tea')).toEqual(['014', '012', '015']);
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
  const R30 = row(30, { tea_state: 'ready', tea_queued_at: ago(8 * MIN), tea_is_mine: true, tea_owner_name: 'E2E Staff' });
  const R31 = row(31, { tea_state: 'ready', tea_queued_at: ago(7 * MIN), tea_is_mine: false, tea_owner_name: 'E2E Staff B' });
  const R32 = row(32, { tea_state: 'preparing', tea_queued_at: ago(6 * MIN), tea_is_mine: false, tea_owner_name: 'E2E Staff B' });
  const R33 = row(33, {
    tea_state: 'completed',
    tea_queued_at: ago(30 * MIN),
    shake_state: 'ready',
    shake_queued_at: ago(3 * MIN),
    shake_is_mine: false,
    shake_owner_name: 'E2E Staff B',
  });
  const Q34 = row(34, { tea_queued_at: ago(5 * MIN), tea_is_mine: false });

  it('Tea and Shake tabs list `ready` (pill "Ready", hidden ●), FIFO, counts; Waiting for tea lists a ready tea', async () => {
    mockDb.rows = [Q34, R32, R31, R30, R33];
    await mount();
    expect(cardOrder('tea')).toEqual(['030', '031', '032', '034']);
    expect(textOf(tab('tea'))).toBe('Tea · 4');
    expect(screen.getByLabelText('Tea queue, 4 orders')).toBeOnTheScreen();
    for (const t of ['030', '031']) {
      expect(within(card('tea', t)).getByText('Ready')).toBeOnTheScreen();
      const glyph = within(card('tea', t)).getByText('●', HIDDEN_OK);
      expect(
        (glyph as unknown as HostNode).props.importantForAccessibility === 'no' ||
          [glyph as unknown as HostNode, ...ancestors(glyph)].some((n) => n.props.importantForAccessibility === 'no-hide-descendants'),
      ).toBe(true);
    }
    expect(within(card('tea', '032')).getByText('Preparing')).toBeOnTheScreen();
    expect(within(card('tea', '034')).getByText('In queue')).toBeOnTheScreen();
    // No 11-B UI in 11-A: no filters, no Post-serve tab, no takeover.
    expect(screen.queryByTestId('queue-filter-mine')).toBeNull();
    expect(screen.queryByTestId('queue-tab-postserve')).toBeNull();
    expect(screen.queryByText('Take over')).toBeNull();

    await press(tab('shake'));
    expect(cardOrder('shake')).toEqual(['033']);
    expect(within(card('shake', '033')).getByText('Ready')).toBeOnTheScreen();
    expect(textOf(tab('shake'))).toBe('Shake · 1');
    // The four teas above have locked shakes: all four wait for tea, the ready ones included.
    for (const t of ['030', '031', '032', '034']) expect(screen.getByTestId(`waiting-card-${t}`)).toBeOnTheScreen();
  });

  it('primaries: Start on queued (any owner); Mark ready / Mark served only on own open orders; none on others\'', async () => {
    mockDb.rows = [Q34, R32, R31, R30, V12, R33];
    await mount();
    expect(textOf(primary('tea', '034'))).toBe('Start preparing');
    expect(textOf(primary('tea', '012'))).toBe('Mark ready');
    expect(primary('tea', '012').props.accessibilityLabel).toBe('Mark ready, token 0 1 2');
    expect(textOf(primary('tea', '030'))).toBe('Mark served');
    expect(primary('tea', '030').props.accessibilityLabel).toBe('Mark served, token 0 3 0');
    expect(screen.queryByTestId('queue-action-tea-031')).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-032')).toBeNull();
    await press(tab('shake'));
    expect(screen.queryByTestId('queue-action-shake-033')).toBeNull();
  });

  it('own preparing → Mark ready sends step preparing; own ready → Mark served sends step ready', async () => {
    mockDb.rows = [R30, V12];
    await mount();
    answerNext(okAdvance(12, 'tea', 'ready'));
    mockDb.rows = [R30, { ...V12, tea_state: 'ready' }];
    await press(primary('tea', '012'));
    expect(bodyOf(0)).toEqual({ action: 'step', orderId: teaId(12), expectedState: 'preparing', idempotencyKey: expect.any(String) });
    expect(textOf(primary('tea', '012'))).toBe('✓ Ready');
    await advance(800);
    expect(textOf(primary('tea', '012'))).toBe('Mark served');
    expect(within(card('tea', '012')).getByText('Ready')).toBeOnTheScreen();

    answerNext(okAdvance(30, 'tea', 'served'));
    await press(primary('tea', '030'));
    expect(bodyOf(1)).toEqual({ action: 'step', orderId: teaId(30), expectedState: 'ready', idempotencyKey: expect.any(String) });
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

  it('not_next → "Token 011 is older. Start it first." at the card + one re-read', async () => {
    mockDb.rows = [V14, V12];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'not_next', { tokenNo: 11 }));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);
    const el = atPlace('Token 011 is older. Start it first.');
    const ord = orderOf(rootOf(el));
    expect(ord(el)).toBeGreaterThan(ord(primary('tea', '014')));
    expect(ord(el)).toBeLessThan(ord(card('tea', '012')));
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
    mockDb.rows = [V14, V12];
    await mount();
    await advance(100);
    const r = reads();
    answerNext(refusal(409, 'open_token_exists', extra));
    await press(primary('tea', '014'));
    expect(reads()).toBe(r + 1);
    const el = atPlace(copy);
    const ord = orderOf(rootOf(el));
    expect(ord(el)).toBeGreaterThan(ord(primary('tea', '014')));
    expect(ord(el)).toBeLessThan(ord(card('tea', '012')));
    // The refusal names the caller's own token, never the pressed one.
    expect(screen.queryByText('Finish token 014 first.')).toBeNull();
  });

  it.each([
    ['E2E Staff B', 'Token 012 was taken over by E2E Staff B.'],
    [null, 'Token 012 was taken over by another staff member.'],
  ] as const)('not_owner, re-read owner name %s → "%s"', async (name, copy) => {
    mockDb.rows = [V14, V12];
    await mount();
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
    mockDb.rows = [V14, V12];
    await mount();
    await advance(100);
    answerNext(refusal(409, 'state_changed', { currentState: 'preparing', tokenNo: 14, visitStatus: 'active' }));
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: false, tea_owner_name: 'E2E Staff B' }, V12];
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
    mockDb.rows = [V14, V12];
    await mount();
    await advance(100);
    answerNext(refusal(409, 'state_changed', { currentState: 'preparing', tokenNo: 14, visitStatus: 'active' }));
    mockDb.rows = [{ ...V14, tea_state: 'preparing', tea_is_mine: false, tea_owner_name: null }, V12];
    await press(primary('tea', '014'));
    await flush();
    expect(within(card('tea', '014')).getByText('Already updated on another phone. Now: Preparing.')).toBeOnTheScreen();
    expect(screen.queryByText(/Already started by/)).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-014')).toBeNull();
  });
});

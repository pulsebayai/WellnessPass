// 04 B7 — Visit status (UX §8, §0 state copy, §12 `status.*`; AC-25 part; UX-AC-8 part, UX-AC-15, UX-AC-16, UX-AC-20).
// Contract (tester, B7):
//   - `VisitStatusScreen({ centerId, notice?, onClose })` (components/VisitStatusScreen.tsx): the member's active visit
//     at `centerId`, read through `useVisitStatus(centerId)` (lib/useVisitStatus.ts; 05 swaps its polling for
//     Realtime), which reads ONLY `fetchActiveVisit(centerId)` from lib/visits (the `my_visits` double below).
//   - Refresh (O-4, R-6 Q10): one read on mount; then a read every CHECKIN_REFRESH_MS (10 s) only while the screen is
//     focused (`useIsFocused()` from expo-router), the app is in the foreground (AppState `change` listener; the app
//     starts active) and online (`useOnline()` from lib/useOnline). Pull-to-refresh (`RefreshControl`, label
//     "Refresh order status") reads once. At most one read in flight (timer and pull both skip while one is pending).
//     Reconnect / return to foreground / refocus resume reading without a tap.
//   - Layout/copy (§8, §12 exact): header button "Back to home" → `onClose`; `notice` text when given (§7d); eyebrow
//     "YOUR VISIT AT <CENTER>"; token block = ONE accessible element labelled "Your token is 0 1 2 at <center>"
//     holding "YOUR TOKEN", "012" (formatToken) and "Show this token at the counter."; a Tea card and a Shake card,
//     each one accessible element whose label starts "Tea, " / "Shake, " and includes the state label (lower case
//     allowed); each card shows `OrderStatePill` (orderStateLabel text + glyph, glyph hidden from TalkBack), the item
//     line ("Ginger · Hot"; Surprise: "Surprise me: Mint · Warm"; shake: "Vanilla") and the §0 helper line;
//     "1 shake credit used at <center>."; "Updated <h:mm am|pm>" after each successful read. Loading (first read
//     pending): "Loading your order…".
//   - Pill colours (§0, R-8): ink text on mint (`● ◐ ○ ✓`, "Ask at the counter") or ink on line ("Waiting for tea").
//   - A state change between reads → the pill updates and ONE polite announcement per changed order
//     (`AccessibilityInfo.announceForAccessibility[WithOptions]`), e.g. "Tea: ready at the tea counter."; an
//     unchanged read announces nothing.
//   - Offline (R-3): "No connection" banner; token stays; pills greyed (no mint/line fill, muted text, glyph kept);
//     "Last updated <h:mm am|pm>"; nothing written to device storage; reads stop and resume on reconnect.
//   - `app/visit.tsx`: params `{ centerId, notice? }` (B6 contract) → `VisitStatusScreen`; Back to home → the wallet
//     (`router.back()` when it can go back, else `router.replace('/')`), never into the order flow.
const mockFocused = { current: true };
const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => {
  const nav = {
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
    back: jest.fn(),
    dismiss: jest.fn(),
    dismissAll: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  return {
    useLocalSearchParams: jest.fn(() => mockParams.current),
    useRouter: jest.fn(() => nav),
    useIsFocused: jest.fn(() => mockFocused.current),
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), setOptions: jest.fn() })),
    router: nav,
  };
});
jest.mock('../lib/visits', () => ({ fetchActiveVisit: jest.fn() }));
const mockOnline = { current: true };
jest.mock('../lib/useOnline', () => ({ useOnline: jest.fn(() => mockOnline.current) }));
jest.mock('../lib/secureStorage', () => ({
  secureStorage: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined), removeItem: jest.fn(async () => undefined) },
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('../lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('the status screen reads through lib/visits only');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
    auth: {
      getSession: jest.fn(async () => ({ data: { session: { user: { id: '00000000-0000-4000-8000-000000000001' } } }, error: null })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { router } from 'expo-router';
import * as ReactNative from 'react-native';
import { AccessibilityInfo, AppState, StyleSheet } from 'react-native';
import VisitRoute from '../app/visit';
import { secureStorage } from '../lib/secureStorage';
import { supabase, type MyVisit } from '../lib/supabase';
import { colors } from '../lib/theme';
import { fetchActiveVisit } from '../lib/visits';
import { VisitStatusScreen } from './VisitStatusScreen';

const mockFetch = jest.mocked(fetchActiveVisit);
const nav = router as unknown as { push: jest.Mock; replace: jest.Mock; navigate: jest.Mock; back: jest.Mock; canGoBack: jest.Mock };

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const VISIT_A: MyVisit = {
  visit_id: '22222222-0000-4000-8000-000000000001',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  token_no: 12,
  service_day: '2026-12-07',
  status: 'active',
  accepted_at: '2026-12-07T05:10:00.000+00:00',
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Hot',
  surprise: false,
  shake_state: 'locked',
  shake_label: 'Vanilla',
};
const visit = (over: Partial<MyVisit> = {}): MyVisit => ({ ...VISIT_A, ...over });

// §8 / §12 copy (exact).
const TOKEN_LABEL = 'Your token is 0 1 2 at E2E Center';
const EYEBROW = 'YOUR VISIT AT E2E CENTER';
const USED = '1 shake credit used at E2E Center.';
const LOADING = 'Loading your order…';
const BACK_HOME = 'Back to home';
const REFRESH_LABEL = 'Refresh order status';
const UPDATED = /^Updated \d{1,2}:\d{2} (am|pm)$/;
const LAST_UPDATED = /^Last updated \d{1,2}:\d{2} (am|pm)$/;
const NOTICE = "You're already checked in at E2E Center, token 012.";
const REFRESH_MS = 10_000;
// 05:11:55 UTC = 10:41:55 am IST: the next 10 s read crosses a minute, so "Updated …" changes in any whole-minute zone.
const T0 = new Date('2026-12-07T05:11:55.000Z');

// ---------- helpers ----------
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const pending: Array<Deferred<MyVisit | null>> = [];
const readLater = (): Deferred<MyVisit | null> => {
  const d = deferred<MyVisit | null>();
  pending.push(d);
  mockFetch.mockImplementationOnce(() => d.promise);
  return d;
};

/** Let pending promises settle without moving the fake clock. */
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
const reads = () => mockFetch.mock.calls.length;

let appStateHandlers: Array<(s: string) => void> = [];
let currentStateDesc: PropertyDescriptor | undefined;
const setAppState = async (state: string) => {
  await act(async () => {
    appStateHandlers.forEach((h) => h(state));
  });
};

let announce: jest.SpyInstance;
let announceOpts: jest.SpyInstance;
/** Polite state-change announcements ("Tea: …" / "Shake: …"), in order. */
const stateAnnouncements = (): string[] =>
  [...announce.mock.calls, ...announceOpts.mock.calls]
    .map(([m]) => String(m))
    .filter((m) => /^(Tea|Shake): /.test(m));

type HostNode = { props: Record<string, unknown>; parent: HostNode | null; children?: unknown[] };
const teaCard = () => screen.getByLabelText(/^Tea, /);
const shakeCard = () => screen.getByLabelText(/^Shake, /);
/** Background colours between a pill's text and its card (the pill fill), and the text colour. */
const pillLook = (card: ReturnType<typeof teaCard>, label: string) => {
  const text = within(card).getByText(label) as unknown as HostNode;
  const fills: unknown[] = [];
  let node: HostNode | null = text.parent;
  while (node && node !== (card as unknown as HostNode)) {
    const bg = (StyleSheet.flatten(node.props.style as never) as { backgroundColor?: unknown } | undefined)?.backgroundColor;
    if (bg !== undefined) fills.push(bg);
    node = node.parent;
  }
  const color = (StyleSheet.flatten((text.props.style as never) ?? {}) as { color?: unknown }).color;
  return { fills, color };
};
/** Joined text of the first element whose text matches `re` (a line may be split over nested Text). */
const textOf = (el: { props: { children?: unknown } }): string => {
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === 'object' && 'props' in c) walk((c as { props: { children?: unknown } }).props.children);
  };
  walk(el.props.children);
  return out.join('');
};
const updatedText = (re: RegExp): string | undefined => {
  const el = screen.queryAllByText(re)[0];
  return el ? textOf(el as never) : undefined;
};
type RefreshProps = { props: { accessibilityLabel?: string; onRefresh?: () => unknown; refreshing?: boolean } };
const refreshControlAbove = (el: unknown): RefreshProps | undefined => {
  let node = el as HostNode | null;
  while (node && node.props.refreshControl === undefined) node = node.parent;
  return (node?.props.refreshControl ?? undefined) as RefreshProps | undefined;
};

const renderStatus = async (over: { notice?: string; onClose?: jest.Mock } = {}) => {
  const props = { centerId: CENTER_A, onClose: over.onClose ?? jest.fn(), ...(over.notice ? { notice: over.notice } : {}) };
  const view = await render(<VisitStatusScreen {...props} />);
  await flush();
  return { props, view };
};
const rerenderStatus = async (view: Awaited<ReturnType<typeof render>>, props: object) => {
  await view.rerender(<VisitStatusScreen {...(props as Parameters<typeof VisitStatusScreen>[0])} />);
  await flush();
};

// Cold-worker warm-up (B5 verifier finding 2): resolve react-native's lazy getters and load the modules above outside
// any test's 5 s budget.
beforeAll(() => {
  void ReactNative.ScrollView;
  void ReactNative.ActivityIndicator;
  void ReactNative.RefreshControl;
}, 30_000);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockFocused.current = true;
  mockOnline.current = true;
  mockParams.current = {};
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(VISIT_A);
  appStateHandlers = [];
  // The jest-expo AppState mock has no string `currentState`; the app starts in the foreground.
  currentStateDesc = Object.getOwnPropertyDescriptor(AppState, 'currentState');
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, h: (s: string) => void) => {
    if (type === 'change') appStateHandlers.push(h);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((x) => x !== h);
      },
    };
  }) as unknown as typeof AppState.addEventListener);
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  announceOpts = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const d of pending.splice(0)) d.resolve(null);
  await act(async () => undefined);
  if (currentStateDesc) Object.defineProperty(AppState, 'currentState', currentStateDesc);
  jest.useRealTimers();
  jest.restoreAllMocks();
  // The status screen reads only through lib/visits (my_visits), always for its own center, and never writes.
  for (const call of mockFetch.mock.calls) expect(call[0]).toBe(CENTER_A);
  expect(jest.mocked(supabase.from)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.rpc)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.functions.invoke)).not.toHaveBeenCalled();
});

describe('VisitStatusScreen (UX §8)', () => {
  it('10 s poll only focused + foreground + online', async () => {
    const { props, view } = await renderStatus();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(reads()).toBe(1);

    // Focused, foreground, online: one read every 10 s, not before.
    await advance(REFRESH_MS - 1);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2);
    await advance(REFRESH_MS);
    expect(reads()).toBe(3);

    // Unfocused (another screen on top): no read at all.
    mockFocused.current = false;
    await rerenderStatus(view, props);
    const unfocused = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(unfocused);
    // Focused again: reading resumes without a tap.
    mockFocused.current = true;
    await rerenderStatus(view, props);
    await advance(REFRESH_MS);
    expect(reads()).toBeGreaterThan(unfocused);

    // Background: no read; foreground again: resumes.
    await setAppState('background');
    const backgrounded = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(backgrounded);
    await setAppState('active');
    await advance(REFRESH_MS);
    expect(reads()).toBeGreaterThan(backgrounded);

    // Offline: no read (the reconnect half is in the offline case).
    mockOnline.current = false;
    await rerenderStatus(view, props);
    const offline = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(offline);

    // Leaving the screen stops the timer.
    mockOnline.current = true;
    await rerenderStatus(view, props);
    await view.unmount();
    const unmounted = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(unmounted);
  });

  it('pull-to-refresh, one read in flight', async () => {
    await renderStatus();
    expect(reads()).toBe(1);
    const rc = refreshControlAbove(screen.getByLabelText(TOKEN_LABEL));
    expect(rc).toBeDefined();
    expect(rc!.props.accessibilityLabel).toBe(REFRESH_LABEL);

    // Pull: exactly one read, at once (no timer wait).
    await act(async () => {
      await rc!.props.onRefresh!();
    });
    await flush();
    expect(reads()).toBe(2);

    // A read that does not answer: the timer and further pulls start no second read while it is pending.
    const slow = readLater();
    await advance(REFRESH_MS);
    expect(reads()).toBe(3);
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(3);
    await act(async () => {
      void refreshControlAbove(screen.getByLabelText(TOKEN_LABEL))!.props.onRefresh!();
    });
    await flush();
    expect(reads()).toBe(3);

    // It answers: periodic reads resume.
    await act(async () => {
      slow.resolve(VISIT_A);
      await slow.promise;
    });
    await flush();
    await advance(REFRESH_MS);
    expect(reads()).toBe(4);
  });

  it('change → pill + "Updated" + one announcement; unchanged → none', async () => {
    await renderStatus();
    // First read: tea queued, shake waiting for tea (§0 copy, UX-AC-8).
    expect(within(teaCard()).getByText('In queue')).toBeOnTheScreen();
    expect(within(teaCard()).getByText('Wait for token 012 at the tea counter.')).toBeOnTheScreen();
    expect(within(teaCard()).getByText('Ginger · Hot')).toBeOnTheScreen();
    expect(within(shakeCard()).getByText('Waiting for tea')).toBeOnTheScreen();
    expect(
      within(shakeCard()).getByText('Your shake is ordered. It joins the shake queue when your tea is done.'),
    ).toBeOnTheScreen();
    expect(within(shakeCard()).getByText('Vanilla')).toBeOnTheScreen();
    expect(screen.getByText(USED)).toBeOnTheScreen();
    // Glyph shown with the text (never colour alone), hidden from TalkBack.
    expect(within(teaCard()).getAllByText('○', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(within(teaCard()).queryByText('○')).toBeNull();
    expect(within(shakeCard()).getAllByText('‖', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    // Pill colours (§0): ink on mint; "Waiting for tea" ink on line.
    expect(pillLook(teaCard(), 'In queue')).toEqual({ fills: expect.arrayContaining([colors.mint]), color: colors.ink });
    expect(pillLook(shakeCard(), 'Waiting for tea')).toEqual({ fills: expect.arrayContaining([colors.line]), color: colors.ink });
    expect(teaCard().props.accessibilityLabel.toLowerCase()).toContain('in queue');

    const first = updatedText(UPDATED);
    expect(first).toMatch(UPDATED);
    expect(stateAnnouncements()).toEqual([]);

    // The tea is served between two periodic reads: the pill updates within one 10 s interval.
    mockFetch.mockResolvedValue(visit({ tea_state: 'served' }));
    await advance(REFRESH_MS);
    expect(within(teaCard()).getByText('Ready at the tea counter')).toBeOnTheScreen();
    expect(within(teaCard()).getByText('Collect your tea at the tea counter.')).toBeOnTheScreen();
    expect(within(teaCard()).queryByText('In queue')).toBeNull();
    expect(within(shakeCard()).getByText('Waiting for tea')).toBeOnTheScreen();
    expect(teaCard().props.accessibilityLabel.toLowerCase()).toContain('ready at the tea counter');
    const second = updatedText(UPDATED);
    expect(second).toMatch(UPDATED);
    expect(second).not.toBe(first);
    // Exactly one polite announcement, for the order that changed.
    expect(stateAnnouncements()).toEqual(['Tea: ready at the tea counter.']);

    // Unchanged reads announce nothing.
    await advance(REFRESH_MS);
    await advance(REFRESH_MS);
    expect(reads()).toBe(4);
    expect(stateAnnouncements()).toEqual(['Tea: ready at the tea counter.']);
  });

  it('offline: token visible, states greyed + "Last updated", no storage write, resume on reconnect', async () => {
    const { props, view } = await renderStatus();
    expect(pillLook(teaCard(), 'In queue').color).toBe(colors.ink);
    const loadedAt = updatedText(UPDATED)!.replace(/^Updated /, '');

    mockOnline.current = false;
    await rerenderStatus(view, props);
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    // The token stays visible offline (R-3).
    const token = screen.getByLabelText(TOKEN_LABEL);
    expect(within(token).getByText('012')).toBeOnTheScreen();
    // States greyed: no pill fill, muted text, glyph kept; "Last updated <time of the last read>".
    for (const [card, label] of [[teaCard(), 'In queue'], [shakeCard(), 'Waiting for tea']] as const) {
      const look = pillLook(card, label);
      expect(look.color).toBe(colors.muted);
      expect(look.fills).not.toContain(colors.mint);
      expect(look.fills).not.toContain(colors.line);
    }
    expect(within(teaCard()).getAllByText('○', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(within(shakeCard()).getAllByText('‖', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(updatedText(LAST_UPDATED)).toBe(`Last updated ${loadedAt}`);

    // Reads stop while offline.
    const before = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(before);

    // Reconnect: reading resumes without a tap; states are no longer greyed.
    mockOnline.current = true;
    await rerenderStatus(view, props);
    await advance(REFRESH_MS);
    expect(reads()).toBeGreaterThan(before);
    expect(screen.queryByText('No connection')).toBeNull();
    expect(pillLook(teaCard(), 'In queue')).toEqual({ fills: expect.arrayContaining([colors.mint]), color: colors.ink });
    expect(screen.queryAllByText(LAST_UPDATED)).toHaveLength(0);

    // The last read lives in screen memory only: nothing was written to the device at any point.
    expect(jest.mocked(secureStorage.setItem)).not.toHaveBeenCalled();
    expect(jest.mocked(SecureStore.setItemAsync)).not.toHaveBeenCalled();
  });

  it('token one element', async () => {
    const first = readLater();
    const onClose = jest.fn();
    await renderStatus({ notice: NOTICE, onClose });
    // Entered by id, nothing read yet.
    expect(screen.getByText(LOADING)).toBeOnTheScreen();
    expect(screen.queryByLabelText(TOKEN_LABEL)).toBeNull();
    await act(async () => {
      first.resolve(VISIT_A);
      await first.promise;
    });
    await flush();

    // One accessible element for the whole token block (UX-AC-20).
    const token = screen.getByLabelText(TOKEN_LABEL);
    expect(token.props.accessible).toBe(true);
    expect(screen.getAllByLabelText(/^Your token is /)).toHaveLength(1);
    expect(within(token).getByText('YOUR TOKEN', { includeHiddenElements: true })).toBeTruthy();
    expect(within(token).getByText('012', { includeHiddenElements: true })).toBeTruthy();
    expect(within(token).getByText('Show this token at the counter.', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getAllByText('012', { includeHiddenElements: true })).toHaveLength(1);
    // Surrounding copy (§8, §7d notice).
    expect(screen.getByText(EYEBROW)).toBeOnTheScreen();
    expect(screen.getByText(NOTICE)).toBeOnTheScreen();
    expect(screen.getByText(USED)).toBeOnTheScreen();
    // No balance on the status screen (§8).
    expect(screen.queryByText(/shakes? left/)).toBeNull();

    // Surprise me: the flavor the server chose (R-6 Q7).
    mockFetch.mockResolvedValue(visit({ surprise: true, tea_label: 'Mint', temperature_label: 'Warm' }));
    await advance(REFRESH_MS);
    expect(within(teaCard()).getByText('Surprise me: Mint · Warm')).toBeOnTheScreen();

    // Header "Back to home" → onClose (the route takes the member to the wallet).
    await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('unknown state → "Ask at the counter"', async () => {
    // A state this build does not know (e.g. 05 cancel): never blank, never a guess.
    mockFetch.mockResolvedValue(visit({ tea_state: 'cancelled', shake_state: 'e2e_unknown' as MyVisit['shake_state'] }));
    await renderStatus();
    for (const card of [teaCard(), shakeCard()]) {
      expect(within(card).getByText('Ask at the counter')).toBeOnTheScreen();
      expect(within(card).getByText('Please ask the staff at the counter.')).toBeOnTheScreen();
      expect(within(card).getAllByText('i', { includeHiddenElements: true }).length).toBeGreaterThan(0);
      expect(pillLook(card, 'Ask at the counter').color).toBe(colors.ink);
    }
    expect(screen.queryByText('In queue')).toBeNull();
    expect(screen.queryByText('Waiting for tea')).toBeNull();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
  });
});

describe('app/visit route (B6 contract: params centerId + notice)', () => {
  it('params → status for that center with the notice; Back to home → wallet', async () => {
    mockParams.current = { centerId: CENTER_A, notice: NOTICE };
    await render(<VisitRoute />);
    await flush();
    expect(mockFetch).toHaveBeenCalledWith(CENTER_A);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(screen.getByText(NOTICE)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
    const toWallet =
      nav.back.mock.calls.length +
      nav.replace.mock.calls.filter(([to]) => to === '/' || (to as { pathname?: string })?.pathname === '/').length;
    expect(toWallet).toBe(1);
    // Never back into the order flow.
    const flow = [...nav.push.mock.calls, ...nav.replace.mock.calls, ...nav.navigate.mock.calls].filter(([to]) =>
      /scan|checkin/.test(JSON.stringify(to)),
    );
    expect(flow).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8b — placed notice + joined announcement (spec UX rulings note items 1, 2; §8 Reads / Placed notice / Refresh,
// §12 `status.placed`, `status.announce`; P-8). Additions only: no case, helper or mock line above is changed (the
// router double gets `setParams` assigned in this block's beforeEach and removed in its afterEach).
// Contract (tester, B8b):
//   - `VisitStatusScreen({ centerId, notice?, placed?, onClose })`: with `placed` (a token number, taken once at
//     mount) a notice at the top, above the eyebrow, visible text "Order placed." (the "✓" glyph hidden from TalkBack),
//     `accessibilityLabel` "Order placed. Your token is 0 1 2."; `Vibration.vibrate()` exactly once on mount;
//     accessibility focus (`sendAccessibilityEvent(node, 'focus')` / `setAccessibilityFocus`) on the notice on the
//     first frame, without waiting for the read; never announced; stays above the first-load error if the read fails.
//   - `app/visit.tsx`: params `{ centerId, notice?, placed? }`; `placed` read once at mount, valid only if it matches
//     /^[1-9]\d{0,3}$/; when a `placed` param was present (valid or not) `useRouter().setParams({ placed: undefined })`
//     once after mount (never without it); a re-render, a refresh or a fresh mount without `placed` never shows the
//     notice again or vibrates again.
//   - `useVisitStatus`: per read, when tea and/or shake changed, ONE announcement with the changed parts, tea first,
//     joined by one space ("Tea: done. Shake: in queue."); first load and unchanged reads announce nothing.
// ---------------------------------------------------------------------------------------------
const B8B_PLACED = 'Order placed.';
const B8B_PLACED_LABEL = 'Order placed. Your token is 0 1 2.';
const B8B_LOAD_ERROR = "We couldn't load your order.";

describe('VisitStatusScreen — placed notice + joined announcement (B8b)', () => {
  let vibrate: jest.SpyInstance;
  let setParams: jest.Mock;
  const routerDouble = nav as unknown as Record<string, unknown>;

  beforeEach(() => {
    vibrate = jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
    setParams = jest.fn();
    routerDouble.setParams = setParams;
  });

  afterEach(() => {
    delete routerDouble.setParams;
  });

  type Props = Parameters<typeof VisitStatusScreen>[0];
  const renderPlaced = async (placed: number) => {
    const props = { centerId: CENTER_A, placed, onClose: jest.fn() } as unknown as Props;
    const view = await render(<VisitStatusScreen {...props} />);
    await flush();
    return { props, view };
  };

  /** Everything rendered (text and accessibility labels) in tree order. */
  const b8bText = (): string => {
    type Node = { props: Record<string, unknown>; children: Array<Node | string> | null };
    const out: string[] = [];
    const walk = (n: Node | string | null) => {
      if (n === null) return;
      if (typeof n === 'string') return void out.push(n);
      if (typeof n.props.accessibilityLabel === 'string') out.push(n.props.accessibilityLabel);
      for (const c of n.children ?? []) walk(c);
    };
    const root = screen.toJSON() as unknown as Node | Node[] | null;
    for (const n of Array.isArray(root) ? root : [root]) walk(n);
    return out.join('\n');
  };

  /** A focus move landed on the placed notice. */
  const focusedOnPlaced = () => {
    const send = jest.mocked(AccessibilityInfo.sendAccessibilityEvent).mock.calls.filter(([, t]) => t === 'focus').map(([n]) => n);
    const set = jest.mocked(AccessibilityInfo.setAccessibilityFocus).mock.calls.map(([n]) => n);
    return [...send, ...set].some((node) => {
      const p = (node as { props?: Record<string, unknown> } | null)?.props ?? {};
      return p.accessibilityLabel === B8B_PLACED_LABEL || p.children === B8B_PLACED;
    });
  };
  const allAnnouncements = () => [...announce.mock.calls, ...announceOpts.mock.calls].map(([m]) => String(m));

  it('placed 12 → "Order placed." labelled "Order placed. Your token is 0 1 2.", one vibration, focus on the notice before the first read resolves, not announced (item 1)', async () => {
    const first = readLater();
    await renderPlaced(12);
    // The first read has not answered yet: the notice is there already.
    expect(screen.getByText(LOADING)).toBeOnTheScreen();
    expect(screen.queryByLabelText(TOKEN_LABEL)).toBeNull();
    expect(screen.getByText(B8B_PLACED)).toBeOnTheScreen();
    expect(screen.getByLabelText(B8B_PLACED_LABEL)).toBeOnTheScreen();
    // "✓" shown, hidden from TalkBack.
    expect(screen.getAllByText('✓', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(screen.queryByText('✓')).toBeNull();
    // Focus on the first frame, still before the read resolves.
    await advance(300);
    expect(reads()).toBe(1);
    expect(focusedOnPlaced()).toBe(true);
    expect(vibrate).toHaveBeenCalledTimes(1);

    // The read answers: the notice stays at the top, above the eyebrow.
    await act(async () => {
      first.resolve(VISIT_A);
      await first.promise;
    });
    await flush();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    const text = b8bText();
    expect(text.indexOf(B8B_PLACED_LABEL)).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(B8B_PLACED_LABEL)).toBeLessThan(text.indexOf(EYEBROW));
    // Further reads: still one vibration; the notice is never announced.
    await advance(2 * REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(allAnnouncements().filter((m) => /Order placed/.test(m))).toEqual([]);
  });

  it('placed + first read fails → notice above "We couldn\'t load your order." (item 1)', async () => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error('network'));
    await renderPlaced(12);
    expect(screen.getByText(B8B_LOAD_ERROR)).toBeOnTheScreen();
    expect(screen.getByLabelText(B8B_PLACED_LABEL)).toBeOnTheScreen();
    const text = b8bText();
    expect(text.indexOf(B8B_PLACED_LABEL)).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(B8B_PLACED_LABEL)).toBeLessThan(text.indexOf(B8B_LOAD_ERROR));
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('route: placed param taken once and cleared with setParams; re-render, refresh and a fresh mount without placed → no notice, no second vibration (item 1)', async () => {
    mockParams.current = { centerId: CENTER_A, placed: '12' };
    const view = await render(<VisitRoute />);
    await flush();
    expect(screen.getByLabelText(B8B_PLACED_LABEL)).toBeOnTheScreen();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(vibrate).toHaveBeenCalledTimes(1);
    // Cleared once after mount: only `placed`, set to undefined.
    expect(setParams).toHaveBeenCalledTimes(1);
    const cleared = setParams.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(cleared)).toEqual(['placed']);
    expect(cleared.placed).toBeUndefined();

    // A re-render while the param is still there (setParams not applied yet): no second vibration or clear.
    await view.rerender(<VisitRoute />);
    await flush();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(setParams).toHaveBeenCalledTimes(1);

    // The param is gone (as setParams leaves it); re-render + periodic refresh + pull-to-refresh: nothing repeats.
    mockParams.current = { centerId: CENTER_A };
    await view.rerender(<VisitRoute />);
    await flush();
    await advance(REFRESH_MS);
    await act(async () => {
      await refreshControlAbove(screen.getByLabelText(TOKEN_LABEL))!.props.onRefresh!();
    });
    await flush();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(setParams).toHaveBeenCalledTimes(1);

    // A later reopen (wallet row, auto-open) mounts without `placed`: no notice, no vibration, no clear.
    await view.unmount();
    await render(<VisitRoute />);
    await flush();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(screen.queryByText(B8B_PLACED)).toBeNull();
    expect(screen.queryByLabelText(B8B_PLACED_LABEL)).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(setParams).toHaveBeenCalledTimes(1);
    expect(allAnnouncements().filter((m) => /Order placed/.test(m))).toEqual([]);
  });

  it('route: placed "0", "abc", "10000" → no notice, no vibration (item 1)', async () => {
    for (const placed of ['0', 'abc', '10000']) {
      mockParams.current = { centerId: CENTER_A, placed };
      const view = await render(<VisitRoute />);
      await flush();
      expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
      expect(screen.queryByText(B8B_PLACED)).toBeNull();
      expect(screen.queryByLabelText(/^Order placed/)).toBeNull();
      expect(vibrate).not.toHaveBeenCalled();
      await view.unmount();
    }
  });

  it('tea and shake change in one read → exactly one announcement "Tea: done. Shake: in queue." (item 2)', async () => {
    await renderStatus();
    expect(within(teaCard()).getByText('In queue')).toBeOnTheScreen();
    expect(allAnnouncements()).toEqual([]);

    // 05's normal case: tea done and the shake unlocked into the queue, seen by one read.
    mockFetch.mockResolvedValue(visit({ tea_state: 'completed', shake_state: 'queued' }));
    await advance(REFRESH_MS);
    expect(within(teaCard()).getByText('Done')).toBeOnTheScreen();
    expect(within(shakeCard()).getByText('In queue')).toBeOnTheScreen();
    expect(allAnnouncements()).toEqual(['Tea: done. Shake: in queue.']);

    // Unchanged reads add nothing.
    await advance(2 * REFRESH_MS);
    expect(allAnnouncements()).toEqual(['Tea: done. Shake: in queue.']);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass + W2 leftovers (spec UX §0 "Accessibility mechanics for B9" items 1–5, §8 States, §12
// `status.card`, `status.*`; UX-AC-20, 22, 23, 24; W2 verifier carry-forwards; B8b verifier carry-forward 2).
// Additions only: no case, helper or mock line above is changed.
// Contract (tester, B9):
//   - Focus targets (§0 9.5): placed or §7d notice when present (focus once, never announced: no live region);
//     else, while the first read is pending, the loading text; when the first read succeeds, the token block, which
//     is one element with `accessibilityRole="header"`; when it fails, the error message. With `placed`, focus never
//     moves to the token block or to a first-load error.
//   - First-load error: "! We couldn't load your order." (glyph hidden) + primary "Try again" (minHeight 52) +
//     "Back to home"; focus once to the message, not announced.
//   - Refresh error (after a successful read): "! Couldn't update. Last updated {time}." + inline "Try again" (≥ 48);
//     announced politely ONCE when the screen goes from updated to failing (an announcement call or a live region,
//     not both), not per failed poll; no focus move.
//   - Card labels exactly §12 `status.card`; offline they end " Last updated {time}.".
//   - Visit ended: token block mint with ink text, h1 "Enjoy your shake!", "Your visit at <center> is complete.",
//     "Back to home", polling stops. Not found: "This visit has ended. Ask at the counter if something's wrong." +
//     "Back to home", polling stops.
//   - 320 dp × 200 %: everything in the ScrollView, nothing absolutely positioned, token maxFontSizeMultiplier 1.5.
// ---------------------------------------------------------------------------------------------
import * as B9RN from 'react-native';

type B9Json = { type: string; props: Record<string, unknown>; children: Array<B9Json | string> | null };
type B9Entry = { node: B9Json; ancestors: B9Json[] };
const b9Walk = (): B9Entry[] => {
  const out: B9Entry[] = [];
  const visit = (n: B9Json | string, ancestors: B9Json[]) => {
    if (typeof n === 'string') return;
    out.push({ node: n, ancestors });
    for (const c of n.children ?? []) visit(c, [...ancestors, n]);
  };
  const root = screen.toJSON() as unknown as B9Json | B9Json[] | null;
  for (const n of Array.isArray(root) ? root : root ? [root] : []) visit(n, []);
  return out;
};
const b9Flat = (n: { props: Record<string, unknown> }) =>
  (B9RN.StyleSheet.flatten(n.props.style as never) ?? {}) as Record<string, unknown>;
const b9MinHeight = (n: { props: Record<string, unknown> }) => Number(b9Flat(n).minHeight ?? 0);
const b9OwnText = (n: B9Json) => (n.children ?? []).filter((c): c is string => typeof c === 'string').join('');
const b9HidesAll = (n: B9Json) =>
  n.props.importantForAccessibility === 'no-hide-descendants' || n.props.accessibilityElementsHidden === true;
const b9Hidden = (e: B9Entry) => e.node.props.importantForAccessibility === 'no' || b9HidesAll(e.node) || e.ancestors.some(b9HidesAll);
const b9Grouped = (e: B9Entry) => e.ancestors.some((a) => a.props.accessible === true);
/** TalkBack stops that read exactly `text` (an element labelled with it, or a free-standing Text with it). */
const b9Exposures = (text: string) =>
  b9Walk().filter(
    (e) =>
      !b9Hidden(e) &&
      (e.node.props.accessibilityLabel === text ||
        (e.node.type === 'Text' && typeof e.node.props.accessibilityLabel !== 'string' && b9OwnText(e.node) === text && !b9Grouped(e))),
  ).length;
const b9Spinners = () => b9Walk().filter((e) => e.node.type === 'ActivityIndicator');
/** Every spinner is hidden from TalkBack or grouped inside one labelled element. */
const b9SpinnersQuiet = () => {
  for (const e of b9Spinners()) expect(b9Hidden(e) || b9Grouped(e)).toBe(true);
};
/** Every Text showing `text` (own string children). */
const b9TextEntries = (text: string | RegExp) =>
  b9Walk().filter((e) => e.node.type === 'Text' && (typeof text === 'string' ? b9OwnText(e.node) === text : text.test(b9OwnText(e.node))));
const b9InLiveRegion = (e: B9Entry) =>
  [e.node, ...e.ancestors].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
const b9InScroll = (e: B9Entry) => e.ancestors.some((a) => a.type === 'RCTScrollView');
/** No element is pinned with absolute position (no fixed bottom bar at 200 %). */
const b9NoFixedBar = () => {
  for (const e of b9Walk()) expect(b9Flat(e.node).position).not.toBe('absolute');
};
/** Readable text of a node handed to a focus call: its label, else its (nested) string children and `text` props. */
const b9NodeText = (node: unknown): string => {
  const p = (node as { props?: Record<string, unknown> } | null)?.props ?? {};
  if (typeof p.accessibilityLabel === 'string') return p.accessibilityLabel;
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === 'object' && 'props' in c) {
      const cp = (c as { props: Record<string, unknown> }).props;
      if (typeof cp.text === 'string') out.push(cp.text);
      walk(cp.children);
    }
  };
  walk(p.children);
  return out.join(' ');
};
const b9SpyA11y = () => {
  const send = jest.spyOn(B9RN.AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  const focus = jest.spyOn(B9RN.AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  const say = jest.spyOn(B9RN.AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const sayOpts = jest.spyOn(B9RN.AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
  return {
    focused: (): string[] => [
      ...send.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => b9NodeText(n)),
      ...focus.mock.calls.map(([n]) => b9NodeText(n)),
    ],
    announced: (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m)),
    clear: () => {
      send.mockClear();
      focus.mockClear();
      say.mockClear();
      sayOpts.mockClear();
    },
  };
};
const b9Glyphs = ['!', 'i', '✓'];
/** Every "!", "i", "✓" glyph on screen is hidden from TalkBack. */
const b9GlyphsHidden = () => {
  for (const e of b9Walk().filter((x) => x.node.type === 'Text' && b9Glyphs.includes(b9OwnText(x.node)))) {
    expect(b9Hidden(e)).toBe(true);
  }
};
/** 320 dp wide at font scale 200 % (UX-AC-23). */
const b9SmallLargeFont = () =>
  jest
    .spyOn(B9RN as unknown as Record<string, unknown>, 'useWindowDimensions', 'get')
    .mockReturnValue((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
/** Message shown by focus or by announcement, never both: true when it is announced (call or live region). */
const b9AnnouncedOrLive = (text: string | RegExp, announced: string[]) => {
  const re = typeof text === 'string' ? null : text;
  const calls = announced.filter((m) => (re ? re.test(m) : m.includes(text as string))).length;
  const live = b9TextEntries(text).some(b9InLiveRegion);
  return { calls, live };
};

const B9_LOAD_ERROR = "We couldn't load your order.";
const B9_REFRESH_ERROR = /^Couldn't update\. Last updated \d{1,2}:\d{2} (am|pm)\.$/;
const B9_ENDED_H1 = 'Enjoy your shake!';
const B9_ENDED_BODY = 'Your visit at E2E Center is complete.';
const B9_NOT_FOUND = "This visit has ended. Ask at the counter if something's wrong.";
const B9_PLACED_LABEL = 'Order placed. Your token is 0 1 2.';
const B9_TEA_QUEUED = 'Tea, Ginger, hot, in queue. Wait for token 0 1 2 at the tea counter.';
const B9_SHAKE_LOCKED = 'Shake, Vanilla, waiting for tea. Your shake is ordered. It joins the shake queue when your tea is done.';

describe('VisitStatusScreen — accessibility + §8 states (B9)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
    jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
  });

  it('token one element "Your token is 0 1 2 at …"; pill glyph not read (UX-AC-20)', async () => {
    await renderStatus();
    const token = screen.getByLabelText(TOKEN_LABEL);
    expect(token.props.accessible).toBe(true);
    // The parts of the token block are not separate stops.
    for (const part of ['YOUR TOKEN', '012', 'Show this token at the counter.']) expect(b9Exposures(part)).toBe(0);
    expect(b9Exposures(TOKEN_LABEL)).toBe(1);
    // Each card is one element including state and helper; its parts are not separate stops.
    expect(teaCard().props.accessible).toBe(true);
    expect(shakeCard().props.accessible).toBe(true);
    for (const part of ['In queue', 'Waiting for tea', 'Ginger · Hot', 'Vanilla']) expect(b9Exposures(part)).toBe(0);
    // Pills carry text + glyph; the glyph is not read.
    expect(within(teaCard()).getAllByText('○', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    b9GlyphsHidden();
    for (const e of b9Walk().filter((x) => x.node.type === 'Text' && ['○', '‖', '◐', '●'].includes(b9OwnText(x.node)))) {
      expect(b9Hidden(e)).toBe(true);
    }
  });

  it('status card labels exact (§12 status.card): tea, Surprise me, shake; offline ends " Last updated {time}."', async () => {
    const { props, view } = await renderStatus();
    expect(teaCard().props.accessibilityLabel).toBe(B9_TEA_QUEUED);
    expect(shakeCard().props.accessibilityLabel).toBe(B9_SHAKE_LOCKED);

    // A state with no helper ends after the state; a token inside a helper is read as digits.
    mockFetch.mockResolvedValue(visit({ tea_state: 'completed', shake_state: 'queued' }));
    await advance(REFRESH_MS);
    expect(teaCard().props.accessibilityLabel).toBe('Tea, Ginger, hot, done.');
    expect(shakeCard().props.accessibilityLabel).toBe('Shake, Vanilla, in queue. Wait for token 0 1 2 at the shake counter.');

    // Surprise me: "Tea, surprise me: {flavor}, {temp lower}, {state lower}." + helper.
    mockFetch.mockResolvedValue(visit({ surprise: true, tea_label: 'Mint', temperature_label: 'Warm' }));
    await advance(REFRESH_MS);
    expect(teaCard().props.accessibilityLabel).toBe('Tea, surprise me: Mint, warm, in queue. Wait for token 0 1 2 at the tea counter.');

    // Offline: the label appends " Last updated {time}." (sentence case, full stop; designer item 4).
    mockFetch.mockResolvedValue(VISIT_A);
    await advance(REFRESH_MS);
    mockOnline.current = false;
    await rerenderStatus(view, props);
    const at = '\\d{1,2}:\\d{2} (am|pm)';
    expect(teaCard().props.accessibilityLabel).toMatch(
      new RegExp(`^Tea, Ginger, hot, in queue\\. Wait for token 0 1 2 at the tea counter\\. Last updated ${at}\\.$`),
    );
    expect(shakeCard().props.accessibilityLabel).toMatch(
      new RegExp(`^Shake, Vanilla, waiting for tea\\. Your shake is ordered\\. It joins the shake queue when your tea is done\\. Last updated ${at}\\.$`),
    );
  });

  it('targets: §8 first-load error "Try again" minHeight 52, refresh-error inline "Try again" ≥ 48, "Back to home" ≥ 48 (§0 9.1)', async () => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValueOnce(new Error('network'));
    mockFetch.mockResolvedValue(VISIT_A);
    const { view } = await renderStatus();
    expect(screen.getByText(B9_LOAD_ERROR)).toBeOnTheScreen();
    expect(b9MinHeight(screen.getByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(52);
    for (const b of screen.getAllByRole('button', { name: BACK_HOME })) expect(b9MinHeight(b)).toBeGreaterThanOrEqual(48);
    await view.unmount();

    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(VISIT_A);
    mockFetch.mockRejectedValue(new Error('network'));
    await renderStatus();
    await advance(REFRESH_MS);
    expect(screen.getAllByText(B9_REFRESH_ERROR).length).toBeGreaterThan(0);
    expect(b9MinHeight(screen.getByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(48);
  });

  it('spinner with text = one accessible element: "Loading your order…" read once, any spinner hidden (§0 9.3)', async () => {
    readLater();
    await renderStatus();
    expect(screen.getByText(LOADING)).toBeOnTheScreen();
    expect(b9Exposures(LOADING)).toBe(1);
    b9SpinnersQuiet();
  });

  it('focus targets: loading text while the first read is pending, then the token block (header) once; refreshes never move focus (UX-AC-24, §0 9.5)', async () => {
    const first = readLater();
    await renderStatus();
    await advance(600);
    expect(a11y.focused()).toContain(LOADING);
    await act(async () => {
      first.resolve(VISIT_A);
      await first.promise;
    });
    await flush();
    await advance(600);
    // The token block is a header and gets focus once the first read succeeds.
    expect(screen.getByRole('header', { name: TOKEN_LABEL })).toBeOnTheScreen();
    expect(a11y.focused().filter((t) => t === TOKEN_LABEL)).toHaveLength(1);
    // Periodic refreshes (with and without a state change) never move focus.
    const before = a11y.focused().length;
    mockFetch.mockResolvedValue(visit({ tea_state: 'served' }));
    await advance(2 * REFRESH_MS);
    expect(a11y.focused()).toHaveLength(before);
    expect(a11y.announced()).toEqual(['Tea: ready at the tea counter.']);
  });

  it('focus or announce, never both: §7d notice → focus once on the notice, not announced (no live region), "i" hidden (§0 9.4)', async () => {
    await renderStatus({ notice: NOTICE });
    await advance(600);
    expect(screen.getByText(NOTICE)).toBeOnTheScreen();
    expect(a11y.focused().filter((t) => t.includes(NOTICE) || t.includes('token 0 1 2.'))).toHaveLength(1);
    // The notice keeps focus: the token block does not take it.
    expect(a11y.focused().filter((t) => t === TOKEN_LABEL)).toHaveLength(0);
    const { calls, live } = b9AnnouncedOrLive(NOTICE, a11y.announced());
    expect(calls).toBe(0);
    expect(live).toBe(false);
    b9GlyphsHidden();
    // Later refreshes do not repeat it.
    await advance(2 * REFRESH_MS);
    expect(a11y.focused().filter((t) => t.includes(NOTICE) || t.includes('token 0 1 2.'))).toHaveLength(1);
  });

  it('§8 first-load error: "! We couldn\'t load your order." + Try again + Back to home; focus once on the message, not announced', async () => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error('network'));
    await renderStatus();
    expect(screen.getByText(B9_LOAD_ERROR)).toBeOnTheScreen();
    expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: BACK_HOME }).length).toBeGreaterThan(0);
    await advance(600);
    expect(a11y.focused().filter((t) => t.includes(B9_LOAD_ERROR))).toHaveLength(1);
    const { calls, live } = b9AnnouncedOrLive(B9_LOAD_ERROR, a11y.announced());
    expect(calls).toBe(0);
    expect(live).toBe(false);
    b9GlyphsHidden();
    // Failed polls do not refocus it.
    await advance(3 * REFRESH_MS);
    expect(a11y.focused().filter((t) => t.includes(B9_LOAD_ERROR))).toHaveLength(1);

    // Try again → the read succeeds → the token shows.
    mockFetch.mockResolvedValue(VISIT_A);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(screen.queryByText(B9_LOAD_ERROR)).toBeNull();
  });

  it('placed + first-load error → focus stays on the placed notice, never moves to the error (B8b carry-forward 2)', async () => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error('network'));
    await render(<VisitStatusScreen {...({ centerId: CENTER_A, placed: 12, onClose: jest.fn() } as Parameters<typeof VisitStatusScreen>[0])} />);
    await flush();
    await advance(600);
    expect(screen.getByText(B9_LOAD_ERROR)).toBeOnTheScreen();
    expect(a11y.focused().filter((t) => t === B9_PLACED_LABEL)).toHaveLength(1);
    expect(a11y.focused().filter((t) => t.includes(B9_LOAD_ERROR))).toHaveLength(0);
    await advance(2 * REFRESH_MS);
    expect(a11y.focused().filter((t) => t.includes(B9_LOAD_ERROR))).toHaveLength(0);
    expect(a11y.focused().filter((t) => t === TOKEN_LABEL)).toHaveLength(0);
  });

  it('§8 refresh error: "! Couldn\'t update. Last updated {time}." + inline Try again ≥ 48, announced once on updated → failing (not per failed poll), no focus move', async () => {
    await renderStatus();
    await advance(600);
    const focusBefore = a11y.focused().length;
    mockFetch.mockRejectedValue(new Error('network'));
    await advance(REFRESH_MS);
    const [line] = b9TextEntries(B9_REFRESH_ERROR);
    expect(line).toBeDefined();
    // Last token and states kept.
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(within(teaCard()).getByText('In queue')).toBeOnTheScreen();
    b9GlyphsHidden();
    const once = b9AnnouncedOrLive(B9_REFRESH_ERROR, a11y.announced());
    // Exactly one way of announcing: one call, or a live region whose text does not change between polls.
    expect((once.calls === 1 && !once.live) || (once.calls === 0 && once.live)).toBe(true);
    const text = b9OwnText(line!.node);

    // More failed polls: same text, no further announcement, no focus move.
    await advance(3 * REFRESH_MS);
    expect(b9TextEntries(B9_REFRESH_ERROR).map((e) => b9OwnText(e.node))).toEqual([text]);
    expect(b9AnnouncedOrLive(B9_REFRESH_ERROR, a11y.announced()).calls).toBe(once.calls);
    expect(a11y.focused()).toHaveLength(focusBefore);

    // Inline Try again reads at once; success clears the line.
    mockFetch.mockResolvedValue(VISIT_A);
    const n = reads();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    expect(b9MinHeight(tryAgain)).toBeGreaterThanOrEqual(48);
    await fireEvent.press(tryAgain);
    await flush();
    expect(reads()).toBe(n + 1);
    expect(b9TextEntries(B9_REFRESH_ERROR)).toHaveLength(0);
    expect(updatedText(UPDATED)).toMatch(UPDATED);

    // Failing again after an update → announced once more (one more call, or the live line appears again).
    mockFetch.mockRejectedValue(new Error('network'));
    await advance(REFRESH_MS);
    const again = b9AnnouncedOrLive(B9_REFRESH_ERROR, a11y.announced());
    expect(again.calls === once.calls + 1 || (once.live && again.live)).toBe(true);
    expect(a11y.focused()).toHaveLength(focusBefore);
  });

  it('§8 visit ended: token block mint + ink, "Enjoy your shake!" (h1), "Your visit at E2E Center is complete.", Back to home, polling stops', async () => {
    mockFetch.mockResolvedValue(visit({ tea_state: 'completed', shake_state: 'served' }));
    const onClose = jest.fn();
    await renderStatus({ onClose });
    expect(screen.getByRole('header', { name: B9_ENDED_H1 })).toBeOnTheScreen();
    expect(screen.getByText(B9_ENDED_BODY)).toBeOnTheScreen();
    const token = screen.getByLabelText(TOKEN_LABEL);
    expect(b9Flat(token).backgroundColor).toBe(colors.mint);
    expect(b9Flat(within(token).getByText('012', { includeHiddenElements: true })).color).toBe(colors.ink);
    const n = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(n);
    await fireEvent.press(screen.getAllByRole('button', { name: BACK_HOME })[0]!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('§8 visit not found: "This visit has ended. Ask at the counter if something\'s wrong." + Back to home, no token, polling stops', async () => {
    mockFetch.mockResolvedValue(null);
    const onClose = jest.fn();
    await renderStatus({ onClose });
    expect(screen.getByText(B9_NOT_FOUND)).toBeOnTheScreen();
    expect(screen.queryByLabelText(TOKEN_LABEL)).toBeNull();
    const n = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(n);
    await fireEvent.press(screen.getAllByRole('button', { name: BACK_HOME })[0]!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('320 dp × 200 %: ScrollView, no fixed footer, token maxFontSizeMultiplier 1.5 (UX-AC-23)', async () => {
    b9SmallLargeFont();
    await renderStatus();
    const token = screen.getByLabelText(TOKEN_LABEL);
    const digits = within(token).getByText('012', { includeHiddenElements: true });
    expect(digits.props.maxFontSizeMultiplier).toBe(1.5);
    for (const text of ['012', USED, BACK_HOME]) {
      const entry = b9TextEntries(text)[0];
      expect(entry).toBeDefined();
      expect(b9InScroll(entry!)).toBe(true);
    }
    b9NoFixedBar();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9b — §7d notice label (designer follow-up F2, 6151c7a; spec UX §0 9.4, §7d, §12 `status.alreadyCheckedIn`;
// UX-AC-13, UX-AC-24; P-9). Additions only (owner, 7 Dec): no case, helper or mock line above is changed.
// Contract (tester, B9b): the §7d notice is ONE accessible element (like the placed notice) labelled with the visible
// text whose trailing token is spoken digit by digit ("…, token 0 1 2."); the visible Text is unchanged; focus once on
// the first frame; no live region; never announced; the "i" glyph hidden. A notice without a trailing token keeps its
// text as the label.
// ---------------------------------------------------------------------------------------------
const B9B_NOTICE_LABEL = "You're already checked in at E2E Center, token 0 1 2.";

describe('VisitStatusScreen — §7d notice label (B9b, F2)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
    jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
  });
  const entryLabelled = (label: string) => b9Walk().filter((e) => e.node.props.accessibilityLabel === label);

  it('F2: §7d notice is one accessible element labelled "You\'re already checked in at E2E Center, token 0 1 2.", visible text "…, token 012." unchanged, focused once, no live region, not announced, "i" hidden', async () => {
    await renderStatus({ notice: NOTICE });
    await advance(600);
    // One element carries the spoken label; it holds the unchanged visible text.
    const notice = screen.getByLabelText(B9B_NOTICE_LABEL);
    expect(notice.props.accessible).toBe(true);
    expect(within(notice).getByText(NOTICE)).toBeOnTheScreen();
    expect(entryLabelled(B9B_NOTICE_LABEL)).toHaveLength(1);
    expect(b9Exposures(B9B_NOTICE_LABEL)).toBe(1);
    // The visible text is not a second stop.
    expect(b9Exposures(NOTICE)).toBe(0);
    // No live region on the element or above it.
    expect(b9InLiveRegion(entryLabelled(B9B_NOTICE_LABEL)[0]!)).toBe(false);
    // Focus once, on the labelled element (not on the Text with "token 012.").
    expect(a11y.focused().filter((t) => t === B9B_NOTICE_LABEL)).toHaveLength(1);
    expect(a11y.focused().filter((t) => t === NOTICE)).toHaveLength(0);
    expect(a11y.focused().filter((t) => t === TOKEN_LABEL)).toHaveLength(0);
    // Never announced.
    expect(a11y.announced().filter((m) => /already checked in/.test(m))).toEqual([]);
    b9GlyphsHidden();
    expect(screen.getAllByText('i', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    // Refreshes do not move focus back to it.
    await advance(2 * REFRESH_MS);
    expect(a11y.focused().filter((t) => t === B9B_NOTICE_LABEL)).toHaveLength(1);
    expect(screen.getByText(NOTICE)).toBeOnTheScreen();
  });

  it('F2: a notice without a trailing token → the element\'s label is the notice text unchanged', async () => {
    const PLAIN = "You're already checked in at E2E Center.";
    await renderStatus({ notice: PLAIN });
    await advance(600);
    const notice = screen.getByLabelText(PLAIN);
    expect(notice.props.accessible).toBe(true);
    expect(entryLabelled(PLAIN)).toHaveLength(1);
    expect(within(notice).getByText(PLAIN)).toBeOnTheScreen();
    expect(b9InLiveRegion(entryLabelled(PLAIN)[0]!)).toBe(false);
    expect(a11y.focused().filter((t) => t === PLAIN)).toHaveLength(1);
    expect(a11y.announced().filter((m) => /already checked in/.test(m))).toEqual([]);
    b9GlyphsHidden();
  });
});

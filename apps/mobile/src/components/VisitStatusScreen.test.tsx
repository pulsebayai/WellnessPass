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

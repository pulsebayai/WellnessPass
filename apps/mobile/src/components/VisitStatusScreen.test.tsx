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
//     "1 credit used at <center>."; "Updated <h:mm am|pm>" after each successful read. Loading (first read
//     pending): "Loading your order…".
//   - Pill colours (§0, R-8): ink text on mint (`● ◐ ○ ✓`, "Ask at the counter") or ink on line ("Waiting for tea").
//   - A state change between reads → the pill updates and ONE polite announcement per changed order
//     (`AccessibilityInfo.announceForAccessibility[WithOptions]`), e.g. "Tea: ready, collect." (11 B1); an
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
// 05 B6 #10 (C-1): the first read is `fetchActiveVisit(centerId)`, every later read `fetchVisitById(visit_id)`.
jest.mock('../lib/visits', () => ({ fetchActiveVisit: jest.fn(), fetchVisitById: jest.fn() }));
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
import { fetchActiveVisit, fetchVisitById } from '../lib/visits';
import { VisitStatusScreen } from './VisitStatusScreen';

// 05 B6 #10 (C-1): `mockFetch` is the visit SOURCE (what `my_visits` holds for this member); the cases set what the
// next read returns, whichever read the screen makes. `fetchActiveVisit(centerId)` answers like PostgREST with
// `status=eq.active`: a row that is no longer active reads as null. `fetchVisitById(id)` answers in any status.
// `reads()` counts both.
const mockFetch = jest.fn<Promise<MyVisit | null>, [string]>();
const mockActive = jest.mocked(fetchActiveVisit);
const mockById = jest.mocked(fetchVisitById);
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
const USED = '1 credit used at E2E Center.';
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
  // #10: both reads answer from the one source (see mockFetch).
  mockActive.mockReset();
  mockActive.mockImplementation(async (centerId: string) => {
    const v = await mockFetch(centerId);
    return v && v.status !== 'active' ? null : v;
  });
  mockById.mockReset();
  mockById.mockImplementation((visitId: string) => mockFetch(visitId));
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
  // #10: the first read is by its own center; later reads are by the visit_id that read returned (VISIT_A's).
  for (const call of mockActive.mock.calls) expect(call[0]).toBe(CENTER_A);
  for (const call of mockById.mock.calls) expect(call[0]).toBe(VISIT_A.visit_id);
  expect(jest.mocked(supabase.from)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.rpc)).not.toHaveBeenCalled();
  expect(jest.mocked(supabase.functions.invoke)).not.toHaveBeenCalled();
});

describe('VisitStatusScreen (UX §8)', () => {
  it('10 s poll only focused + foreground + online', async () => {
    const { props, view } = await renderStatus();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(reads()).toBe(1);
    // #10 (C-1): the first read finds the active visit at the center (04, unchanged).
    expect(mockActive.mock.calls).toEqual([[CENTER_A]]);
    expect(mockById).not.toHaveBeenCalled();

    // Focused, foreground, online: one read every 10 s, not before.
    await advance(REFRESH_MS - 1);
    expect(reads()).toBe(1);
    await advance(1);
    expect(reads()).toBe(2);
    await advance(REFRESH_MS);
    expect(reads()).toBe(3);
    // #10 (C-1): every later read is by that visit_id (any status), never status=eq.active again.
    expect(mockActive).toHaveBeenCalledTimes(1);
    expect(mockById.mock.calls).toEqual([[VISIT_A.visit_id], [VISIT_A.visit_id]]);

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
    // #10: across refocus, foreground and reconnect the screen never went back to the center read.
    expect(mockActive).toHaveBeenCalledTimes(1);
    expect(mockById).toHaveBeenCalledTimes(reads() - 1);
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

    // The tea becomes ready between two periodic reads: the pill updates within one 10 s interval.
    // 11 B1 (E-16; ux §4): the "collect" moment is `ready` ("Ready, Collect!!"); 04–10 used tea `served` here.
    mockFetch.mockResolvedValue(visit({ tea_state: 'ready' }));
    await advance(REFRESH_MS);
    expect(within(teaCard()).getByText('Ready, Collect!!')).toBeOnTheScreen();
    expect(within(teaCard()).getByText('Collect your tea at the tea counter.')).toBeOnTheScreen();
    expect(within(teaCard()).queryByText('In queue')).toBeNull();
    expect(within(shakeCard()).getByText('Waiting for tea')).toBeOnTheScreen();
    expect(teaCard().props.accessibilityLabel.toLowerCase()).toContain('ready, collect');
    const second = updatedText(UPDATED);
    expect(second).toMatch(UPDATED);
    expect(second).not.toBe(first);
    // Exactly one polite announcement, for the order that changed.
    expect(stateAnnouncements()).toEqual(['Tea: ready, collect.']);

    // Unchanged reads announce nothing.
    await advance(REFRESH_MS);
    await advance(REFRESH_MS);
    expect(reads()).toBe(4);
    expect(stateAnnouncements()).toEqual(['Tea: ready, collect.']);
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
    // A state this build does not know (a made-up value; 05 'cancelled' is labelled, #19): never blank, never a guess.
    mockFetch.mockResolvedValue(visit({ tea_state: 'e2e_unknown' as MyVisit['tea_state'], shake_state: 'e2e_unknown' as MyVisit['shake_state'] }));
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

  // #36 (owner 8 Dec): the helpers of the two removed placed cases (renderPlaced, b8bText, focusedOnPlaced) went
  // with them; the D-51 block below covers placed with its own helpers.
  const allAnnouncements = () => [...announce.mock.calls, ...announceOpts.mock.calls].map(([m]) => String(m));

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
    // 11 B1 (E-16): the state change is tea → ready ("Tea: ready, collect."; was served "ready at the tea counter").
    mockFetch.mockResolvedValue(visit({ tea_state: 'ready' }));
    await advance(2 * REFRESH_MS);
    expect(a11y.focused()).toHaveLength(before);
    expect(a11y.announced()).toEqual(['Tea: ready, collect.']);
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
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — D-51 untrusted route params (B11 reviewer I-1; architect 06b1aee: spec API "Mobile deep-link routes",
// DL-1…DL-11; owner 8 Dec #36). Every route is openable as `wellnesspass://visit?centerId=…&notice=…&placed=…`, so
// the params are untrusted. Contract (spec, exact):
//   - `notice` is a FLAG: its value is never rendered, parsed, logged or used as a label. With an active visit V the
//     §7d notice is built from V only: visible "You're already checked in at <V.center_name>, token <012>.", label the
//     same with the token digit by digit; one element, no live region, never announced, "i" hidden, focus once.
//   - `placed` shows "Order placed." (label "Order placed. Your token is 0 1 2."), one `Vibration.vibrate()` and focus
//     once on it ONLY when it equals V.token_no and no `notice` came with it.
//   - Decision point = the FIRST SUCCESSFUL read (open, Try again, periodic refresh, reconnect), made once. Before it
//     the screen is exactly the no-param screen (loading / first-load error, focus per §0 9.5): no notice, no
//     vibration. A null read, a mismatch, or both params → no notice, no vibration (focus on the token block when V).
// Rendered through `app/visit.tsx` with `mockParams`. Additions only, apart from the #36 removals above.
// ---------------------------------------------------------------------------------------------
const DL_PLACED = 'Order placed.';
const DL_CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';

describe('VisitStatusScreen — D-51 untrusted route params (B10b, I-1)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  let vibrate: jest.SpyInstance;
  let setParams: jest.Mock;
  const routerDouble = nav as unknown as Record<string, unknown>;

  beforeEach(() => {
    a11y = b9SpyA11y();
    vibrate = jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
    setParams = jest.fn();
    routerDouble.setParams = setParams;
  });

  afterEach(() => {
    delete routerDouble.setParams;
  });

  const openRoute = async (params: Record<string, string>) => {
    mockParams.current = params;
    const view = await render(<VisitRoute />);
    await flush();
    return view;
  };
  const answer = async (d: Deferred<MyVisit | null>, v: MyVisit | null) => {
    await act(async () => {
      d.resolve(v);
      await d.promise;
    });
    await flush();
  };
  /** Everything in the host tree, hidden elements included: every string child and every string prop (labels, hints,
   *  values, nested plain objects); React elements held in props (e.g. refreshControl) are skipped. */
  const everything = (): string => {
    const out: string[] = [];
    const seen = new WeakSet<object>();
    const walkValue = (v: unknown) => {
      if (typeof v === 'string') return void out.push(v);
      if (typeof v === 'number') return void out.push(String(v));
      if (!v || typeof v !== 'object' || seen.has(v)) return;
      // Host JSON nodes carry $$typeof react.test.json; anything else with $$typeof is a React element in a prop.
      const tag = (v as { $$typeof?: unknown }).$$typeof;
      if (tag !== undefined && tag !== Symbol.for('react.test.json')) return;
      seen.add(v);
      if (Array.isArray(v)) return void v.forEach(walkValue);
      if ('props' in v && 'type' in v) {
        const n = v as { props: Record<string, unknown>; children?: unknown };
        for (const [k, pv] of Object.entries(n.props)) if (k !== 'children') walkValue(pv);
        return void walkValue(n.children);
      }
      for (const pv of Object.values(v)) walkValue(pv);
    };
    walkValue(screen.toJSON());
    return out.join('\n');
  };
  const noPlacedNotice = () => {
    expect(screen.queryByText(DL_PLACED, { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByLabelText(/^Order placed/, { includeHiddenElements: true })).toBeNull();
    expect(everything()).not.toMatch(/Order placed/);
  };
  const noSection7d = () => {
    expect(screen.queryByLabelText(B9B_NOTICE_LABEL, { includeHiddenElements: true })).toBeNull();
    expect(everything()).not.toMatch(/already checked in/);
  };
  const focusedOn = (label: string) => a11y.focused().filter((t) => t === label).length;
  const section7dShownOnce = () => {
    const notice = screen.getByLabelText(B9B_NOTICE_LABEL);
    expect(notice.props.accessible).toBe(true);
    expect(within(notice).getByText(NOTICE)).toBeOnTheScreen();
    expect(b9Walk().filter((e) => e.node.props.accessibilityLabel === B9B_NOTICE_LABEL)).toHaveLength(1);
    expect(b9InLiveRegion(b9Walk().find((e) => e.node.props.accessibilityLabel === B9B_NOTICE_LABEL)!)).toBe(false);
    expect(focusedOn(B9B_NOTICE_LABEL)).toBe(1);
    expect(focusedOn(TOKEN_LABEL)).toBe(0);
    expect(a11y.announced().filter((m) => /already checked in/.test(m))).toEqual([]);
    b9GlyphsHidden();
  };

  it('DL-1: free `notice` text (fixture-range number) + read VISIT_A → that text absent everywhere (hidden elements, every label, logs); §7d copy built from the read, label "…, token 0 1 2.", focused once', async () => {
    const FREE = 'Call +91 90000 05555 for a refund';
    const logs = (['log', 'info', 'warn', 'error'] as const).map((k) => jest.spyOn(console, k));
    await openRoute({ centerId: CENTER_A, notice: FREE });
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    // The link's text is nowhere: not shown, not hidden, not a label, not logged.
    const all = everything();
    for (const part of [FREE, 'Call +91', '90000 05555', '9000005555', 'refund']) expect(all).not.toContain(part);
    expect(screen.queryByText(/refund/, { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByLabelText(/refund|05555/, { includeHiddenElements: true })).toBeNull();
    for (const spy of logs) {
      for (const args of spy.mock.calls) expect(args.map(String).join(' ')).not.toMatch(/05555|refund/);
    }
    // The §7d notice is the screen's own copy from VISIT_A.
    expect(screen.getByText(NOTICE)).toBeOnTheScreen();
    section7dShownOnce();
    await advance(2 * REFRESH_MS);
    expect(focusedOn(B9B_NOTICE_LABEL)).toBe(1);
    expect(everything()).not.toContain('05555');
  });

  it('DL-2: `notice` + read held pending → "Loading your order…" shown and focused, no notice text or label; resolve VISIT_A → notice appears, focused once, token block not focused', async () => {
    const first = readLater();
    await openRoute({ centerId: CENTER_A, notice: NOTICE });
    await advance(600);
    noSection7d();
    expect(screen.queryByText(NOTICE, { includeHiddenElements: true })).toBeNull();
    expect(screen.getByText(LOADING)).toBeOnTheScreen();
    expect(a11y.focused()).toContain(LOADING);

    await answer(first, VISIT_A);
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    section7dShownOnce();
    // Refreshes never repeat it.
    await advance(2 * REFRESH_MS);
    expect(focusedOn(B9B_NOTICE_LABEL)).toBe(1);
  });

  it('DL-3: `notice` + read null → "This visit has ended…", no notice', async () => {
    mockFetch.mockResolvedValue(null);
    await openRoute({ centerId: CENTER_A, notice: NOTICE });
    await advance(600);
    expect(screen.getByText(B9_NOT_FOUND)).toBeOnTheScreen();
    noSection7d();
    expect(screen.queryByLabelText(TOKEN_LABEL)).toBeNull();
  });

  it('DL-4: `notice` + first read fails → first-load error focused, no notice; Try again → VISIT_A → notice appears, focused once', async () => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error('network'));
    await openRoute({ centerId: CENTER_A, notice: NOTICE });
    await advance(600);
    expect(screen.getByText(B9_LOAD_ERROR)).toBeOnTheScreen();
    noSection7d();
    expect(a11y.focused().filter((t) => t.includes(B9_LOAD_ERROR))).toHaveLength(1);

    mockFetch.mockResolvedValue(VISIT_A);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    section7dShownOnce();
  });

  it('DL-5: `placed` 12 + read held pending → no "Order placed.", no vibration, loading focused; resolve VISIT_A (token 12) → notice + label "Order placed. Your token is 0 1 2.", exactly one vibration, focus once on the notice, not the token block', async () => {
    const first = readLater();
    await openRoute({ centerId: CENTER_A, placed: '12' });
    await advance(300);
    expect(reads()).toBe(1);
    expect(screen.getByText(LOADING)).toBeOnTheScreen();
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
    expect(a11y.focused()).toContain(LOADING);
    // `placed` is still taken once and cleared (unchanged).
    expect(setParams).toHaveBeenCalledTimes(1);
    expect(setParams.mock.calls[0]![0]).toEqual({ placed: undefined });

    await answer(first, VISIT_A);
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(screen.getByText(DL_PLACED)).toBeOnTheScreen();
    expect(screen.getByLabelText(B9_PLACED_LABEL)).toBeOnTheScreen();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(focusedOn(B9_PLACED_LABEL)).toBe(1);
    expect(focusedOn(TOKEN_LABEL)).toBe(0);
    // After-read assertions carried over from the removed B8b case (#36): "✓" shown but hidden from TalkBack; the
    // notice sits at the top, above the eyebrow; further reads: still one vibration; never announced.
    expect(screen.getAllByText('✓', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(screen.queryByText('✓')).toBeNull();
    const all = everything();
    expect(all.indexOf(B9_PLACED_LABEL)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(B9_PLACED_LABEL)).toBeLessThan(all.indexOf(EYEBROW));
    await advance(2 * REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(focusedOn(B9_PLACED_LABEL)).toBe(1);
    expect(a11y.announced().filter((m) => /Order placed/.test(m))).toEqual([]);
  });

  it('DL-6: `placed` 7 + read VISIT_A (token 12) → no notice, no vibration (also after 2 refreshes), focus on the token block', async () => {
    await openRoute({ centerId: CENTER_A, placed: '7' });
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
    expect(focusedOn(TOKEN_LABEL)).toBe(1);
    await advance(2 * REFRESH_MS);
    expect(reads()).toBe(3);
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('DL-7: `placed` 12 + read null → no notice, no vibration', async () => {
    mockFetch.mockResolvedValue(null);
    await openRoute({ centerId: CENTER_A, placed: '12' });
    await advance(600);
    expect(screen.getByText(B9_NOT_FOUND)).toBeOnTheScreen();
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('DL-8: `placed` 12 + first read fails → no notice, no vibration, focus on the error; next successful read VISIT_A → notice + one vibration; further reads → still one', async () => {
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error('network'));
    await openRoute({ centerId: CENTER_A, placed: '12' });
    await advance(600);
    expect(screen.getByText(B8B_LOAD_ERROR)).toBeOnTheScreen();
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
    // #36 (replaces 'placed + first-load error → focus stays on the placed notice'): focus on the error, as without params.
    expect(a11y.focused().filter((t) => t.includes(B9_LOAD_ERROR))).toHaveLength(1);
    expect(focusedOn(B9_PLACED_LABEL)).toBe(0);

    // The periodic refresh succeeds: that is the first successful read.
    mockFetch.mockResolvedValue(VISIT_A);
    await advance(REFRESH_MS);
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(screen.getByText(DL_PLACED)).toBeOnTheScreen();
    expect(screen.getByLabelText(B9_PLACED_LABEL)).toBeOnTheScreen();
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(2 * REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('DL-9: `placed` 12 + `notice` + read VISIT_A → neither notice, no vibration', async () => {
    await openRoute({ centerId: CENTER_A, placed: '12', notice: NOTICE });
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    noPlacedNotice();
    noSection7d();
    expect(vibrate).not.toHaveBeenCalled();
    expect(focusedOn(TOKEN_LABEL)).toBe(1);
  });

  it('DL-10: `placed` 12 + first successful read null, then a later read VISIT_A → no notice, no vibration (decision made once)', async () => {
    mockFetch.mockResolvedValueOnce(null);
    await openRoute({ centerId: CENTER_A, placed: '12' });
    await advance(600);
    expect(screen.getByText(B9_NOT_FOUND)).toBeOnTheScreen();
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();

    // A later read (pull-to-refresh) finds the visit: the decision was already made.
    await act(async () => {
      await refreshControlAbove(screen.getByText(B9_NOT_FOUND))!.props.onRefresh!();
    });
    await flush();
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
    await advance(2 * REFRESH_MS);
    noPlacedNotice();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('DL-11: `centerId` of another center (read null) + `notice` + `placed` → "This visit has ended…" only', async () => {
    mockFetch.mockResolvedValue(null);
    // The file-level afterEach checks that every read was for CENTER_A; this case deliberately opens another center,
    // so its reads are checked here (the screen read the center it was given; RLS: own rows only, none there) and
    // cleared, pass or fail.
    try {
      await openRoute({ centerId: DL_CENTER_B, notice: NOTICE, placed: '12' });
      await advance(600);
      expect(screen.getByText(B9_NOT_FOUND)).toBeOnTheScreen();
      noPlacedNotice();
      noSection7d();
      expect(vibrate).not.toHaveBeenCalled();
      expect(screen.queryByLabelText(TOKEN_LABEL)).toBeNull();
      expect(mockFetch.mock.calls.length).toBeGreaterThan(0);
      for (const call of mockFetch.mock.calls) expect(call[0]).toBe(DL_CENTER_B);
    } finally {
      mockFetch.mockClear();
      // #10: the file-level afterEach checks the center read's argument on `mockActive`.
      mockActive.mockClear();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — N-2 (reviewer): one foreground rule in `useVisitStatus`, `state !== 'background'`, for the initial
// `AppState.currentState` and for the `change` listener (P-10: Android emits only active/background, so R1 devices are
// unchanged; `inactive`/`unknown` count as foreground in both places). Additions only.
// ---------------------------------------------------------------------------------------------
describe('useVisitStatus — inactive (B10b, N-2)', () => {
  it('N-2: AppState inactive after mount → polling continues (a read at +10 s)', async () => {
    await renderStatus();
    expect(reads()).toBe(1);
    await setAppState('inactive');
    await advance(REFRESH_MS);
    expect(reads()).toBe(2);
    // Background still stops it; active resumes.
    await setAppState('background');
    const backgrounded = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(backgrounded);
    await setAppState('active');
    await advance(REFRESH_MS);
    expect(reads()).toBeGreaterThan(backgrounded);
  });

  it('N-2: mount with currentState inactive → first read and polling', async () => {
    Object.defineProperty(AppState, 'currentState', { value: 'inactive', configurable: true, writable: true });
    await renderStatus();
    expect(reads()).toBe(1);
    await advance(REFRESH_MS);
    expect(reads()).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------
// 05 B6 — member "Done with tea", ended states, member vibration (owner-approved #10; spec AC-32, UX §3, §7 checkin
// rows, §8 `status.doneTea`, `status.cancelled`; UX-AC-9, UX-AC-10; owner Q-2; designer P-12; architect P-5; D-51).
// Appended; the only edits above are the #10 harness lines (visits double, afterEach read check, '10 s poll', DL-11).
// Contract (tester, B6):
//   - Reads (#10, C-1): first read `fetchActiveVisit(centerId)`; every later read `fetchVisitById(visit_id)` in any
//     status; polling stops once the visit is not active (completed, cancelled) or the shake is served.
//   - "Done with tea": shown only when `tea_state = 'served'` and `status = 'active'`; under the cards, above
//     "1 credit used at {center}."; visible "Done with tea", sub-line "Tap when you've finished your tea. Your
//     shake then joins the shake queue."; accessibilityRole button, label "Done with tea, your shake then joins the
//     shake queue"; minHeight ≥ 52. A press → `invokeQueueAction({ action: 'tea_done', idempotencyKey, visitId })`
//     (lib/queue; exactly those keys). While in flight: "Saving…", disabled, a second press sends nothing.
//     Success (`{kind:'ok'}`, incl. body `noop: true`) → one immediate re-read (no 10 s wait); the 04 change
//     announcement plays once ("Tea: done. Shake: in queue."); no error, no vibration from the action itself.
//     No answer → error line "We couldn't confirm. Try again to check." ("!" hidden) + "Try again", focus moved to the
//     line (not announced, no live region); "Try again" resends the same body with the SAME key. A definite answer
//     drops the key: the next press uses a new one. `state_changed` / `visit_not_active` → silent re-read, no error.
//     Offline → disabled, "Connect to the internet to tell the counter." under it; a press sends nothing.
//   - Completed (next read `status: 'completed'`): "Enjoy your shake!" (h1), "Your visit at E2E Center is complete.";
//     the only announcement is "Shake: served. Visit complete."; never "This visit has ended…".
//   - Cancelled: h1 "Your visit was cancelled", "Token 012 at E2E Center was cancelled at the counter.", then
//     refunded → "1 credit was returned to your balance at E2E Center." / not → "Ask at the counter if you
//     have a question about your credit."; the only announcement is "Your visit was cancelled."; token block mint;
//     no reason (nor `end_reason`) ever rendered.
//   - Pill `cancelled` (tea and shake): "Cancelled" + "✕" (hidden), ink text on `line` fill (P-12; not danger, not
//     mint, not muted).
//   - Vibration (Q-2): exactly one `Vibration.vibrate` per change of tea or shake to `served` seen between two reads
//     on this screen; none on the first read, on unchanged reads or other changes, none because of a route param.
//     11 B1 (E-16; ux §4, owner Q-5): the trigger moves from `served` to `ready` ("Nothing on Served (the member is at
//     the counter)"); the vibration case below pins the 11 rule.
// ---------------------------------------------------------------------------------------------
let mockB6Uuid = 0;
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  uuid: {
    v4: () => {
      mockB6Uuid += 1;
      return `66666666-0000-4000-8000-${String(mockB6Uuid).padStart(12, '0')}`;
    },
  },
}));
jest.mock('../lib/queue', () => ({ ...jest.requireActual('../lib/queue'), invokeQueueAction: jest.fn() }));
import { invokeQueueAction, type QueueInvokeResult } from '../lib/queue';
import { OrderStatePill } from './OrderStatePill';

const mockInvoke = jest.mocked(invokeQueueAction);
const B6_DONE = 'Done with tea';
const B6_DONE_LABEL = 'Done with tea, your shake then joins the shake queue';
const B6_SUB = "Tap when you've finished your tea. Your shake then joins the shake queue.";
const B6_SAVING = 'Saving…';
const B6_NO_ANSWER = "We couldn't confirm. Try again to check.";
const B6_OFFLINE = 'Connect to the internet to tell the counter.';
const B6_COMPLETE_SAY = 'Shake: served. Visit complete.';
const B6_CANCELLED_H1 = 'Your visit was cancelled';
const B6_CANCELLED_BODY = 'Token 012 at E2E Center was cancelled at the counter.';
const B6_REFUNDED = '1 credit was returned to your balance at E2E Center.';
const B6_NOT_REFUNDED = 'Ask at the counter if you have a question about your credit.';
const B6_CANCELLED_SAY = 'Your visit was cancelled.';
const B6_REASON = 'E2E Tmp member left reason';
const B6_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A 05 `my_visits` row (+ the 4 appended columns, AC-18). */
const b6 = (over: Record<string, unknown> = {}): MyVisit =>
  visit({ end_reason: null, ended_at: null, is_current_day: true, refunded: false, ...over } as Partial<MyVisit>);
const B6_SERVED = b6({ tea_state: 'served' });
const B6_SHAKE_QUEUED = b6({ tea_state: 'completed', shake_state: 'queued' });
const b6Completed = () =>
  b6({ status: 'completed', end_reason: 'served', ended_at: '2026-12-07T05:40:00.000+00:00', tea_state: 'completed', shake_state: 'served' });
const b6Cancelled = (refunded: boolean) =>
  b6({
    status: 'cancelled',
    end_reason: 'staff_cancelled',
    ended_at: '2026-12-07T05:30:00.000+00:00',
    tea_state: 'cancelled',
    shake_state: 'cancelled',
    refunded,
    // A field the view never has; if a row ever carried it, it must not show (D-36 analogue).
    reason: B6_REASON,
  });

const b6Done = () => screen.queryByRole('button', { name: B6_DONE_LABEL });
/** The Done with tea button; fails with RNTL's "Unable to find …" when it is absent. */
const b6DoneButton = () => screen.getByRole('button', { name: B6_DONE_LABEL });
/** The host tree as JSON text, in render order (every string child and prop). React elements held in props (the
 *  ScrollView `refreshControl`, whose `_owner` fiber is circular) are skipped, as in the D-51 `everything()` walk. */
const b6Tree = () =>
  JSON.stringify(screen.toJSON(), (_key, v: unknown) => {
    const tag = v && typeof v === 'object' ? (v as { $$typeof?: unknown }).$$typeof : undefined;
    return tag !== undefined && tag !== Symbol.for('react.test.json') ? undefined : v;
  });
const b6Disabled = (el: { props: Record<string, unknown> }) =>
  (el.props.accessibilityState as { disabled?: boolean } | undefined)?.disabled === true ||
  el.props['aria-disabled'] === true;
type B6Body = { action: string; idempotencyKey: string; visitId: string };
const b6Body = (n: number) => mockInvoke.mock.calls[n]![0] as unknown as B6Body;
const b6Answer = async (d: Deferred<QueueInvokeResult>, r: QueueInvokeResult) => {
  await act(async () => {
    d.resolve(r);
    await d.promise;
  });
  await flush();
  await flush();
};
const b6Press = async (el: Parameters<typeof fireEvent.press>[0]) => {
  await fireEvent.press(el);
  await flush();
  await flush();
};

describe('VisitStatusScreen — Done with tea, ended states, vibration (05 B6, #10)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  let vibrate: jest.SpyInstance;
  let setParams: jest.Mock;
  const routerDouble = nav as unknown as Record<string, unknown>;

  beforeEach(() => {
    a11y = b9SpyA11y();
    vibrate = jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue({ kind: 'ok', body: { ok: true } });
    setParams = jest.fn();
    routerDouble.setParams = setParams;
  });

  afterEach(() => {
    delete routerDouble.setParams;
  });

  it('Done with tea only at tea served and visit active (hidden otherwise); ≥ 52 dp; a11y label exact; sub-line; placed above "1 credit used"', async () => {
    // Not served: no button, no sub-line.
    for (const v of [b6({ tea_state: 'queued' }), b6({ tea_state: 'preparing' }), B6_SHAKE_QUEUED, b6({ tea_state: 'completed', shake_state: 'preparing' })]) {
      mockFetch.mockResolvedValue(v);
      const { view } = await renderStatus();
      expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
      expect(b6Done()).toBeNull();
      expect(screen.queryByText(B6_DONE)).toBeNull();
      expect(screen.queryByText(B6_SUB)).toBeNull();
      await view.unmount();
    }

    // Tea served, visit active: the button, its sub-line, ≥ 52 dp, enabled.
    mockFetch.mockResolvedValue(B6_SERVED);
    await renderStatus();
    const button = b6DoneButton();
    expect(within(button!).getByText(B6_DONE)).toBeOnTheScreen();
    expect(screen.getByText(B6_SUB)).toBeOnTheScreen();
    expect(b9MinHeight(button!)).toBeGreaterThanOrEqual(52);
    expect(b6Disabled(button!)).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();
    // Under the cards, above "1 credit used at E2E Center.".
    const tree = b6Tree();
    expect(tree.indexOf('Shake, ')).toBeGreaterThanOrEqual(0);
    expect(tree.indexOf('Shake, ')).toBeLessThan(tree.indexOf(B6_SUB));
    expect(tree.indexOf(B6_SUB)).toBeLessThan(tree.indexOf(USED));

    // The next read (by visit_id) shows the visit cancelled with its tea still served: the button goes.
    mockFetch.mockResolvedValue(b6({ ...b6Cancelled(false), tea_state: 'served' }));
    await advance(REFRESH_MS);
    expect(b6Done()).toBeNull();
    expect(screen.queryByText(B6_DONE)).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('press → tea_done body exact, "Saving…" disabled, no second send; success (and noop) → immediate re-read by visit_id, "Tea: done. Shake: in queue." once, button gone, no error, no vibration', async () => {
    for (const okBody of [{ ok: true }, { ok: true, noop: true }]) {
      mockFetch.mockResolvedValue(B6_SERVED);
      const { view } = await renderStatus();
      a11y.clear();
      mockInvoke.mockReset();
      const d = deferred<QueueInvokeResult>();
      mockInvoke.mockImplementationOnce(() => d.promise);

      await b6Press(b6DoneButton());
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      const body = b6Body(0);
      expect(Object.keys(body).sort()).toEqual(['action', 'idempotencyKey', 'visitId']);
      expect(body.action).toBe('tea_done');
      expect(body.visitId).toBe(VISIT_A.visit_id);
      expect(body.idempotencyKey).toMatch(B6_UUID);

      // In flight: "Saving…" on a disabled button; a second press sends nothing.
      expect(screen.getByText(B6_SAVING)).toBeOnTheScreen();
      const busy = screen.getByRole('button', { name: /^(Saving…|Done with tea)/ });
      expect(b6Disabled(busy)).toBe(true);
      await b6Press(busy);
      expect(mockInvoke).toHaveBeenCalledTimes(1);

      // The server confirms: one read at once (no 10 s wait), by visit_id.
      mockFetch.mockResolvedValue(B6_SHAKE_QUEUED);
      const before = reads();
      const byIdBefore = mockById.mock.calls.length;
      await b6Answer(d, { kind: 'ok', body: okBody });
      expect(reads()).toBe(before + 1);
      expect(mockById.mock.calls.length).toBe(byIdBefore + 1);
      expect(within(shakeCard()).getByText('In queue')).toBeOnTheScreen();
      expect(a11y.announced().filter((m) => /^(Tea|Shake): /.test(m))).toEqual(['Tea: done. Shake: in queue.']);
      expect(b6Done()).toBeNull();
      expect(screen.queryByText(B6_SAVING)).toBeNull();
      expect(screen.queryByText(B6_NO_ANSWER)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(vibrate).not.toHaveBeenCalled();
      await view.unmount();
    }
  });

  it('offline: Done with tea disabled + "Connect to the internet to tell the counter."; a press sends nothing; online again → enabled', async () => {
    mockFetch.mockResolvedValue(B6_SERVED);
    const { props, view } = await renderStatus();
    expect(screen.queryByText(B6_OFFLINE)).toBeNull();

    mockOnline.current = false;
    await rerenderStatus(view, props);
    const off = b6DoneButton();
    expect(b6Disabled(off!)).toBe(true);
    expect(screen.getByText(B6_OFFLINE)).toBeOnTheScreen();
    await b6Press(off!);
    expect(mockInvoke).not.toHaveBeenCalled();

    mockOnline.current = true;
    await rerenderStatus(view, props);
    expect(b6Disabled(b6Done()!)).toBe(false);
    expect(screen.queryByText(B6_OFFLINE)).toBeNull();
  });

  it('no answer → "! We couldn\'t confirm. Try again to check." + Try again, focus to the line (not announced); Try again → same body, same key; ok → re-read, line gone', async () => {
    mockFetch.mockResolvedValue(B6_SERVED);
    await renderStatus();
    await advance(600);
    a11y.clear();
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValueOnce({ kind: 'no_answer' });

    await b6Press(b6DoneButton());
    await advance(600);
    expect(screen.getByText(B6_NO_ANSWER)).toBeOnTheScreen();
    b9GlyphsHidden();
    expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    expect(a11y.focused().filter((t) => t.includes(B6_NO_ANSWER))).toHaveLength(1);
    const { calls, live } = b9AnnouncedOrLive(B6_NO_ANSWER, a11y.announced());
    expect(calls).toBe(0);
    expect(live).toBe(false);

    // Try again: the same request with the same key (no answer = maybe applied, D-48).
    mockInvoke.mockResolvedValueOnce({ kind: 'ok', body: { ok: true } });
    mockFetch.mockResolvedValue(B6_SHAKE_QUEUED);
    const before = reads();
    await b6Press(tryAgain);
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(b6Body(1)).toEqual(b6Body(0));
    expect(b6Body(1).idempotencyKey).toMatch(B6_UUID);
    expect(reads()).toBe(before + 1);
    expect(screen.queryByText(B6_NO_ANSWER)).toBeNull();
    expect(within(shakeCard()).getByText('In queue')).toBeOnTheScreen();
    expect(b6Done()).toBeNull();
  });

  it('state_changed / visit_not_active → silent re-read, no error; a definite answer drops the key (next press = new key)', async () => {
    mockFetch.mockResolvedValue(B6_SERVED);
    await renderStatus();
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValueOnce({
      kind: 'refused',
      status: 409,
      code: 'state_changed',
      body: { ok: false, code: 'state_changed', currentState: 'completed', tokenNo: 12 },
    });
    let before = reads();
    await b6Press(b6DoneButton());
    expect(reads()).toBe(before + 1);
    expect(screen.queryByText(B6_NO_ANSWER)).toBeNull();
    expect(screen.queryByText(/Something went wrong|Already updated|couldn't/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    // The read still says served (as the double returns): pressing again is a new request with a new key.
    mockInvoke.mockResolvedValueOnce({
      kind: 'refused',
      status: 409,
      code: 'visit_not_active',
      body: { ok: false, code: 'visit_not_active' },
    });
    before = reads();
    await b6Press(b6DoneButton());
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(b6Body(1).idempotencyKey).toMatch(B6_UUID);
    expect(b6Body(1).idempotencyKey).not.toBe(b6Body(0).idempotencyKey);
    expect(reads()).toBe(before + 1);
    expect(screen.queryByText(B6_NO_ANSWER)).toBeNull();
    expect(screen.queryByText(/This visit has already ended|Something went wrong/i)).toBeNull();
  });

  it('next read completed → "Enjoy your shake!", announcement "Shake: served. Visit complete." only, polling stops', async () => {
    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'preparing' }));
    await renderStatus();
    await advance(600);
    a11y.clear();

    mockFetch.mockResolvedValue(b6Completed());
    await advance(REFRESH_MS);
    expect(mockById).toHaveBeenLastCalledWith(VISIT_A.visit_id);
    expect(screen.getByRole('header', { name: B9_ENDED_H1 })).toBeOnTheScreen();
    expect(screen.getByText(B9_ENDED_BODY)).toBeOnTheScreen();
    expect(screen.queryByText(B9_NOT_FOUND)).toBeNull();
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    expect(a11y.announced()).toEqual([B6_COMPLETE_SAY]);
    expect(b6Done()).toBeNull();
    const n = reads();
    await advance(3 * REFRESH_MS);
    expect(reads()).toBe(n);
    expect(a11y.announced()).toEqual([B6_COMPLETE_SAY]);
  });

  it('cancelled → announcement "Your visit was cancelled." only; refunded / not refunded copy; token block mint; reason never rendered; polling stops', async () => {
    for (const refunded of [true, false]) {
      mockFetch.mockResolvedValue(b6({}));
      const { view } = await renderStatus();
      await advance(600);
      a11y.clear();

      mockFetch.mockResolvedValue(b6Cancelled(refunded));
      await advance(REFRESH_MS);
      expect(mockById).toHaveBeenLastCalledWith(VISIT_A.visit_id);
      expect(screen.getByRole('header', { name: B6_CANCELLED_H1 })).toBeOnTheScreen();
      expect(screen.getByText(B6_CANCELLED_BODY)).toBeOnTheScreen();
      if (refunded) {
        expect(screen.getByText(B6_REFUNDED)).toBeOnTheScreen();
        expect(screen.queryByText(B6_NOT_REFUNDED)).toBeNull();
      } else {
        expect(screen.getByText(B6_NOT_REFUNDED)).toBeOnTheScreen();
        expect(screen.queryByText(B6_REFUNDED)).toBeNull();
      }
      expect(screen.queryByText(B9_NOT_FOUND)).toBeNull();
      expect(screen.queryByText(B9_ENDED_H1)).toBeNull();
      expect(b9Flat(screen.getByLabelText(TOKEN_LABEL)).backgroundColor).toBe(colors.mint);
      expect(screen.getAllByRole('button', { name: BACK_HOME }).length).toBeGreaterThan(0);
      expect(b6Done()).toBeNull();
      // Exactly one announcement for the transition, no "Tea: cancelled." / "Shake: cancelled." parts.
      expect(a11y.announced()).toEqual([B6_CANCELLED_SAY]);
      // The reason (and the raw end_reason) never reach the screen, not even hidden.
      const tree = b6Tree();
      expect(tree).not.toContain(B6_REASON);
      expect(tree).not.toMatch(/staff_cancelled|day_closed|Member left/);
      const n = reads();
      await advance(3 * REFRESH_MS);
      expect(reads()).toBe(n);
      await view.unmount();
    }
  });

  it('pill `cancelled` (tea and shake): "Cancelled" + hidden "✕", ink on line (P-12; not danger, not mint, not muted)', async () => {
    for (const kind of ['tea', 'shake'] as const) {
      const view = await render(
        <ReactNative.View accessible accessibilityLabel={`${kind} pill`}>
          <OrderStatePill kind={kind} state="cancelled" />
        </ReactNative.View>,
      );
      const holder = screen.getByLabelText(`${kind} pill`);
      expect(within(holder).getByText('Cancelled')).toBeOnTheScreen();
      expect(within(holder).getAllByText('✕', { includeHiddenElements: true }).length).toBeGreaterThan(0);
      b9GlyphsHidden();
      const glyph = within(holder).getByText('✕', { includeHiddenElements: true });
      expect(glyph.props.importantForAccessibility === 'no' || glyph.props.accessibilityElementsHidden === true).toBe(true);
      const look = pillLook(holder, 'Cancelled');
      expect(look.color).toBe(colors.ink);
      expect(look.fills).toContain(colors.line);
      expect(look.fills).not.toContain(colors.mint);
      expect(look.fills).not.toContain(colors.danger);
      expect(look.fills).not.toContain(colors.dangerSoft);
      expect(look.color).not.toBe(colors.muted);
      expect(look.color).not.toBe(colors.danger);
      await view.unmount();
    }
  });

  // 11 B1 (E-16; ux §4 "Vibration on Ready", owner Q-5): was "→ served"; the member is called to the counter at Ready.
  it('tea or shake → ready between two reads while focused → Vibration ×1 each; none on served, none on the first read, none on unchanged reads, none from a route param', async () => {
    // First read already ready: no vibration; unchanged reads: none.
    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    let { view } = await renderStatus();
    await advance(2 * REFRESH_MS);
    expect(vibrate).not.toHaveBeenCalled();
    await view.unmount();

    // Tea queued → preparing → ready between reads: exactly one, at ready.
    mockFetch.mockResolvedValue(b6({ tea_state: 'queued' }));
    ({ view } = await renderStatus());
    expect(vibrate).not.toHaveBeenCalled();
    mockFetch.mockResolvedValue(b6({ tea_state: 'preparing' }));
    await advance(REFRESH_MS);
    expect(vibrate).not.toHaveBeenCalled();
    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    await advance(REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(2 * REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
    // Tea ready → served (handed over): nothing.
    mockFetch.mockResolvedValue(B6_SERVED);
    await advance(REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
    // Tea done + shake queued, then preparing: no vibration.
    mockFetch.mockResolvedValue(B6_SHAKE_QUEUED);
    await advance(REFRESH_MS);
    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'preparing' }));
    await advance(REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(1);
    // Shake ready: one more; unchanged reads: none.
    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'ready' }));
    await advance(REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(2);
    await advance(2 * REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(2);
    // Shake served (visit complete): nothing.
    mockFetch.mockResolvedValue(b6Completed());
    await advance(REFRESH_MS);
    expect(vibrate).toHaveBeenCalledTimes(2);
    await view.unmount();

    // Tea queued → served in one step (ready never seen by a read): nothing; ready is the only trigger.
    vibrate.mockClear();
    mockFetch.mockResolvedValue(b6({ tea_state: 'queued' }));
    ({ view } = await renderStatus());
    mockFetch.mockResolvedValue(B6_SERVED);
    await advance(REFRESH_MS);
    expect(vibrate).not.toHaveBeenCalled();
    await view.unmount();

    // A route that carries made-up params (D-51) and a first read with tea ready: nothing vibrates.
    vibrate.mockClear();
    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    mockParams.current = { centerId: CENTER_A, placed: '7', ready: '1', tea_state: 'ready', vibrate: '1' };
    const route = await render(<VisitRoute />);
    await flush();
    await advance(600);
    expect(screen.getByLabelText(TOKEN_LABEL)).toBeOnTheScreen();
    await advance(2 * REFRESH_MS);
    expect(vibrate).not.toHaveBeenCalled();
    await route.unmount();
  });
});

// ---------------------------------------------------------------------------------------------
// 05 B9 (d) — designer ruling, 10 Dec (spec UX §3 Done-with-tea refusals): with the tea served, every definite
// refusal other than `state_changed` / `visit_not_active` (silent, B6), `rate_limited` (02 copy) and
// `unauthorized` / `pin_change_required` (session) shows "! We couldn't update your tea. Ask at the counter." with
// no "Try again", focus moved to that line (not announced), then exactly one re-read. Check-in copy never appears.
// ---------------------------------------------------------------------------------------------
describe('VisitStatusScreen — Done with tea other refusals (05 B9 d)', () => {
  const B9D_COPY = "We couldn't update your tea. Ask at the counter.";
  const B9D_RATE = 'Too many changes in a short time. Wait a minute and try again.';
  const B9D_NEVER = [/Reload the page/, /Center not found\./, /isn't taking check-ins/, /We couldn't confirm your order/];
  let a11y: ReturnType<typeof b9SpyA11y>;

  beforeEach(() => {
    a11y = b9SpyA11y();
    jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
    mockInvoke.mockReset();
  });

  const expectNoCheckinCopy = () => {
    const tree = b6Tree();
    for (const re of B9D_NEVER) expect(tree).not.toMatch(re);
  };

  for (const [code, status] of [
    ['forbidden', 403],
    ['not_found', 404],
    ['center_inactive', 409],
    ['invalid_transition', 409],
    ['error', 500],
  ] as Array<[string, number]>) {
    it(`${code} → "! ${B9D_COPY}", no Try again, focus on the line (not announced), exactly one re-read`, async () => {
      mockFetch.mockResolvedValue(B6_SERVED);
      await renderStatus();
      await advance(600);
      a11y.clear();
      mockInvoke.mockResolvedValueOnce({ kind: 'refused', status, code, body: { ok: false, code } } as QueueInvokeResult);

      const before = reads();
      await b6Press(b6DoneButton());
      await advance(600);
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(screen.getByText(B9D_COPY)).toBeOnTheScreen();
      expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThan(0);
      b9GlyphsHidden();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(a11y.focused().filter((t) => t.includes(B9D_COPY))).toHaveLength(1);
      expect(a11y.announced().filter((m) => m.includes(B9D_COPY))).toHaveLength(0);
      expect(reads()).toBe(before + 1);
      expectNoCheckinCopy();
    });
  }

  it('rate_limited → the 02 copy "Too many changes in a short time. Wait a minute and try again."; no check-in copy', async () => {
    mockFetch.mockResolvedValue(B6_SERVED);
    await renderStatus();
    await advance(600);
    mockInvoke.mockResolvedValueOnce({
      kind: 'refused',
      status: 429,
      code: 'rate_limited',
      body: { ok: false, code: 'rate_limited' },
    } as QueueInvokeResult);
    await b6Press(b6DoneButton());
    await advance(600);
    expect(screen.getByText(B9D_RATE)).toBeOnTheScreen();
    expect(screen.queryByText(B9D_COPY)).toBeNull();
    expectNoCheckinCopy();
  });
});

// fix/05-bottom-inset (#68; owner B9(g) find, same class): the app is edge-to-edge, so on Android 3-button navigation
// the status screen's last line ("Updated h:mm am") sat under the system navigation bar. Contract (test-utils/
// bottomInset `bottomClearance`: own marginBottom + paddingBottom/marginBottom of every ancestor incl. the
// ScrollView's contentContainerStyle; a `SafeAreaView` with a bottom edge counts insets.bottom): the line keeps the
// content's own bottom padding (24) plus the dynamic `useSafeAreaInsets().bottom`: inset 48 → ≥ 24 + 48; inset 0 →
// ≤ 24 (no gap beyond the design on gesture phones).
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../test-utils/bottomInset';
describe('VisitStatusScreen — "Updated" footer above the Android navigation bar (#68, owner B9(g))', () => {
  const FOOTER_BASE = 24; // the content's own paddingBottom before the fix
  const renderInset = async (bottom: number) => {
    await render(b9gWithInsets(<VisitStatusScreen centerId={CENTER_A} onClose={jest.fn()} />, bottom));
    await flush();
    return screen.getByText(UPDATED);
  };

  it('3-button navigation (insets.bottom = 48): "Updated …" sits ≥ 24 + 48 above the bottom edge', async () => {
    const updated = await renderInset(B9G_NAV);
    expect(b9gClearance(updated, B9G_NAV)).toBeGreaterThanOrEqual(FOOTER_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design (≤ 24)', async () => {
    const updated = await renderInset(0);
    expect(b9gClearance(updated, 0)).toBeLessThanOrEqual(FOOTER_BASE);
  });
});

// ---------------------------------------------------------------------------------------------
// 09 S7 (batch W-CLOCK) — check-in time + live clock on the visit cards (spec AC-17, AC-18; ux §2, UX-AC-5..13;
// plan S7 + Architect review P-8, P-10, P-11). Appended; no case, helper or mock line above is changed.
// Contract (plan S7):
//   - One `useLiveClock(showTimeRow)` per screen (one 1000 ms `setInterval`, shared by both cards); `showTimeRow` = a
//     visit is shown (cards or the completed/cancelled block) and `istCheckInTime(visit.accepted_at) !== null`. No
//     1 s interval in loading, first-load error, no visit, unparsable `accepted_at`, blurred or background.
//   - Each card = plain container with (1) the existing accessible block, label unchanged, and (2) a time row View:
//     `accessible`, `accessibilityLabel` `Checked in {istCheckInSpoken}`, testID `visit-card-time-tea|shake`, no role,
//     `flexDirection: 'row'`, `flexWrap: 'wrap'`, `justifyContent: 'space-between'`, holding the Text
//     `Checked in {istCheckInTime}` (ink, 14) and the clock Text `Now {istClockSeconds}` (ink, 14, 600, tabular-nums,
//     `importantForAccessibility="no-hide-descendants"`, `accessibilityElementsHidden`, testID
//     `visit-card-clock-tea|shake`). No live region, no announcement, no label that changes with the second.
//   - Q-1 (a), P-8: one row of the same shape under the completed / cancelled block: testIDs `visit-ended-time`,
//     `visit-ended-clock`.
// The device zone is forced to UTC−05:00 for this block (test-utils/deviceZone.ts; jest's sandboxed process.env cannot
// change TZ), so IST is proven by the fixed offset, not by the device zone.
// ---------------------------------------------------------------------------------------------
import { forceNonIstDeviceZone as s7ForceZone } from '../test-utils/deviceZone';
describe('VisitStatusScreen — check-in time + live clock (09 S7)', () => {
  const S7_NOW = new Date('2026-12-21T05:13:07.000Z'); // 10:43:07 am IST
  const S7_ACCEPTED = '2026-12-21T05:12:30.000+00:00'; // 10:42 am IST
  const S7_SHOWN = 'Checked in 21 Dec, 10:42 am';
  const S7_LABEL = 'Checked in 21 December, 10:42 am';
  const s7Visit = (over: Record<string, unknown> = {}) => b6({ accepted_at: S7_ACCEPTED, service_day: '2026-12-21', ...over });
  const s7Completed = () =>
    b6({
      accepted_at: S7_ACCEPTED,
      service_day: '2026-12-21',
      status: 'completed',
      end_reason: 'served',
      ended_at: '2026-12-21T05:40:00.000+00:00',
      tea_state: 'completed',
      shake_state: 'served',
    });
  const s7Cancelled = () =>
    b6({
      accepted_at: S7_ACCEPTED,
      service_day: '2026-12-21',
      status: 'cancelled',
      end_reason: 'staff_cancelled',
      ended_at: '2026-12-21T05:30:00.000+00:00',
      tea_state: 'cancelled',
      shake_state: 'cancelled',
      refunded: false,
    });

  const ROW = { tea: 'visit-card-time-tea', shake: 'visit-card-time-shake', ended: 'visit-ended-time' } as const;
  const CLOCK = { tea: 'visit-card-clock-tea', shake: 'visit-card-clock-shake', ended: 'visit-ended-clock' } as const;
  type S7Where = keyof typeof ROW;
  const s7Row = (w: S7Where) => screen.getByTestId(ROW[w]);
  const s7Clock = (w: S7Where) => screen.getByTestId(CLOCK[w], { includeHiddenElements: true });
  const s7ClockText = (w: S7Where) => textOf(s7Clock(w) as never);
  const s7NoRows = () => {
    for (const id of [...Object.values(ROW), ...Object.values(CLOCK)]) {
      expect(screen.queryByTestId(id, { includeHiddenElements: true })).toBeNull();
    }
    expect(screen.queryAllByText(/^Now /, { includeHiddenElements: true })).toHaveLength(0);
    expect(screen.queryAllByText(/^Checked in /, { includeHiddenElements: true })).toHaveLength(0);
  };
  const s7Entry = (testID: string) => {
    const e = b9Walk().find((x) => x.node.props.testID === testID);
    if (!e) throw new Error(`no host element with testID ${testID}`);
    return e;
  };

  // Live 1000 ms intervals (created minus cleared): the clock's timer, told apart from the 10 s status poll.
  let siSpy: jest.SpyInstance;
  let ciSpy: jest.SpyInstance;
  const live1s = () => {
    const cleared = new Set(ciSpy.mock.calls.map((c) => c[0]));
    return siSpy.mock.calls
      .map((c, i) => (c[1] === 1000 ? { id: siSpy.mock.results[i]?.value } : null))
      .filter((x): x is { id: unknown } => x !== null && !cleared.has(x.id)).length;
  };

  let s7RestoreZone: (() => void) | undefined;
  afterEach(() => {
    s7RestoreZone?.();
    s7RestoreZone = undefined;
  });

  beforeEach(() => {
    s7RestoreZone = s7ForceZone();
    expect(new Date(S7_NOW).getTimezoneOffset()).toBe(300); // the forced zone took effect (not IST, −330)
    expect(new Date(S7_NOW).getHours()).toBe(0); // 00:13 local, 10:43 IST
    jest.setSystemTime(S7_NOW);
    mockFetch.mockResolvedValue(s7Visit());
    siSpy = jest.spyOn(globalThis, 'setInterval');
    ciSpy = jest.spyOn(globalThis, 'clearInterval');
    jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
  });

  it('AC-17 / UX-AC-5: both cards show "Checked in 21 Dec, 10:42 am" in a time row; card labels unchanged', async () => {
    const first = await renderStatus();
    for (const w of ['tea', 'shake'] as const) {
      const row = s7Row(w);
      expect(within(row).getByText(S7_SHOWN)).toBeOnTheScreen();
      expect(within(row).getByTestId(CLOCK[w], { includeHiddenElements: true })).toBeTruthy();
    }
    // UX-AC-5 other values (same screen, fresh mounts).
    expect(teaCard().props.accessibilityLabel).toBe(B9_TEA_QUEUED);
    expect(shakeCard().props.accessibilityLabel).toBe(B9_SHAKE_LOCKED);
    await first.view.unmount();
    for (const [iso, shown] of [
      ['2026-12-20T18:35:00Z', 'Checked in 21 Dec, 12:05 am'],
      ['2026-12-21T06:30:00Z', 'Checked in 21 Dec, 12:00 pm'],
    ] as const) {
      mockFetch.mockResolvedValue(s7Visit({ accepted_at: iso }));
      const next = await renderStatus();
      expect(within(s7Row('tea')).getByText(shown)).toBeOnTheScreen();
      expect(within(s7Row('shake')).getByText(shown)).toBeOnTheScreen();
      await next.view.unmount();
    }
  });

  it('AC-18 / UX-AC-6: "Now 10:43:07 am" on both cards, +1 s → "Now 10:43:08 am" on both, one 1 s interval for the screen', async () => {
    const { view } = await renderStatus();
    expect(s7ClockText('tea')).toBe('Now 10:43:07 am');
    expect(s7ClockText('shake')).toBe('Now 10:43:07 am');
    expect(live1s()).toBe(1);
    await advance(1000);
    expect(s7ClockText('tea')).toBe('Now 10:43:08 am');
    expect(s7ClockText('shake')).toBe('Now 10:43:08 am');
    for (let i = 0; i < 3; i++) await advance(1000);
    expect(s7ClockText('tea')).toBe('Now 10:43:11 am');
    expect(s7ClockText('shake')).toBe(s7ClockText('tea'));
    expect(live1s()).toBe(1);
    // The clock adds no read: still the one mount read before the 10 s poll.
    expect(reads()).toBe(1);
    await view.unmount();
    expect(live1s()).toBe(0);
  });

  it('UX-AC-6 midnight: 11:59:59 pm → 12:00:00 am; the check-in date stays "21 Dec"', async () => {
    jest.setSystemTime(new Date('2026-12-21T18:29:59.000Z'));
    await renderStatus();
    expect(s7ClockText('tea')).toBe('Now 11:59:59 pm');
    await advance(1000);
    expect(s7ClockText('tea')).toBe('Now 12:00:00 am');
    expect(s7ClockText('shake')).toBe('Now 12:00:00 am');
    expect(within(s7Row('tea')).getByText(S7_SHOWN)).toBeOnTheScreen();
  });

  it('UX-AC-7: blur → no 1 s timer, clock frozen; refocus after 30 s → current time at once; background the same; unmount → none', async () => {
    const { props, view } = await renderStatus();
    await advance(2000);
    expect(s7ClockText('tea')).toBe('Now 10:43:09 am');

    mockFocused.current = false;
    await rerenderStatus(view, props);
    expect(live1s()).toBe(0);
    await advance(30_000);
    expect(s7ClockText('tea')).toBe('Now 10:43:09 am');
    expect(live1s()).toBe(0);

    mockFocused.current = true;
    await rerenderStatus(view, props);
    expect(s7ClockText('tea')).toBe('Now 10:43:39 am');
    expect(s7ClockText('shake')).toBe('Now 10:43:39 am');
    expect(live1s()).toBe(1);
    await advance(1000);
    expect(s7ClockText('tea')).toBe('Now 10:43:40 am');

    await setAppState('background');
    expect(live1s()).toBe(0);
    await advance(30_000);
    expect(s7ClockText('tea')).toBe('Now 10:43:40 am');
    await setAppState('active');
    await flush();
    expect(s7ClockText('tea')).toBe('Now 10:44:10 am');
    expect(live1s()).toBe(1);

    await view.unmount();
    expect(live1s()).toBe(0);
  });

  it('UX-AC-8: loading, first-load error and no visit → no time row, no "Now …", no 1 s timer', async () => {
    // Loading: first read held.
    mockFetch.mockReset();
    const held = readLater();
    let { view } = await renderStatus();
    expect(screen.getByText(LOADING)).toBeOnTheScreen();
    s7NoRows();
    await advance(3000);
    expect(live1s()).toBe(0);
    held.resolve(null);
    await flush();
    await view.unmount();

    // First-load error.
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new Error('network'));
    ({ view } = await renderStatus());
    expect(screen.getByText(B9_LOAD_ERROR)).toBeOnTheScreen();
    s7NoRows();
    await advance(3000);
    expect(live1s()).toBe(0);
    await view.unmount();

    // No active visit.
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(null);
    ({ view } = await renderStatus());
    expect(screen.getByText(B9_NOT_FOUND)).toBeOnTheScreen();
    s7NoRows();
    await advance(3000);
    expect(live1s()).toBe(0);
    await view.unmount();
  });

  it('Q-1 (a) completed: one row under "Enjoy your shake!" (visit-ended-time / -clock), ticking; no card rows; polling stopped', async () => {
    await renderStatus();
    mockFetch.mockResolvedValue(s7Completed());
    await advance(REFRESH_MS);
    expect(screen.getByRole('header', { name: B9_ENDED_H1 })).toBeOnTheScreen();
    expect(screen.queryByTestId(ROW.tea)).toBeNull();
    expect(screen.queryByTestId(ROW.shake)).toBeNull();
    const row = s7Row('ended');
    expect(row.props.accessible).toBe(true);
    expect(row.props.accessibilityLabel).toBe(S7_LABEL);
    expect(within(row).getByText(S7_SHOWN)).toBeOnTheScreen();
    expect(s7ClockText('ended')).toBe('Now 10:43:17 am');
    const clock = s7Entry(CLOCK.ended);
    expect(clock.node.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(clock.node.props.accessibilityElementsHidden).toBe(true);
    // Under the ended block: after its body line in reading order.
    const order = b9Walk();
    const bodyIdx = order.findIndex((e) => e.node.type === 'Text' && b9OwnText(e.node) === B9_ENDED_BODY);
    const rowIdx = order.findIndex((e) => e.node.props.testID === ROW.ended);
    expect(bodyIdx).toBeGreaterThanOrEqual(0);
    expect(rowIdx).toBeGreaterThan(bodyIdx);
    // The clock keeps ticking after polling stopped.
    const n = reads();
    expect(live1s()).toBe(1);
    await advance(3000);
    expect(s7ClockText('ended')).toBe('Now 10:43:20 am');
    expect(reads()).toBe(n);
  });

  it('Q-1 (a) first read already ended (active, shake served): ended row shown, no card rows', async () => {
    mockFetch.mockResolvedValue(s7Visit({ tea_state: 'completed', shake_state: 'served' }));
    await renderStatus();
    expect(screen.getByRole('header', { name: B9_ENDED_H1 })).toBeOnTheScreen();
    expect(s7Row('ended').props.accessibilityLabel).toBe(S7_LABEL);
    expect(s7ClockText('ended')).toBe('Now 10:43:07 am');
    expect(screen.queryByTestId(ROW.tea)).toBeNull();
    expect(live1s()).toBe(1);
  });

  it('Q-1 (a) cancelled: one row under the cancelled block, same shape; no card rows', async () => {
    await renderStatus();
    mockFetch.mockResolvedValue(s7Cancelled());
    await advance(REFRESH_MS);
    expect(screen.getByRole('header', { name: B6_CANCELLED_H1 })).toBeOnTheScreen();
    expect(screen.queryByTestId(ROW.tea)).toBeNull();
    expect(screen.queryByTestId(ROW.shake)).toBeNull();
    const row = s7Row('ended');
    expect(row.props.accessible).toBe(true);
    expect(row.props.accessibilityLabel).toBe(S7_LABEL);
    expect(within(row).getByText(S7_SHOWN)).toBeOnTheScreen();
    const order = b9Walk();
    const bodyIdx = order.findIndex((e) => e.node.type === 'Text' && b9OwnText(e.node) === B6_NOT_REFUNDED);
    expect(order.findIndex((e) => e.node.props.testID === ROW.ended)).toBeGreaterThan(bodyIdx);
    expect(bodyIdx).toBeGreaterThanOrEqual(0);
    await advance(1000);
    expect(s7ClockText('ended')).toBe('Now 10:43:18 am');
    expect(live1s()).toBe(1);
  });

  it('UX-AC-9 offline: "No connection" banner, both rows stay, the clock keeps advancing', async () => {
    const { props, view } = await renderStatus();
    mockOnline.current = false;
    await rerenderStatus(view, props);
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(within(s7Row('tea')).getByText(S7_SHOWN)).toBeOnTheScreen();
    expect(within(s7Row('shake')).getByText(S7_SHOWN)).toBeOnTheScreen();
    const before = s7ClockText('tea');
    await advance(1000);
    expect(s7ClockText('tea')).not.toBe(before);
    expect(s7ClockText('tea')).toBe('Now 10:43:08 am');
    await advance(2000);
    expect(s7ClockText('shake')).toBe('Now 10:43:10 am');
    expect(live1s()).toBe(1);
  });

  it('UX-AC-10: unparsable accepted_at → cards as today, no time row, no NaN / Invalid, no 1 s timer', async () => {
    mockFetch.mockResolvedValue(s7Visit({ accepted_at: 'not a date' }));
    await renderStatus();
    expect(teaCard().props.accessibilityLabel).toBe(B9_TEA_QUEUED);
    expect(shakeCard().props.accessibilityLabel).toBe(B9_SHAKE_LOCKED);
    s7NoRows();
    const tree = b6Tree();
    expect(tree).not.toMatch(/NaN|Invalid/);
    await advance(3000);
    expect(live1s()).toBe(0);
  });

  it('UX-AC-11: card label unchanged; next stop = time row "Checked in 21 December, 10:42 am" (no role); clock hidden; no live region; 5 ticks change no label, announce nothing, move no focus', async () => {
    await renderStatus();
    await advance(200); // the first-read focus (100 ms) has happened
    expect(teaCard().props.accessibilityLabel).toBe(B9_TEA_QUEUED);
    expect(shakeCard().props.accessibilityLabel).toBe(B9_SHAKE_LOCKED);
    for (const w of ['tea', 'shake'] as const) {
      const row = s7Entry(ROW[w]);
      expect(row.node.props.accessible).toBe(true);
      expect(row.node.props.accessibilityLabel).toBe(S7_LABEL);
      expect(row.node.props.accessibilityRole ?? row.node.props.role).toBeUndefined();
      // The row is its own stop: not grouped inside the card's accessible block, and the card does not contain it.
      expect(b9Grouped(row)).toBe(false);
      expect(b9InLiveRegion(row)).toBe(false);
      const clock = s7Entry(CLOCK[w]);
      expect(clock.node.props.importantForAccessibility).toBe('no-hide-descendants');
      expect(clock.node.props.accessibilityElementsHidden).toBe(true);
      expect(clock.node.props.accessibilityLiveRegion).toBeUndefined();
      expect(b9InLiveRegion(clock)).toBe(false);
      expect(b9Hidden(clock)).toBe(true);
    }
    // Swipe order: tea card → tea row → shake card → shake row.
    const stops = b9Walk().filter((e) => e.node.props.accessible === true && !b9Hidden(e));
    const at = (pred: (e: B9Entry) => boolean) => stops.findIndex(pred);
    const teaIdx = at((e) => e.node.props.accessibilityLabel === B9_TEA_QUEUED);
    const teaRowIdx = at((e) => e.node.props.testID === ROW.tea);
    const shakeIdx = at((e) => e.node.props.accessibilityLabel === B9_SHAKE_LOCKED);
    const shakeRowIdx = at((e) => e.node.props.testID === ROW.shake);
    expect(teaIdx).toBeGreaterThanOrEqual(0);
    expect(teaRowIdx).toBe(teaIdx + 1);
    expect(shakeIdx).toBe(teaRowIdx + 1);
    expect(shakeRowIdx).toBe(shakeIdx + 1);
    // No visible "Now" text is an accessibility stop of its own.
    expect(screen.queryAllByText(/^Now /)).toHaveLength(0);

    const labels = () => b9Walk().map((e) => e.node.props.accessibilityLabel).filter((l): l is string => typeof l === 'string');
    const before = labels();
    expect(before.some((l) => /\d{1,2}:\d{2}:\d{2}/.test(l))).toBe(false);
    const send = jest.mocked(AccessibilityInfo.sendAccessibilityEvent);
    const setFocus = jest.mocked(AccessibilityInfo.setAccessibilityFocus);
    announce.mockClear();
    announceOpts.mockClear();
    send.mockClear();
    setFocus.mockClear();
    for (let i = 0; i < 5; i++) await advance(1000);
    expect(s7ClockText('tea')).toBe('Now 10:43:12 am');
    expect(labels()).toEqual(before);
    expect(announce).not.toHaveBeenCalled();
    expect(announceOpts).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(setFocus).not.toHaveBeenCalled();
  });

  it('UX-AC-12 / 13 structure: row wraps (row, wrap, space-between), no numberOfLines / maxFontSizeMultiplier; ink 14 text, clock 600 tabular-nums', async () => {
    await renderStatus();
    for (const w of ['tea', 'shake'] as const) {
      const walk = b9Walk(); // one walk: ancestor identity holds within one toJSON()
      const row = walk.find((x) => x.node.props.testID === ROW[w]);
      if (!row) throw new Error(`no host element with testID ${ROW[w]}`);
      const rs = b9Flat(row.node);
      expect(rs.flexDirection).toBe('row');
      expect(rs.flexWrap).toBe('wrap');
      expect(rs.justifyContent).toBe('space-between');
      expect(row.node.props.maxFontSizeMultiplier).toBeUndefined();
      const texts = walk.filter(
        (e) => e.node.type === 'Text' && e.ancestors.includes(row.node) && b9OwnText(e.node) !== '',
      );
      expect(texts.map((e) => b9OwnText(e.node))).toEqual([S7_SHOWN, 'Now 10:43:07 am']);
      for (const t of texts) {
        expect(t.node.props.numberOfLines).toBeUndefined();
        expect(t.node.props.maxFontSizeMultiplier).toBeUndefined();
        expect(t.node.props.ellipsizeMode).toBeUndefined();
        const ts = b9Flat(t.node);
        expect(ts.color).toBe(colors.ink);
        expect(ts.fontSize).toBe(14);
      }
      const clockStyle = b9Flat(s7Entry(CLOCK[w]).node);
      expect(clockStyle.fontWeight).toBe('600');
      expect(clockStyle.fontVariant).toEqual(expect.arrayContaining(['tabular-nums']));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 10 S10 (W-CARDS) — shake ice on the member's Shake card (10 ux.md §4, §6 I11, I12; spec AC-22; UX-AC-16, 17, 24, 26;
// D-68). `my_visits` (select=*) returns `ice_label` (the order's snapshot) or null; the card shows
// "{shake_label} · {ice_label}" and reads "Shake, {shake_label}, {ice_label lower-cased}, {state}." (+ helper); null /
// absent / empty → byte-identical to today. The Tea card, token block and 09 time row are unchanged.
// Red before S10's code: the Shake card shows "Vanilla" and reads "Shake, Vanilla, waiting for tea. …".
// ---------------------------------------------------------------------------------------------
describe('VisitStatusScreen — 10 S10 shake ice (UX-AC-16, 17, 24, 26)', () => {
  const withIce = (v: MyVisit, ice: unknown): MyVisit => ({ ...v, ice_label: ice }) as MyVisit;
  const ICE_LOCKED = 'Shake, Vanilla, with ice, waiting for tea. Your shake is ordered. It joins the shake queue when your tea is done.';

  it('UX-AC-16: ice "With ice" → Shake card line exactly "Vanilla · With ice"; TalkBack "Shake, Vanilla, with ice, waiting for tea. …"; Tea card unchanged', async () => {
    mockFetch.mockResolvedValue(withIce(VISIT_A, 'With ice'));
    await renderStatus();
    expect(within(shakeCard()).getByText('Vanilla · With ice')).toBeOnTheScreen();
    expect(within(shakeCard()).queryByText('Vanilla')).toBeNull();
    expect(shakeCard().props.accessibilityLabel).toBe(ICE_LOCKED);
    expect(teaCard().props.accessibilityLabel).toBe(B9_TEA_QUEUED);
    expect(within(teaCard()).queryByText(/ice/i, { includeHiddenElements: true })).toBeNull();
  });

  it('UX-AC-16: a queued shake with ice → "Shake, Vanilla, without ice, …" keeps the state part of the label', async () => {
    mockFetch.mockResolvedValue(withIce(visit({ tea_state: 'completed', shake_state: 'queued' }), 'Without ice'));
    await renderStatus();
    expect(within(shakeCard()).getByText('Vanilla · Without ice')).toBeOnTheScreen();
    expect(String(shakeCard().props.accessibilityLabel)).toMatch(/^Shake, Vanilla, without ice, /);
  });

  it('UX-AC-17 (render half): the card shows the snapshot label from the read as stored, across reads', async () => {
    mockFetch.mockResolvedValue(withIce(VISIT_A, 'With ice'));
    await renderStatus();
    expect(within(shakeCard()).getByText('Vanilla · With ice')).toBeOnTheScreen();
    await advance(REFRESH_MS);
    expect(reads()).toBe(2);
    expect(within(shakeCard()).getByText('Vanilla · With ice')).toBeOnTheScreen();
  });

  it('UX-AC-15 (member half): ice_label null, empty or absent → "Vanilla" and the label exactly as today', async () => {
    for (const v of [withIce(VISIT_A, null), withIce(VISIT_A, ''), VISIT_A]) {
      mockFetch.mockResolvedValue(v);
      const { view } = await renderStatus();
      expect(within(shakeCard()).getByText('Vanilla')).toBeOnTheScreen();
      expect(shakeCard().props.accessibilityLabel).toBe(B9_SHAKE_LOCKED);
      expect(within(shakeCard()).queryByText(/ice/i, { includeHiddenElements: true })).toBeNull();
      await view.unmount();
    }
  });

  it('UX-AC-24 / 26: the ice item line keeps the plain line style (ink), wraps (no numberOfLines), no icon', async () => {
    const { view } = await renderStatus();
    const plain = StyleSheet.flatten(within(shakeCard()).getByText('Vanilla').props.style as never);
    await view.unmount();
    mockFetch.mockResolvedValue(withIce(VISIT_A, 'With ice'));
    await renderStatus();
    const line = within(shakeCard()).getByText('Vanilla · With ice');
    expect(StyleSheet.flatten(line.props.style as never)).toEqual(plain);
    expect(line.props.numberOfLines).toBeUndefined();
    expect(within(shakeCard()).queryByText(/[❄❅❆🧊]/u, { includeHiddenElements: true })).toBeNull();
  });
});

// 11 A8 — member `ready` (spec "11-A compatibility strings", C-3; AC-32 [A compat]; ux §4; UX-AC-15 ready half; E-16).
// Contract (tester, A8): tea or shake `ready` → pill "Ready, Collect!!" with a hidden "●", ink on mint; helper "Collect
// your tea at the tea counter." / "Collect your shake at the shake counter."; the card's one accessible label reads
// the state as "ready, collect" (never "!!"): "Tea, Ginger, hot, ready, collect. Collect your tea at the tea counter.";
// "Done with tea" stays tied to tea `served` only (not shown on `ready`). 11 B1 (E-16): tea `served` now reads "Enjoy
// your tea" (was "Ready at the tea counter" in 11-A); announcements and the ready vibration are pinned in the B1 block.
describe('VisitStatusScreen — 11 A8 member ready (AC-32 compat)', () => {
  beforeEach(() => {
    jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
  });

  it('tea ready → "Ready, Collect!!" ● (hidden), helper, label "…, ready, collect. …", no "Done with tea"', async () => {
    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    await renderStatus();
    expect(within(teaCard()).getByText('Ready, Collect!!')).toBeOnTheScreen();
    expect(within(teaCard()).getByText('Collect your tea at the tea counter.')).toBeOnTheScreen();
    expect(teaCard().props.accessibilityLabel).toBe('Tea, Ginger, hot, ready, collect. Collect your tea at the tea counter.');
    expect(String(teaCard().props.accessibilityLabel)).not.toContain('!');
    const glyph = within(teaCard()).getByText('●', { includeHiddenElements: true }) as unknown as HostNode;
    const hidden =
      glyph.props.importantForAccessibility === 'no' ||
      glyph.props.importantForAccessibility === 'no-hide-descendants' ||
      glyph.props.accessibilityElementsHidden === true;
    expect(hidden).toBe(true);
    const look = pillLook(teaCard(), 'Ready, Collect!!');
    expect(look.fills).toContain(colors.mint);
    expect(look.color).toBe(colors.ink);
    expect(b6Done()).toBeNull();
    expect(screen.queryByText(B6_DONE)).toBeNull();
    expect(screen.queryByText(B6_SUB)).toBeNull();
  });

  it('shake ready → "Ready, Collect!!", helper "Collect your shake at the shake counter.", label exact', async () => {
    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'ready' }));
    await renderStatus();
    expect(within(shakeCard()).getByText('Ready, Collect!!')).toBeOnTheScreen();
    expect(within(shakeCard()).getByText('Collect your shake at the shake counter.')).toBeOnTheScreen();
    expect(shakeCard().props.accessibilityLabel).toBe('Shake, Vanilla, ready, collect. Collect your shake at the shake counter.');
    expect(b6Done()).toBeNull();
  });

  it('tea ready → served on the next read: "Enjoy your tea" (11 B1) and "Done with tea" appears', async () => {
    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    await renderStatus();
    expect(b6Done()).toBeNull();
    mockFetch.mockResolvedValue(B6_SERVED);
    await advance(REFRESH_MS);
    expect(within(teaCard()).getByText('Enjoy your tea')).toBeOnTheScreen();
    expect(within(teaCard()).queryByText('Ready at the tea counter')).toBeNull();
    expect(within(teaCard()).queryByText('Ready, Collect!!')).toBeNull();
    expect(b6DoneButton()).toBeOnTheScreen();
  });
});

// 11 B1 — W-B-LABELS (ux §4, §7 `member.states`; spec E-16; UX-AC-15; AC-32 final).
// Contract (tester, B1):
//   - Tea `served` (= handed over): pill "Enjoy your tea" with a hidden "✓", ink on mint; helper "Tap Done with tea when
//     you've finished."; the card's one accessible label "Tea, Ginger, hot, enjoy your tea. Tap Done with tea when
//     you've finished."; "Done with tea" (05 copy unchanged) shows only while tea is `served` and the visit is active.
//   - Ready (tea or shake): as 11-A ("Ready, Collect!!" ●, helpers); no "Done with tea" while tea is ready.
//   - Announcements (existing mechanism: one polite announcement per read with every changed order, tea first):
//     entering `ready` → "Tea: ready, collect." / "Shake: ready, collect." exactly once per transition (never "!!");
//     unchanged reads say nothing. Every state announcement is free of "!".
//   - Vibration: see the 05 B6 vibration case (now on entering `ready`, never on `served`).
//   - No `accessibilityLiveRegion` on the status screen (ux §0 10: focus or announce, never both; verifier item).
describe('VisitStatusScreen — 11 B1 final member labels, announcements (UX-AC-15)', () => {
  let vibrate: jest.SpyInstance;
  beforeEach(() => {
    vibrate = jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
  });

  type B1Node = { props: Record<string, unknown>; children?: Array<B1Node | string> };
  const b1Nodes = (n: B1Node, out: B1Node[] = []): B1Node[] => {
    out.push(n);
    for (const c of n.children ?? []) if (typeof c !== 'string') b1Nodes(c, out);
    return out;
  };
  /** Host nodes with a live region (walks host children of `screen.root`; no tree serialisation). */
  const liveRegions = () =>
    b1Nodes(screen.root as unknown as B1Node).filter(
      (n) => n.props.accessibilityLiveRegion !== undefined && n.props.accessibilityLiveRegion !== 'none',
    );

  it('tea served → "Enjoy your tea" ✓ (hidden), helper, label exact, ink on mint, "Done with tea" shown; no "●", no "Ready at the tea counter"', async () => {
    mockFetch.mockResolvedValue(B6_SERVED);
    await renderStatus();
    expect(within(teaCard()).getByText('Enjoy your tea')).toBeOnTheScreen();
    expect(within(teaCard()).getByText("Tap Done with tea when you've finished.")).toBeOnTheScreen();
    expect(teaCard().props.accessibilityLabel).toBe(
      "Tea, Ginger, hot, enjoy your tea. Tap Done with tea when you've finished.",
    );
    const glyph = within(teaCard()).getByText('✓', { includeHiddenElements: true }) as unknown as HostNode;
    const hidden =
      glyph.props.importantForAccessibility === 'no' ||
      glyph.props.importantForAccessibility === 'no-hide-descendants' ||
      glyph.props.accessibilityElementsHidden === true;
    expect(hidden).toBe(true);
    expect(within(teaCard()).queryAllByText('●', { includeHiddenElements: true })).toHaveLength(0);
    const look = pillLook(teaCard(), 'Enjoy your tea');
    expect(look.fills).toContain(colors.mint);
    expect(look.color).toBe(colors.ink);
    expect(screen.queryByText('Ready at the tea counter')).toBeNull();
    expect(screen.queryByText('Collect your tea at the tea counter.')).toBeNull();
    expect(b6DoneButton()).toBeOnTheScreen();
    expect(screen.getByText(B6_SUB)).toBeOnTheScreen();
    expect(liveRegions()).toHaveLength(0);
  });

  it('UX-AC-15: tea ready (no Done with tea) → served ("Enjoy your tea", hint, Done with tea) → shake ready ("Ready, Collect!!", shake helper)', async () => {
    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    await renderStatus();
    expect(within(teaCard()).getByText('Ready, Collect!!')).toBeOnTheScreen();
    expect(within(teaCard()).getByText('Collect your tea at the tea counter.')).toBeOnTheScreen();
    expect(b6Done()).toBeNull();
    expect(screen.queryByText(B6_DONE)).toBeNull();
    expect(liveRegions()).toHaveLength(0);

    mockFetch.mockResolvedValue(B6_SERVED);
    await advance(REFRESH_MS);
    expect(within(teaCard()).getByText('Enjoy your tea')).toBeOnTheScreen();
    expect(within(teaCard()).getByText("Tap Done with tea when you've finished.")).toBeOnTheScreen();
    expect(within(teaCard()).queryByText('Ready, Collect!!')).toBeNull();
    expect(b6DoneButton()).toBeOnTheScreen();

    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'ready' }));
    await advance(REFRESH_MS);
    expect(within(shakeCard()).getByText('Ready, Collect!!')).toBeOnTheScreen();
    expect(within(shakeCard()).getByText('Collect your shake at the shake counter.')).toBeOnTheScreen();
    expect(b6Done()).toBeNull();
    expect(liveRegions()).toHaveLength(0);
  });

  it('announcements: entering ready → "Tea: ready, collect." / "Shake: ready, collect." once per transition; served announces once, never "!"', async () => {
    mockFetch.mockResolvedValue(b6({ tea_state: 'preparing' }));
    await renderStatus();
    expect(stateAnnouncements()).toEqual([]);

    mockFetch.mockResolvedValue(b6({ tea_state: 'ready' }));
    await advance(REFRESH_MS);
    expect(stateAnnouncements()).toEqual(['Tea: ready, collect.']);
    // Once per transition: further reads with tea still ready say nothing.
    await advance(3 * REFRESH_MS);
    expect(stateAnnouncements()).toEqual(['Tea: ready, collect.']);

    // Ready → served: one announcement for the tea (the existing mechanism), not a second "ready, collect".
    mockFetch.mockResolvedValue(B6_SERVED);
    await advance(REFRESH_MS);
    const afterServed = stateAnnouncements();
    expect(afterServed).toHaveLength(2);
    expect(afterServed[1]).toMatch(/^Tea: /);
    expect(afterServed[1]).not.toMatch(/ready, collect/);

    // Tea done → shake queued → preparing → ready: "Shake: ready, collect." exactly once.
    mockFetch.mockResolvedValue(B6_SHAKE_QUEUED);
    await advance(REFRESH_MS);
    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'preparing' }));
    await advance(REFRESH_MS);
    const beforeShakeReady = stateAnnouncements().length;
    mockFetch.mockResolvedValue(b6({ tea_state: 'completed', shake_state: 'ready' }));
    await advance(REFRESH_MS);
    expect(stateAnnouncements().slice(beforeShakeReady)).toEqual(['Shake: ready, collect.']);
    await advance(2 * REFRESH_MS);
    expect(stateAnnouncements().filter((m) => m === 'Shake: ready, collect.')).toHaveLength(1);
    expect(stateAnnouncements().filter((m) => m === 'Tea: ready, collect.')).toHaveLength(1);

    // No state announcement ever reads "!!" (the pill's "Ready, Collect!!" is shown, not spoken).
    for (const m of stateAnnouncements()) expect(m).not.toContain('!');
    expect(vibrate).toHaveBeenCalledTimes(2);
  });
});

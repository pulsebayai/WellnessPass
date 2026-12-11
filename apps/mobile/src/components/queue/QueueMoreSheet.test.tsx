// 05 B5 — Queue "More" menu (spec UX §2h, §1; UX-AC-1 (Member view reachable), UX-AC-22 (sheet focus); plan B5;
// owner-approved #9: Member view and the console hint move from the staff home into More).
// Contract (tester, B5; the plan names the content, these details are pinned here):
//   - `QueueMoreSheet({ visible, onClose, onSignOut, onMemberView?, isCenterAdmin, returnFocusTo? })`, named export of
//     components/queue/QueueMoreSheet.tsx, built on the shared `BottomSheet` (title "More", "Close", hardware back =
//     the Modal's `onRequestClose` = Close; `returnFocusTo` as in BottomSheet).
//   - Rows, in this order (B7 adds "Not served (refunds)" first; nothing here asserts its absence): "Member view"
//     (only when `onMemberView` is given, i.e. the staff member has ≥ 1 membership), "Sign out". Each row is ONE
//     element with `accessibilityRole="button"` and accessible name exactly its text, `minHeight` ≥ 56; a press calls
//     its handler once (Member view → HomeScreen's in-memory `setMemberView(true)`).
//   - Center admins (`isCenterAdmin`) see the muted line "Manage staff and members on the web console." below the
//     rows; staff never; the 02 copy "Manage staff on the web console." is gone everywhere.
//   - In place (HomeScreen, staff branch, Queue shown): the Queue header "More" (label "More options") opens the
//     sheet; focus goes to the title "More" on open and back to the "More" button on close
//     (`AccessibilityInfo.sendAccessibilityEvent(node, 'focus')` or `setAccessibilityFocus`); More → Member view → the
//     wallet with its "Member view" pill and "Staff view"; "Staff view" → the Queue in place again.
// Doubles: `lib/supabase` answers `staff_queue` ([]) and `platform_settings` only (any other table is an error);
// `lib/wallet` is mocked (as in HomeScreen.test.tsx); expo-router (`useIsFocused` true) and NetInfo (online) doubles.
const mockDb = { queueReads: 0, otherTables: [] as string[] };
jest.mock('../../lib/supabase', () => {
  const builder = (table: string) => {
    const run = (): Promise<{ data: unknown; error: unknown }> => {
      if (table === 'staff_queue') {
        mockDb.queueReads += 1;
        return Promise.resolve({ data: [], error: null });
      }
      if (table === 'platform_settings') return Promise.resolve({ data: { staff_poll_interval_ms: 2000 }, error: null });
      mockDb.otherTables.push(table);
      return Promise.resolve({ data: null, error: { message: `unexpected table ${table}` } });
    };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte']) b[m] = () => b;
    b.maybeSingle = () => run();
    b.single = () => run();
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
    return b;
  };
  return {
    supabase: {
      from: (table: string) => builder(table),
      rpc: jest.fn(() => {
        throw new Error('no rpc');
      }),
      functions: { invoke: jest.fn(async () => ({ data: null, error: new Error('no invoke expected') })) },
      auth: { signOut: jest.fn(async () => ({ error: null })) },
    },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
  };
});
jest.mock('../../lib/wallet', () => ({ loadHistory: jest.fn(async () => []), loadMemberships: jest.fn(async () => []) }));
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
jest.mock('@react-native-community/netinfo', () => {
  const state = { isConnected: true, isInternetReachable: true };
  const api = {
    addEventListener: jest.fn((l: (s: typeof state) => void) => {
      l(state);
      return () => undefined;
    }),
    fetch: jest.fn(async () => state),
    useNetInfo: jest.fn(() => state),
  };
  return { __esModule: true, default: api, ...api };
});

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, StyleSheet } from 'react-native';
import type { MyMembership } from '../../lib/supabase';
import { secureStorage } from '../../lib/secureStorage';
import { HomeScreen } from '../HomeScreen';
import { QueueMoreSheet } from './QueueMoreSheet';
import * as ExpoRouterB7 from 'expo-router'; // B7 append: the More sheet pushes `/queue/not-served`

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const HINT = 'Manage staff and members on the web console.';
const OLD_HINT = 'Manage staff on the web console.';
const USER = '00000000-0000-4000-8000-000000000002';
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const STAFF_AT_A = { id: CENTER_A, name: 'E2E Center', location: null, role: 'staff' as const };
const MEMBERSHIP_A: MyMembership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 3,
};

const minHeight = (el: unknown) => Number((StyleSheet.flatten((el as HostNode).props.style as never) ?? {}).minHeight ?? 0);
const modalOf = (el: unknown): HostNode | null => {
  let n = (el as HostNode).parent;
  while (n && n.type !== 'Modal') n = n.parent;
  return n;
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
const orderIn = (root: HostNode) => {
  const order = new Map<HostNode, number>();
  let i = 0;
  const walk = (n: HostNode | string) => {
    if (typeof n === 'string') return;
    order.set(n, i++);
    n.children.forEach(walk);
  };
  walk(root);
  return (el: unknown) => order.get(el as HostNode) ?? -1;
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
  return out.join(' ').replace(/\s+/g, ' ').trim();
};
const nodeLabel = (t: unknown): string => {
  const n = t as { props?: Record<string, unknown> } | null;
  return n?.props && typeof n.props.accessibilityLabel === 'string' ? n.props.accessibilityLabel : '';
};

let sendEvent: jest.SpyInstance;
let setFocus: jest.SpyInstance;
const focusNodes = (): unknown[] => [
  ...sendEvent.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => n),
  ...setFocus.mock.calls.map(([n]) => n),
];
const lastFocus = () => {
  const n = focusNodes().at(-1);
  return { text: nodeText(n), label: nodeLabel(n) };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockDb.queueReads = 0;
  mockDb.otherTables = [];
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  setFocus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
  jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('QueueMoreSheet — content (UX §2h)', () => {
  it('title "More", "Close"; rows "Member view", "Sign out" in order, one element each, ≥ 56 dp; handlers once; Close and hardware back close', async () => {
    const onClose = jest.fn();
    const onSignOut = jest.fn();
    const onMemberView = jest.fn();
    await render(<QueueMoreSheet visible onClose={onClose} onSignOut={onSignOut} onMemberView={onMemberView} isCenterAdmin={false} />);
    const title = screen.getByRole('header', { name: 'More' });
    const close = screen.getByRole('button', { name: 'Close' });
    const memberView = screen.getByRole('button', { name: 'Member view' });
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    expect(minHeight(memberView)).toBeGreaterThanOrEqual(56);
    expect(minHeight(signOut)).toBeGreaterThanOrEqual(56);
    // One element per row: the visible text sits inside the button.
    expect(within(memberView).getByText('Member view')).toBeOnTheScreen();
    expect(within(signOut).getByText('Sign out')).toBeOnTheScreen();
    // Order (TalkBack = tree order): title → Close → Member view → Sign out; all inside the sheet's Modal.
    const modal = modalOf(title);
    expect(modal).not.toBeNull();
    for (const el of [close, memberView, signOut]) expect(ancestors(el)).toContain(modal);
    const ord = orderIn(modal!);
    expect(ord(title)).toBeLessThan(ord(close));
    expect(ord(close)).toBeLessThan(ord(memberView));
    expect(ord(memberView)).toBeLessThan(ord(signOut));

    await fireEvent.press(memberView);
    expect(onMemberView).toHaveBeenCalledTimes(1);
    await fireEvent.press(signOut);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    // Hardware back = the Modal's onRequestClose = Close.
    (modal!.props.onRequestClose as () => void)();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByText(OLD_HINT)).toBeNull();
  });

  it('not visible → nothing rendered', async () => {
    await render(<QueueMoreSheet visible={false} onClose={jest.fn()} onSignOut={jest.fn()} onMemberView={jest.fn()} isCenterAdmin />);
    expect(screen.queryByText('More')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Member view' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('Member view hidden with 0 memberships (no onMemberView); Sign out still there', async () => {
    await render(<QueueMoreSheet visible onClose={jest.fn()} onSignOut={jest.fn()} isCenterAdmin={false} />);
    expect(screen.getByRole('header', { name: 'More' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Member view/ })).toBeNull();
    expect(screen.queryByText(/Member view/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });

  it('hint only for center admins, copy exact, below the rows; never the 02 copy', async () => {
    const view = await render(
      <QueueMoreSheet visible onClose={jest.fn()} onSignOut={jest.fn()} onMemberView={jest.fn()} isCenterAdmin />,
    );
    const hint = screen.getByText(HINT);
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    const ord = orderIn(modalOf(hint)!);
    expect(ord(hint)).toBeGreaterThan(ord(signOut));
    // A muted line, not a button.
    expect(screen.queryByRole('button', { name: HINT })).toBeNull();
    expect(screen.queryByText(OLD_HINT)).toBeNull();
    await view.unmount();

    await render(<QueueMoreSheet visible onClose={jest.fn()} onSignOut={jest.fn()} onMemberView={jest.fn()} isCenterAdmin={false} />);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByText(OLD_HINT)).toBeNull();
  });
});

describe('QueueMoreSheet — in place on the staff home (HomeScreen; UX-AC-1, UX-AC-22)', () => {
  const home = (over: Partial<Parameters<typeof HomeScreen>[0]> = {}) => (
    <HomeScreen
      displayName="E2E Staff"
      mode="staff"
      centers={[STAFF_AT_A]}
      userId={USER}
      memberships={[MEMBERSHIP_A]}
      onRefresh={jest.fn()}
      onSignOut={jest.fn()}
      {...over}
    />
  );

  it('"More options" opens the sheet: focus on the title "More"; Close → focus back to "More"', async () => {
    await render(home());
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByText('More')).toBeOnTheScreen(); // header button text
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    const title = await screen.findByRole('header', { name: 'More' });
    expect(title).toBeOnTheScreen();
    await waitFor(() => expect(lastFocus().text).toBe('More'));
    expect(lastFocus().label).not.toBe('More options'); // the sheet title, not the header button
    const titleNode = focusNodes().at(-1);
    const before = focusNodes().length;

    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('header', { name: 'More' })).toBeNull());
    await waitFor(() => expect(focusNodes().length).toBeGreaterThan(before));
    const back = lastFocus();
    expect(focusNodes().at(-1)).not.toBe(titleNode);
    expect(back.label === 'More options' || back.text === 'More').toBe(true);
    expect(mockDb.otherTables).toEqual([]);
  });

  it('More → Member view → wallet with pill + "Staff view"; "Staff view" → Queue in place; More offers Member view again', async () => {
    await render(home());
    await screen.findByTestId('queue-tab-tea');
    // The Member view entry is not on the Queue itself any more (#9).
    expect(screen.queryByRole('button', { name: 'Member view, see your credits as a member' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Member view' }));
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Member view')).toBeOnTheScreen(); // wallet header pill
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Staff view' }));
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByRole('button', { name: 'Member view' })).toBeOnTheScreen();
    // Member view is in memory only: no device write about it.
    expect(jest.mocked(secureStorage.setItem).mock.calls.filter(([k]) => !String(k).startsWith('wp_member_center:'))).toEqual([]);
  });

  it('0 memberships → More has no Member view; Sign out in More calls onSignOut once', async () => {
    const onSignOut = jest.fn();
    await render(home({ memberships: [], onSignOut }));
    await screen.findByTestId('queue-tab-tea');
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await screen.findByRole('header', { name: 'More' });
    expect(screen.queryByRole('button', { name: /Member view/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('center admin → hint in More; staff → none; the 02 copy nowhere', async () => {
    const view = await render(home({ centers: [{ ...STAFF_AT_A, role: 'center_admin' as const }], displayName: 'E2E Admin' }));
    await screen.findByTestId('queue-tab-tea');
    expect(screen.queryByText(HINT)).toBeNull(); // not on the Queue itself
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByText(HINT)).toBeOnTheScreen();
    expect(screen.queryByText(OLD_HINT)).toBeNull();
    await view.unmount();

    await render(home());
    await screen.findByTestId('queue-tab-tea');
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await screen.findByRole('header', { name: 'More' });
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByText(OLD_HINT)).toBeNull();
  });
});

// 05 B7 append (plan B7; UX §2h, §5 Entry; D-51). Contract pinned here: the first row "Not served (refunds)" (one
// button element, ≥ 56 dp) closes the sheet (`onClose` once) and pushes the no-params route itself:
// `router.push('/queue/not-served')` (a string, or `{ pathname: '/queue/not-served' }` with no `params`), once. The
// row is always present (staff and center admins); it needs no new prop.
describe('QueueMoreSheet — B7 "Not served (refunds)"', () => {
  const pushedNotServed = () => {
    const calls = jest.mocked(ExpoRouterB7.router.push).mock.calls;
    return calls.filter(([href]) => {
      if (href === '/queue/not-served') return true;
      if (href && typeof href === 'object') {
        const h = href as { pathname?: unknown; params?: unknown };
        return h.pathname === '/queue/not-served' && (h.params === undefined || Object.keys(h.params as object).length === 0);
      }
      return false;
    }).length;
  };

  it('"Not served (refunds)" first, then "Member view", "Sign out"', async () => {
    const onClose = jest.fn();
    const view = await render(
      <QueueMoreSheet visible onClose={onClose} onSignOut={jest.fn()} onMemberView={jest.fn()} isCenterAdmin={false} />,
    );
    const title = screen.getByRole('header', { name: 'More' });
    const notServed = screen.getByRole('button', { name: 'Not served (refunds)' });
    const memberView = screen.getByRole('button', { name: 'Member view' });
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    expect(within(notServed).getByText('Not served (refunds)')).toBeOnTheScreen();
    expect(minHeight(notServed)).toBeGreaterThanOrEqual(56);
    const modal = modalOf(title);
    expect(ancestors(notServed)).toContain(modal);
    const ord = orderIn(modal!);
    expect(ord(notServed)).toBeLessThan(ord(memberView));
    expect(ord(memberView)).toBeLessThan(ord(signOut));

    await fireEvent.press(notServed);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(pushedNotServed()).toBe(1);
    expect(ExpoRouterB7.router.push).toHaveBeenCalledTimes(1);
    await view.unmount();

    // Without memberships (no Member view) and for center admins the row is still first.
    await render(<QueueMoreSheet visible onClose={jest.fn()} onSignOut={jest.fn()} isCenterAdmin />);
    const ns = screen.getByRole('button', { name: 'Not served (refunds)' });
    const so = screen.getByRole('button', { name: 'Sign out' });
    const ord2 = orderIn(modalOf(ns)!);
    expect(ord2(ns)).toBeLessThan(ord2(so));
  });

  it('in place: Queue → More → "Not served (refunds)" pushes `/queue/not-served` with no params; the sheet closes', async () => {
    await render(
      <HomeScreen
        displayName="E2E Staff"
        mode="staff"
        centers={[STAFF_AT_A]}
        userId={USER}
        memberships={[MEMBERSHIP_A]}
        onRefresh={jest.fn()}
        onSignOut={jest.fn()}
      />,
    );
    await screen.findByTestId('queue-tab-tea');
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Not served (refunds)' }));
    await waitFor(() => expect(screen.queryByRole('header', { name: 'More' })).toBeNull());
    expect(pushedNotServed()).toBe(1);
    expect(ExpoRouterB7.router.push).toHaveBeenCalledTimes(1);
    expect(mockDb.otherTables).toEqual([]);
  });
});

// fix/05-bottom-inset (owner B9(g), Android 3-button navigation; #68 class): "Sign out" is the More sheet's last row
// for staff and sat under the system navigation bar. Contract (test-utils/bottomInset `bottomClearance`, dynamic
// `useSafeAreaInsets().bottom`): insets.bottom = 48 → "Sign out" ≥ SIGN_OUT_BASE + 48 above the bottom edge;
// insets.bottom = 0 → ≤ SIGN_OUT_BASE (the clearance measured before the fix: the sheet content's paddingBottom 32).
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../../test-utils/bottomInset';
describe('QueueMoreSheet — "Sign out" above the Android navigation bar (owner B9(g), #68)', () => {
  const SIGN_OUT_BASE = 32;
  const more = (bottom: number) =>
    b9gWithInsets(<QueueMoreSheet visible onClose={jest.fn()} onSignOut={jest.fn()} onMemberView={jest.fn()} isCenterAdmin={false} />, bottom);

  it('3-button navigation (insets.bottom = 48): "Sign out" sits ≥ base + 48 above the bottom edge', async () => {
    await render(more(B9G_NAV));
    expect(b9gClearance(screen.getByRole('button', { name: 'Sign out' }), B9G_NAV)).toBeGreaterThanOrEqual(SIGN_OUT_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design (≤ base)', async () => {
    await render(more(0));
    expect(b9gClearance(screen.getByRole('button', { name: 'Sign out' }), 0)).toBeLessThanOrEqual(SIGN_OUT_BASE);
  });
});

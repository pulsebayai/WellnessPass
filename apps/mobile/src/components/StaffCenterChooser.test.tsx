// 05 B5 — "Choose your center" (spec UX §1; D-29 as updated 9 Dec; AC-27; UX-AC-1; plan B5, architect ruling F2 (a):
// the chooser and the Queue render IN PLACE in the staff branch of the home route, no navigation).
// Contract (tester, B5; the plan names the content, these details are pinned here):
//   - `StaffCenterChooser({ centers, displayName, selectedId, lostCenterName?, offline?, onChoose, onSignOut,
//     onMemberView?, onClose? })`, named export of components/StaffCenterChooser.tsx; `centers` are the staff home's
//     `HomeCenter`s.
//       · h1 "Choose your center" (role header) · intro "Pick the center where you're working now. You can change it at
//         any time." · header with the greeting "Hello, {displayName}" and "Sign out" (button, → onSignOut);
//       · one row per center, sorted by name, inside a `radiogroup`: `accessibilityRole="radio"`, label
//         `'{name}, {location}, {role}'` (location left out when null; role "Staff" / "Center admin"; no "Active"),
//         `accessibilityState.checked` true only for `selectedId` (null on a first choice → none checked),
//         `minHeight` ≥ 56; one tap → `onChoose(id)` once;
//       · "Member view" row under the list only when `onMemberView` is given (button, label "Member view, see your
//         credits as a member", ≥ 48 dp) → onMemberView;
//       · `lostCenterName` → info line "You no longer have access to {name}. Choose a center." (not announced, not a
//         live region); none without it;
//       · `offline` → "Offline: showing last known centers" (02 rule);
//       · focus on the h1 on open (`sendAccessibilityEvent(node,'focus')` or `setAccessibilityFocus`);
//       · `onClose` given = the "Change" variant: an RN `Modal` (full screen) with a "Close" button (→ onClose); the
//         hardware back is the Modal's `onRequestClose` (→ onClose). No "Close" in the first-choice variant.
//   - In place (HomeScreen staff branch, `useStaffCenter(userId, centers)`): two centers and nothing stored → the
//     chooser; a row tap stores `wp_staff_center:<userId>` = id (SecureStore) and the Queue for that center shows in
//     place (`queue-tab-tea`, header center name); "Change" (label "Change center") on the Queue opens the chooser
//     as the Change modal with the current center checked; choosing another stores it, closes, announces
//     "Showing {center} queue." once and moves focus to the Queue header center name; no router call at all.
// Doubles: `lib/supabase` answers `staff_queue` ([]) and `platform_settings` only (any other table is an error);
// `lib/wallet` mocked; expo-router (`useIsFocused` true) and NetInfo (online) doubles; SecureStore via `secureStorage`.
const mockDb = { queueReads: 0, otherTables: [] as string[] };
jest.mock('../lib/supabase', () => {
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
jest.mock('../lib/wallet', () => ({ loadHistory: jest.fn(async () => []), loadMemberships: jest.fn(async () => []) }));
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

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AccessibilityInfo, AppState, StyleSheet } from 'react-native';
import { secureStorage } from '../lib/secureStorage';
import type { MyMembership } from '../lib/supabase';
import type { HomeCenter } from './HomeScreen';
import { HomeScreen } from './HomeScreen';
import { StaffCenterChooser } from './StaffCenterChooser';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const H1 = 'Choose your center';
const INTRO = "Pick the center where you're working now. You can change it at any time.";
const MEMBER_VIEW_CARD = 'Member view, see your credits as a member';
const OFFLINE_LINE = 'Offline: showing last known centers';
const USER = '00000000-0000-4000-8000-000000000002';
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const A: HomeCenter = { id: CENTER_A, name: 'E2E Center', location: null, role: 'staff' };
const B: HomeCenter = { id: CENTER_B, name: 'E2E Center B', location: 'Puducherry', role: 'center_admin' };
const B_STAFF: HomeCenter = { id: CENTER_B, name: 'E2E Center B', location: null, role: 'staff' };
const MEMBERSHIP_A: MyMembership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 3,
};

const minHeight = (el: unknown) => Number((StyleSheet.flatten((el as HostNode).props.style as never) ?? {}).minHeight ?? 0);
const checked = (el: unknown) => Boolean(((el as HostNode).props.accessibilityState as { checked?: boolean } | undefined)?.checked);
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
const modalOf = (el: unknown): HostNode | null => ancestors(el).find((n) => n.type === 'Modal') ?? null;
const inLiveRegion = (el: unknown) =>
  [el as HostNode, ...ancestors(el)].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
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

let sendEvent: jest.SpyInstance;
let setFocus: jest.SpyInstance;
let say: jest.SpyInstance;
let sayOpts: jest.SpyInstance;
const focusedTexts = (): string[] => [
  ...sendEvent.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => nodeText(n)),
  ...setFocus.mock.calls.map(([n]) => nodeText(n)),
];
const announced = (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m));
const routerCalls = () => {
  const nav = router as unknown as Record<'push' | 'replace' | 'navigate' | 'back', jest.Mock>;
  return [...nav.push.mock.calls, ...nav.replace.mock.calls, ...nav.navigate.mock.calls, ...nav.back.mock.calls];
};

beforeEach(() => {
  jest.clearAllMocks();
  mockDb.queueReads = 0;
  mockDb.otherTables = [];
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  setFocus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  sayOpts = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
  jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
  jest.spyOn(secureStorage, 'setItem').mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('StaffCenterChooser — screen (UX §1)', () => {
  it('rows sorted, label `{name}, {location}, {role}`, radio + checked, ≥ 56 dp; h1, intro, greeting, Sign out; focus on h1; one tap → onChoose(id) once', async () => {
    const onChoose = jest.fn();
    const onSignOut = jest.fn();
    await render(
      <StaffCenterChooser centers={[B, A]} displayName="E2E Staff" selectedId={null} onChoose={onChoose} onSignOut={onSignOut} />,
    );
    const h1 = screen.getByRole('header', { name: H1 });
    expect(screen.getByText(INTRO)).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Staff')).toBeOnTheScreen();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => (r as unknown as HostNode).props.accessibilityLabel)).toEqual([
      'E2E Center, Staff',
      'E2E Center B, Puducherry, Center admin',
    ]);
    // First choice: none checked; each row ≥ 56 dp, inside one radiogroup.
    expect(radios.map(checked)).toEqual([false, false]);
    for (const r of radios) expect(minHeight(r)).toBeGreaterThanOrEqual(56);
    // One radiogroup container around all rows (the container itself need not be an accessibility element).
    const groupOf = (r: unknown) => ancestors(r).find((n) => n.props.accessibilityRole === 'radiogroup');
    expect(groupOf(radios[0])).toBeDefined();
    for (const r of radios) expect(groupOf(r)).toBe(groupOf(radios[0]));
    // No 02 card copy.
    expect(screen.queryByText('Your centers')).toBeNull();
    expect(screen.queryByText(/Queues arrive soon/)).toBeNull();
    expect(screen.queryByLabelText(/, Active$/)).toBeNull();
    // First-choice variant: no Close.
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    // Order: h1 before the rows.
    const ord = orderIn(rootOf(h1));
    expect(ord(h1)).toBeLessThan(ord(radios[0]));
    await waitFor(() => expect(focusedTexts()).toContain(H1));

    await fireEvent.press(radios[1]!);
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose).toHaveBeenCalledWith(CENTER_B);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('lost-center info line', async () => {
    const view = await render(
      <StaffCenterChooser centers={[A, B_STAFF]} displayName="E2E Staff" selectedId={null} lostCenterName="E2E Center C" onChoose={jest.fn()} onSignOut={jest.fn()} />,
    );
    const line = screen.getByText('You no longer have access to E2E Center C. Choose a center.');
    expect(inLiveRegion(line)).toBe(false);
    expect(announced()).toEqual([]);
    await waitFor(() => expect(focusedTexts()).toContain(H1));
    expect(focusedTexts()).not.toContain('You no longer have access to E2E Center C. Choose a center.');
    await view.unmount();

    await render(<StaffCenterChooser centers={[A, B_STAFF]} displayName="E2E Staff" selectedId={null} onChoose={jest.fn()} onSignOut={jest.fn()} />);
    expect(screen.queryByText(/You no longer have access to/)).toBeNull();
  });

  it('Member view row under the list only with onMemberView; offline line', async () => {
    const onMemberView = jest.fn();
    const view = await render(
      <StaffCenterChooser centers={[A, B_STAFF]} displayName="E2E Staff" selectedId={null} onChoose={jest.fn()} onSignOut={jest.fn()} onMemberView={onMemberView} offline />,
    );
    const row = screen.getByRole('button', { name: MEMBER_VIEW_CARD });
    expect(minHeight(row)).toBeGreaterThanOrEqual(48);
    const radios = screen.getAllByRole('radio');
    const ord = orderIn(rootOf(row));
    expect(ord(row)).toBeGreaterThan(ord(radios.at(-1)));
    expect(screen.getByText(OFFLINE_LINE)).toBeOnTheScreen();
    await fireEvent.press(row);
    expect(onMemberView).toHaveBeenCalledTimes(1);
    await view.unmount();

    await render(<StaffCenterChooser centers={[A, B_STAFF]} displayName="E2E Staff" selectedId={null} onChoose={jest.fn()} onSignOut={jest.fn()} />);
    expect(screen.queryByRole('button', { name: MEMBER_VIEW_CARD })).toBeNull();
    expect(screen.queryByText(/Member view/)).toBeNull();
    expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
  });

  it('Change variant: a Modal, current checked, "Close", hardware back closes', async () => {
    const onClose = jest.fn();
    const onChoose = jest.fn();
    await render(
      <StaffCenterChooser centers={[A, B_STAFF]} displayName="E2E Staff" selectedId={CENTER_A} onChoose={onChoose} onSignOut={jest.fn()} onClose={onClose} />,
    );
    const h1 = screen.getByRole('header', { name: H1 });
    const modal = modalOf(h1);
    expect(modal).not.toBeNull();
    const radios = screen.getAllByRole('radio');
    expect(radios.map(checked)).toEqual([true, false]);
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    (modal!.props.onRequestClose as () => void)();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onChoose).not.toHaveBeenCalled();
  });
});

describe('StaffCenterChooser — in place on the staff home (HomeScreen; AC-27, UX-AC-1)', () => {
  const home = (over: Partial<Parameters<typeof HomeScreen>[0]> = {}) => (
    <HomeScreen
      displayName="E2E Staff"
      mode="staff"
      centers={[A, B_STAFF]}
      userId={USER}
      memberships={[MEMBERSHIP_A]}
      onRefresh={jest.fn()}
      onSignOut={jest.fn()}
      {...over}
    />
  );

  it('two centers, nothing stored → chooser; one tap stores `wp_staff_center:<userId>` and shows the Queue for that center in place', async () => {
    await render(home());
    expect(await screen.findByRole('header', { name: H1 })).toBeOnTheScreen();
    expect(secureStorage.getItem).toHaveBeenCalledWith(`wp_staff_center:${USER}`);
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    expect(screen.getByRole('button', { name: MEMBER_VIEW_CARD })).toBeOnTheScreen();
    expect(mockDb.queueReads).toBe(0);

    await fireEvent.press(screen.getByRole('radio', { name: 'E2E Center B, Staff' }));
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: H1 })).toBeNull();
    expect(secureStorage.setItem).toHaveBeenCalledWith(`wp_staff_center:${USER}`, CENTER_B);
    expect(jest.mocked(secureStorage.setItem).mock.calls.filter(([k]) => String(k).startsWith('wp_staff_center:'))).toHaveLength(1);
    await waitFor(() => expect(mockDb.queueReads).toBeGreaterThan(0));
    expect(mockDb.otherTables).toEqual([]);
    expect(routerCalls()).toEqual([]);
  });

  it('Change modal: current checked, "Close", hardware back closes; choose → announcement "Showing … queue.", focus to the Queue header center name', async () => {
    jest.mocked(secureStorage.getItem).mockResolvedValue(CENTER_A);
    await render(home());
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();

    // Open and close with Close, then with the hardware back: the Queue for E2E Center stays.
    await fireEvent.press(screen.getByRole('button', { name: 'Change center' }));
    const h1 = await screen.findByRole('header', { name: H1 });
    expect(screen.getByRole('radio', { name: 'E2E Center, Staff' }).props.accessibilityState).toEqual(expect.objectContaining({ checked: true }));
    expect(checked(screen.getByRole('radio', { name: 'E2E Center B, Staff' }))).toBe(false);
    expect(modalOf(h1)).not.toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('header', { name: H1 })).toBeNull());
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Change center' }));
    const h1Again = await screen.findByRole('header', { name: H1 });
    (modalOf(h1Again)!.props.onRequestClose as () => void)();
    await waitFor(() => expect(screen.queryByRole('header', { name: H1 })).toBeNull());
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(announced()).toEqual([]);
    expect(secureStorage.setItem).not.toHaveBeenCalled();

    // Choose E2E Center B.
    await fireEvent.press(screen.getByRole('button', { name: 'Change center' }));
    await screen.findByRole('header', { name: H1 });
    await fireEvent.press(screen.getByRole('radio', { name: 'E2E Center B, Staff' }));
    await waitFor(() => expect(screen.queryByRole('header', { name: H1 })).toBeNull());
    expect(await screen.findByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(screen.getByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(secureStorage.setItem).toHaveBeenCalledWith(`wp_staff_center:${USER}`, CENTER_B);
    await waitFor(() => expect(announced()).toEqual(['Showing E2E Center B queue.']));
    await waitFor(() => expect(focusedTexts().at(-1)).toBe('E2E Center B'));
    expect(routerCalls()).toEqual([]);
  });

  it('one center → Queue in place, no chooser, nothing read or stored', async () => {
    await render(home({ centers: [A] }));
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: H1 })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change center' })).toBeNull();
    expect(screen.queryByText(/Queues arrive soon/)).toBeNull();
    expect(jest.mocked(secureStorage.setItem).mock.calls.filter(([k]) => String(k).startsWith('wp_staff_center:'))).toEqual([]);
    expect(jest.mocked(secureStorage.getItem).mock.calls.filter(([k]) => String(k).startsWith('wp_staff_center:'))).toEqual([]);
    expect(routerCalls()).toEqual([]);
    // 11 B2 (L-1 miss, owner default 23 Dec): the Queue now shows the ux §2a filter radios; no chooser radio may show,
    // and the only radios on screen are the Queue's two filter segments (proves the Queue opened, not the chooser).
    expect(screen.queryAllByRole('radio', { name: /, (Staff|Center admin)$/ })).toHaveLength(0);
    expect(screen.queryAllByRole('radio').map((r) => r.props.testID)).toEqual(['queue-filter-mine', 'queue-filter-all']);
    expect(screen.getByTestId('queue-filter-mine').props.accessibilityState).toEqual(expect.objectContaining({ checked: true }));
  });
});

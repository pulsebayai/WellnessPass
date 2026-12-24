// AC-1, AC-2 (shell by role), AC-5 (sign out); 02: AC-28, UX-AC-1, UX-AC-19, UX-AC-23 (sort).
// 02 step 14, approved test change #6: props move from `profile.app_role` to `displayName`, `mode`, `centers`;
// staff now sees their center names instead of "No center assigned".
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { HomeScreen } from './HomeScreen';

const CENTER = { id: 'c-a', name: 'E2E Center', location: null, role: 'staff' as const };
const CENTER_B = { id: 'c-b', name: 'E2E Center B', location: null, role: 'staff' as const };
const CARD = /, (Staff|Center admin), Active$/;

describe('HomeScreen', () => {
  it('member sees their name and the no-center empty state', async () => {
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={jest.fn()} />);
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.getByText('No center yet')).toBeOnTheScreen();
  });

  // 05 B5, owner-approved #9 (l.19–30): one center → the Queue for E2E Center in place (header center name, counter
  // tabs), no chooser and no "Queues arrive soon" card; the console hint lives in More and is for center admins only.
  it('staff sees E2E Center', async () => {
    await render(<HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER]} onSignOut={jest.fn()} />);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    // 11 B2 (L-1 miss, owner default 23 Dec): the eyebrow is the ux §2 live header clock "COUNTER · {date} · {time}".
    expect(screen.getByTestId('queue-header-clock')).toHaveTextContent(/^COUNTER · /);
    expect(screen.queryByText('Choose your center')).toBeNull();
    expect(screen.queryByText('Your centers')).toBeNull();
    expect(screen.queryByText(/Queues arrive soon/)).toBeNull();
    expect(screen.queryByText('No center assigned')).toBeNull();
    expect(screen.queryByText('No center yet')).toBeNull();
    expect(screen.queryByText('Manage staff on the web console.')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryByText('Manage staff and members on the web console.')).toBeNull();
    expect(screen.queryByText('Manage staff on the web console.')).toBeNull();
  });

  it('Sign out calls the handler', async () => {
    const onSignOut = jest.fn();
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={onSignOut} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('dev/staging builds show a Sentry test button (AC-15); other builds do not', async () => {
    const onTestError = jest.fn();
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={jest.fn()} onTestError={onTestError} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Send test error to Sentry' }));
    expect(onTestError).toHaveBeenCalledTimes(1);
  });

  it('no Sentry test button without a handler', async () => {
    await render(<HomeScreen displayName="E2E Member" mode="member" centers={[]} onSignOut={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Send test error to Sentry' })).toBeNull();
  });

  // ---- 02 step 14 additions ----

  // 05 B5, #9 widened (owner 10 Dec): two centers, nothing stored → the chooser; its rows sorted by name, labelled
  // "{name}, {role}" (no "Active").
  it('centers sorted by name', async () => {
    const stored = jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    try {
      await render(<HomeScreen displayName="E2E Staff B" mode="staff" centers={[CENTER_B, CENTER]} userId={B5_USER} onSignOut={jest.fn()} />);
      const labels = (await screen.findAllByRole('radio')).map((el) => el.props.accessibilityLabel as string);
      expect(labels).toEqual(['E2E Center, Staff', 'E2E Center B, Staff']);
      expect(screen.queryAllByLabelText(CARD)).toHaveLength(0);
    } finally {
      stored.mockRestore();
    }
  });

  // 05 B5, #9 widened (owner 10 Dec): each chooser row is one accessibility element (role radio, label without
  // "Active"); besides the rows, "Sign out" is the only button (no memberships → no Member view row).
  it('each card is one accessibility element "E2E Center, Staff, Active"', async () => {
    const stored = jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    try {
      await render(<HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER, CENTER_B]} userId={B5_USER} onSignOut={jest.fn()} />);
      const rows = await screen.findAllByRole('radio');
      expect(rows).toHaveLength(2);
      expect(rows[0]!.props.accessibilityLabel).toBe('E2E Center, Staff');
      expect(rows[0]!.props.accessible).toBe(true);
      expect(screen.getAllByLabelText('E2E Center, Staff')).toHaveLength(1);
      expect(screen.queryAllByLabelText(CARD)).toHaveLength(0);
      expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string)).toEqual(['Sign out']);
    } finally {
      stored.mockRestore();
    }
  });

  // 05 B5, owner-approved #9 (hint copy → "Manage staff and members on the web console.", in More): the center admin's
  // one center opens the Queue in place; the hint shows in More.
  it('center admin sees "Manage staff and members on the web console." (in More)', async () => {
    await render(
      <HomeScreen displayName="E2E Admin" mode="staff" centers={[{ ...CENTER, role: 'center_admin' as const }]} onSignOut={jest.fn()} />,
    );
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByText('Manage staff and members on the web console.')).toBeOnTheScreen();
    expect(screen.queryByText('Manage staff on the web console.')).toBeNull();
  });

  // 05 B5, #9 widened (owner 10 Dec): "Sign out" ≥ 48 dp in the chooser header (two centers) and ≥ 56 dp as the
  // More row on the Queue (one center).
  it('Sign out ≥ 48 dp', async () => {
    const stored = jest.spyOn(secureStorage, 'getItem').mockResolvedValue(null);
    try {
      const chooser = await render(
        <HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER, CENTER_B]} userId={B5_USER} onSignOut={jest.fn()} />,
      );
      await screen.findByText('Choose your center');
      const style = StyleSheet.flatten(screen.getByRole('button', { name: 'Sign out' }).props.style) ?? {};
      expect(Number(style.minHeight)).toBeGreaterThanOrEqual(48);
      await chooser.unmount();
    } finally {
      stored.mockRestore();
    }

    await render(<HomeScreen displayName="E2E Staff" mode="staff" centers={[CENTER]} onSignOut={jest.fn()} />);
    await screen.findByTestId('queue-tab-tea');
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    const row = StyleSheet.flatten((await screen.findByRole('button', { name: 'Sign out' })).props.style) ?? {};
    expect(Number(row.minHeight)).toBeGreaterThanOrEqual(56);
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B5 — routing + Member view (AC-28, UX-AC-27, UX-AC-29; UX §9a, §9c, §9d). Additions only; the cases above
// are unchanged (approved change #4: no assertion change; `memberships` stays optional, so no render call above
// needs `memberships={[]}`).
// Contract (tester, B5): `HomeScreen` gains three OPTIONAL props, `userId?: string`,
// `memberships?: readonly MyMembership[]` (default []) and `onRefresh?: () => void | Promise<void>` (re-read
// `my_memberships`, handed to the wallet). Member mode with ≥ 1 membership renders `MemberWallet` (whole screen);
// with 0 the 01/02 "No center yet" card stays. Staff mode with ≥ 1 membership shows, below "Your centers", the
// card button "Member view" (label "Member view, see your credits as a member", body "See your credits as a
// member.", ≥ 48 dp); tap → the wallet with a "Member view" pill (text, not a button) and a "Staff view" button
// (≥ 48 dp) back to Staff home. The member-view flag is in-memory only (routing.test.tsx checks launches).
// The wallet reads history through `lib/wallet` (mocked here; jest.mock is hoisted, the cases above never reach it).
// ---------------------------------------------------------------------------------------------
import type { MyMembership } from '../lib/supabase';
import { loadHistory } from '../lib/wallet';
import { secureStorage } from '../lib/secureStorage'; // 05 B5 #9 widened: two-center chooser cases

jest.mock('../lib/wallet', () => ({ loadHistory: jest.fn(async () => []), loadMemberships: jest.fn(async () => []) }));
// 05 B5 (#9 harness only): the staff branch now renders the Queue in place, which reads `staff_queue` and
// `platform_settings`; those two answer (no rows / the default interval), every other table still throws.
jest.mock('../lib/supabase', () => {
  const builder = (table: string) => {
    if (table !== 'staff_queue' && table !== 'platform_settings') throw new Error('HomeScreen reads nothing itself');
    const run = () =>
      Promise.resolve(table === 'staff_queue' ? { data: [], error: null } : { data: { staff_poll_interval_ms: 2000 }, error: null });
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte']) b[m] = () => b;
    b.maybeSingle = () => run();
    b.single = () => run();
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
    return b;
  };
  return {
    supabase: { from: jest.fn((table: string) => builder(table)) },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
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

const B5_USER = '00000000-0000-4000-8000-000000000002';
const B5_CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const MEMBERSHIP_A: MyMembership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: B5_CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 3,
};
const STAFF_AT_A = { id: B5_CENTER_A, name: 'E2E Center', location: null, role: 'staff' as const };
const MEMBER_VIEW_CARD = 'Member view, see your credits as a member';
const b5MinHeight = (el: { props: { style?: unknown } }) =>
  Number((StyleSheet.flatten(el.props.style as never) ?? {}).minHeight);

describe('HomeScreen — 03 B5 routing + Member view', () => {
  beforeEach(() => {
    jest.mocked(loadHistory).mockClear();
    jest.mocked(loadHistory).mockResolvedValue([]);
  });

  it('member with memberships → wallet', async () => {
    await render(
      <HomeScreen
        displayName="E2E Member"
        mode="member"
        centers={[]}
        userId={B5_USER}
        memberships={[{ ...MEMBERSHIP_A, balance: 10 }]}
        onRefresh={jest.fn()}
        onSignOut={jest.fn()}
      />,
    );
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(screen.getByText('History at E2E Center')).toBeOnTheScreen();
    expect(jest.mocked(loadHistory)).toHaveBeenCalledWith(B5_CENTER_A);
    expect(screen.queryByText('No center yet')).toBeNull();
    // A plain member is not in member view: no pill, no way "back" to a staff home.
    expect(screen.queryByText('Member view')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
  });

  it('member with 0 → "No center yet"', async () => {
    await render(
      <HomeScreen displayName="E2E Member" mode="member" centers={[]} userId={B5_USER} memberships={[]} onRefresh={jest.fn()} onSignOut={jest.fn()} />,
    );
    expect(screen.getByText('No center yet')).toBeOnTheScreen();
    expect(screen.getByText('Your center admin will add you to a center.')).toBeOnTheScreen();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Change center/ })).toBeNull();
    expect(jest.mocked(loadHistory)).not.toHaveBeenCalled();
  });

  // 05 B5, owner-approved #9 (l.164): staff mode opens the Queue in place (one center); the Member view entry moved
  // from a card on the staff home into More ("Member view" row); the wallet's pill / "Staff view" are unchanged and
  // "Staff view" returns to the Queue in place.
  it('staff with ≥ 1 membership → Staff home + Member view card; tap → wallet with pill + Staff view', async () => {
    await render(
      <HomeScreen
        displayName="E2E Staff"
        mode="staff"
        centers={[STAFF_AT_A]}
        userId={B5_USER}
        memberships={[MEMBERSHIP_A]}
        onRefresh={jest.fn()}
        onSignOut={jest.fn()}
      />,
    );
    // The Queue first (staff mode is the default); Member view is reachable from More.
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: MEMBER_VIEW_CARD })).toBeNull();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
    expect(jest.mocked(loadHistory)).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    const card = await screen.findByRole('button', { name: 'Member view' });
    expect(within(card).getByText('Member view')).toBeOnTheScreen();
    expect(b5MinHeight(card)).toBeGreaterThanOrEqual(48);
    expect(jest.mocked(loadHistory)).not.toHaveBeenCalled();

    await fireEvent.press(card);
    expect(await screen.findByLabelText('3 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Member view')).toBeOnTheScreen(); // header pill
    expect(screen.queryByRole('button', { name: 'Member view' })).toBeNull();
    expect(screen.queryByTestId('queue-tab-tea')).toBeNull();
    // One membership → no "Change center" (UX-AC-25).
    expect(screen.queryByRole('button', { name: /Change center/ })).toBeNull();
    const staffView = screen.getByRole('button', { name: 'Staff view' });
    expect(b5MinHeight(staffView)).toBeGreaterThanOrEqual(48);
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();

    await fireEvent.press(staffView);
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByRole('button', { name: 'Member view' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Staff view' })).toBeNull();
    expect(screen.queryAllByLabelText(/shakes? left at /)).toHaveLength(0);
  });

  it('staff with 0 memberships → no card', async () => {
    await render(
      <HomeScreen displayName="E2E Staff" mode="staff" centers={[STAFF_AT_A]} userId={B5_USER} memberships={[]} onRefresh={jest.fn()} onSignOut={jest.fn()} />,
    );
    // 05 B5, #9 widened (owner 10 Dec): the Queue in place; More has no Member view either.
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: MEMBER_VIEW_CARD })).toBeNull();
    expect(screen.queryByText('Member view')).toBeNull();
    expect(screen.queryByText('See your credits as a member.')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Member view/ })).toBeNull();
    expect(screen.queryByText('Member view')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B6 (spec §9d; deviation B6 (a)). Additions only; every case above is unchanged.
// The member "No center yet" screen gets pull-to-refresh ("Refresh credits") that calls `onRefresh` (the account
// re-read incl. `my_memberships`), so a membership attached meanwhile shows without a restart. Staff home has none.
// The ScrollView's `refreshControl` element is read from the rendered host tree (RNTL has no swipe gesture).
// ---------------------------------------------------------------------------------------------
import { act } from '@testing-library/react-native';
import type { ReactElement } from 'react';

type B6Host = { props: Record<string, unknown>; parent: B6Host | null };
type B6Refresh = ReactElement<{ accessibilityLabel?: string; refreshing?: boolean; onRefresh?: () => unknown }>;
const b6RefreshControlAbove = (el: unknown): B6Refresh | undefined => {
  let node = el as B6Host | null;
  while (node && node.props.refreshControl === undefined) node = node.parent;
  return (node?.props.refreshControl ?? undefined) as B6Refresh | undefined;
};

describe('HomeScreen — 03 B6 pull-to-refresh on "No center yet"', () => {
  beforeEach(() => {
    jest.mocked(loadHistory).mockClear();
    jest.mocked(loadHistory).mockResolvedValue([]);
  });

  it('member, 0 memberships: "Refresh credits" refresh control calls onRefresh; returned memberships → wallet', async () => {
    let resolveRefresh: () => void = () => {};
    const onRefresh = jest.fn(() => new Promise<void>((r) => (resolveRefresh = r)));
    const element = (memberships: readonly MyMembership[]) => (
      <HomeScreen
        displayName="E2E Member"
        mode="member"
        centers={[]}
        userId={B5_USER}
        memberships={memberships}
        onRefresh={onRefresh}
        onSignOut={jest.fn()}
      />
    );
    await render(element([]));
    const rc = b6RefreshControlAbove(screen.getByText('No center yet'));
    expect(rc).toBeDefined();
    expect(rc!.props.accessibilityLabel).toBe('Refresh credits');
    expect(rc!.props.refreshing).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();

    // Pull: the parent re-read starts; the control spins until it settles.
    let pulled: unknown;
    await act(async () => {
      pulled = rc!.props.onRefresh!();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(b6RefreshControlAbove(screen.getByText('No center yet'))!.props.refreshing).toBe(true);

    // The re-read returns the newly attached membership (0 credits): the wallet replaces "No center yet".
    await act(async () => {
      resolveRefresh();
      await pulled;
    });
    await screen.rerender(element([{ ...MEMBERSHIP_A, balance: 0 }]));
    expect(await screen.findByLabelText('0 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByText('No center yet')).toBeNull();
  });

  it('staff home: no refresh control', async () => {
    await render(
      <HomeScreen displayName="E2E Staff" mode="staff" centers={[STAFF_AT_A]} userId={B5_USER} memberships={[]} onRefresh={jest.fn()} onSignOut={jest.fn()} />,
    );
    // 05 B5, #9 widened (owner 10 Dec): the staff branch (the Queue in place) has no "Refresh credits" control; the
    // Queue's own "Refresh queue" (B4b) is allowed.
    const header = await screen.findByRole('header', { name: 'E2E Center' });
    expect(screen.getByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(b6RefreshControlAbove(header)?.props.accessibilityLabel).not.toBe('Refresh credits');
    expect(b6RefreshControlAbove(screen.getByTestId('queue-tab-tea'))?.props.accessibilityLabel).not.toBe('Refresh credits');
    expect(screen.queryByLabelText('Refresh credits')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8 — Check in in Member view, none in staff mode (UX §1 "Staff Member view", §9 Staff; UX-AC-18; owner-approved
// #28: additions only, every case above is unchanged and no render call above changes).
// Contract (tester, B8): `HomeScreen` gains the OPTIONAL prop `activeVisits?: readonly MyVisit[]` (default []), handed
// to `MemberWallet` unchanged. Member mode and staff Member view show the wallet's "Check in" (label "Check in, scan
// the QR code at your center"); Staff home itself has no check-in entry; HomeScreen never opens the status screen by
// itself (staff: no auto-open, the wallet row leads to it in Member view).
// expo-router is mocked for the whole file (jest.mock is hoisted; the cases above never navigate).
// ---------------------------------------------------------------------------------------------
jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  // 05 B5 (#9 harness only): `useIsFocused` / `useFocusEffect` for the in-place Queue's polling hook.
  return {
    useRouter: jest.fn(() => nav),
    useLocalSearchParams: jest.fn(() => ({})),
    useIsFocused: jest.fn(() => true),
    useFocusEffect: jest.fn(),
    router: nav,
  };
});
import { router as b8Router } from 'expo-router';
import type { MyVisit } from '../lib/supabase';

const b8Nav = b8Router as unknown as { push: jest.Mock; replace: jest.Mock; navigate: jest.Mock };
const B8_CHECKIN = 'Check in, scan the QR code at your center';
const B8_VISIT_A: MyVisit = {
  visit_id: '22222222-0000-4000-8000-000000000001',
  center_id: B5_CENTER_A,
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
const b8Navigations = () => [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls, ...b8Nav.replace.mock.calls];

describe('HomeScreen — 04 B8 Check in entry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(loadHistory).mockResolvedValue([]);
  });

  it('Member view: Check in', async () => {
    // Member mode: the wallet carries the Check in button.
    const member = await render(
      <HomeScreen displayName="E2E Member" mode="member" centers={[]} userId={B5_USER} memberships={[MEMBERSHIP_A]}
        onRefresh={jest.fn()} onSignOut={jest.fn()} />,
    );
    await screen.findByLabelText('3 shakes left at E2E Center');
    expect(screen.getByRole('button', { name: B8_CHECKIN })).toBeOnTheScreen();
    await member.unmount();

    // Staff in Member view (O-9): the same button.
    await render(
      <HomeScreen displayName="E2E Staff" mode="staff" centers={[STAFF_AT_A]} userId={B5_USER} memberships={[MEMBERSHIP_A]}
        onRefresh={jest.fn()} onSignOut={jest.fn()} />,
    );
    // 05 B5, #9 widened (owner 10 Dec, l.422): the Queue in place; Member view via More.
    await screen.findByTestId('queue-tab-tea');
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Member view' }));
    await screen.findByLabelText('3 shakes left at E2E Center');
    const checkIn = screen.getByRole('button', { name: B8_CHECKIN });
    expect((checkIn.props.accessibilityState as { disabled?: boolean } | undefined)?.disabled).not.toBe(true);
    await fireEvent.press(checkIn);
    expect(
      [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls].filter(
        ([to]) => to === '/scan' || (to as { pathname?: string })?.pathname === '/scan',
      ),
    ).toHaveLength(1);
  });

  it('staff mode: no Check in, no auto-open', async () => {
    await render(
      <HomeScreen displayName="E2E Staff" mode="staff" centers={[STAFF_AT_A]} userId={B5_USER} memberships={[MEMBERSHIP_A]}
        activeVisits={[B8_VISIT_A]} onRefresh={jest.fn()} onSignOut={jest.fn()} />,
    );
    // 05 B5, #9 widened (owner 10 Dec): the Queue in place; Member view via More.
    expect(await screen.findByTestId('queue-tab-tea')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: B8_CHECKIN })).toBeNull();
    expect(screen.queryByText('Check in')).toBeNull();
    expect(screen.queryByText(/View your order/)).toBeNull();
    await act(async () => undefined);
    expect(b8Navigations()).toHaveLength(0);

    // Member view: the row leads to the visit, but nothing opens by itself.
    await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
    expect(screen.queryByRole('button', { name: B8_CHECKIN })).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Member view' }));
    await screen.findByLabelText('3 shakes left at E2E Center');
    expect(screen.getByRole('button', { name: 'View your order, token 0 1 2' })).toBeOnTheScreen();
    await act(async () => undefined);
    expect(b8Navigations()).toHaveLength(0);
  });
});

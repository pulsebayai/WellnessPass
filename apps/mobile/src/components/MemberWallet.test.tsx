// 03 B3 — Android member wallet (UX §9a states; UX-AC-23, 25, 26, 27, 28, 30, 31, 32 jx; D-36, D-40).
// Contract (tester, M1): `MemberWallet({ userId, displayName, memberships, online, onRefresh, onSignOut })` is the
// whole member screen (offline banner, header with Sign out, greeting, center row, hero, status, history).
// `memberships` = `my_memberships` rows read by the parent (B5); the wallet picks the center with
// `useMemberCenter(userId, memberships)` and reads history itself with `loadHistory` (lib/wallet, B2), which
// rejects on error. `onRefresh` asks the parent to re-read `my_memberships` (Try again, pull-to-refresh).
// Nothing is cached: offline or error replaces hero and history (owner cut).
const mockStore = new Map<string, string>();
jest.mock('../lib/secureStorage', () => ({
  secureStorage: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));
jest.mock('../lib/wallet', () => ({ loadHistory: jest.fn(), loadMemberships: jest.fn() }));
jest.mock('../lib/supabase', () => ({
  supabase: { from: jest.fn(() => { throw new Error('MemberWallet reads through lib/wallet only'); }) },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { formatCreditChange, ledgerEntryLabel, type LedgerEntryType } from '@wp/domain';
import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';
import { loadHistory } from '../lib/wallet';
import { MemberWallet } from './MemberWallet';

type Props = ComponentProps<typeof MemberWallet>;
type Membership = Props['memberships'][number];
type Row = Awaited<ReturnType<typeof loadHistory>>[number];

const mockLoadHistory = jest.mocked(loadHistory);

const USER = '00000000-0000-4000-8000-000000000001';
const KEY = `wp_member_center:${USER}`;
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const A: Membership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 10,
};
const B: Membership = {
  membership_id: 'bbbbbbbb-0000-4000-8000-0000000000b1',
  center_id: CENTER_B,
  center_name: 'E2E Center B',
  center_location: null,
  status: 'active',
  balance: 5,
};

const entry = (n: number, over: Partial<Row> = {}): Row =>
  ({
    id: `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`,
    membership_id: A.membership_id,
    center_id: CENTER_A,
    entry_type: 'grant',
    quantity: 2,
    order_ref: null,
    voids_entry_id: null,
    voided_by_entry_id: null,
    voided_at: null,
    // Newest first: n = 1 is the newest. 04:45 UTC = 10:15 am IST on 3 Dec 2026.
    created_at: new Date(Date.UTC(2026, 11, 3, 4, 45 - n)).toISOString(),
    ...over,
  }) as Row;

const OPENING_A = entry(1, { entry_type: 'opening_balance', quantity: 10 });
const GRANT_B = entry(2, { membership_id: B.membership_id, center_id: CENTER_B, quantity: 5, order_ref: 'E2E-FIX-B-0001' });
const OPENING_LABEL = 'Carried over from your old card, 3 December 2026, 10 credits added';
const PAGE_OF_20 = Array.from({ length: 20 }, (_, i) => entry(i + 1, { order_ref: `E2E-ORDER-${String(i + 1).padStart(4, '0')}` }));

const OFFLINE_CARD = "You're offline. Your credits at E2E Center show again when you're back online.";
const STALE = "E2E Center B isn't available right now. Showing E2E Center.";

const props = (over: Partial<Props> = {}): Props => ({
  userId: USER,
  displayName: 'E2E Member',
  memberships: [A],
  online: true,
  onRefresh: jest.fn(),
  onSignOut: jest.fn(),
  ...over,
});

const minHeight = (el: { props: { style?: unknown } }) =>
  Number((StyleSheet.flatten(el.props.style as never) ?? {}).minHeight);
// [centerId, before] of the n-th loadHistory call (0-based); a first page has no `before`.
const historyCall = (n: number) => {
  const call = mockLoadHistory.mock.calls[n];
  return call ? [call[0], call[1]] : undefined;
};
// Every rendered string child plus every accessibilityLabel / accessibilityHint / accessibilityValue.text in the
// host tree, joined; element props are never serialised (owner change #17).
type HostNode = { props: Record<string, unknown>; children: Array<HostNode | string> };
const renderedText = (): string => {
  const out: string[] = [];
  const walk = (n: HostNode | string | null) => {
    if (n === null) return;
    if (typeof n === 'string') return void out.push(n);
    for (const k of ['accessibilityLabel', 'accessibilityHint', 'aria-label']) {
      if (typeof n.props[k] === 'string') out.push(n.props[k] as string);
    }
    const value = n.props.accessibilityValue as { text?: unknown } | undefined;
    if (typeof value?.text === 'string') out.push(value.text);
    for (const c of n.children ?? []) walk(c);
  };
  const root = screen.toJSON() as unknown as HostNode | HostNode[] | null;
  for (const n of Array.isArray(root) ? root : [root]) walk(n);
  return out.join('\n');
};
const heroes = () => screen.queryAllByLabelText(/shakes? left at /);
const historyByCenter = () =>
  mockLoadHistory.mockImplementation(async (centerId: string) => (centerId === CENTER_B ? [GRANT_B] : [OPENING_A]));
const expectNoBalanceOrHistory = () => {
  expect(heroes()).toHaveLength(0);
  expect(screen.queryByText('10')).toBeNull();
  expect(screen.queryByText(/shakes? left/)).toBeNull();
  expect(screen.queryByText(/Carried over from your old card/)).toBeNull();
  expect(screen.queryByLabelText(/Carried over from your old card/)).toBeNull();
};

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  historyByCenter();
});

describe('MemberWallet', () => {
  it('loading renders', async () => {
    mockLoadHistory.mockImplementation(() => new Promise<Row[]>(() => undefined));
    await render(<MemberWallet {...props()} />);
    expect(await screen.findByLabelText('Loading your credits')).toBeOnTheScreen();
    expect(screen.getByText('E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Hello, E2E Member')).toBeOnTheScreen();
    expect(heroes()).toHaveLength(0);
    expect(screen.queryByText('10')).toBeNull();
  }, 15000);

  it('zero renders', async () => {
    const zero = { ...A, balance: 0 };
    const grant = entry(2, { quantity: 5, order_ref: 'E2E-ORDER-0001' });
    const voided = entry(1, { entry_type: 'grant_void', quantity: -5, voids_entry_id: grant.id });
    mockLoadHistory.mockResolvedValue([voided, grant]);
    await render(<MemberWallet {...props({ memberships: [zero] })} />);
    expect(await screen.findByLabelText('0 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Ask E2E Center to add credits when you buy your next plan.')).toBeOnTheScreen();
    expect(screen.queryByText(/No credit history/)).toBeNull();
  });

  it('empty history renders', async () => {
    mockLoadHistory.mockResolvedValue([]);
    await render(<MemberWallet {...props({ memberships: [{ ...A, balance: 0 }] })} />);
    expect(
      await screen.findByText('No credit history at E2E Center yet. It appears here when your center records your plan.'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('0 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('error renders', async () => {
    mockLoadHistory.mockRejectedValueOnce(new Error('network down'));
    const p = props();
    await render(<MemberWallet {...p} />);
    expect(await screen.findByText(/We couldn't load your credits\./)).toBeOnTheScreen();
    // No number from the membership read is shown next to an error (no stale or partial balance).
    expectNoBalanceOrHistory();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();

    const before = mockLoadHistory.mock.calls.length;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(p.onRefresh).toHaveBeenCalled();
    await waitFor(() => expect(mockLoadHistory.mock.calls.length).toBeGreaterThan(before));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByText(/We couldn't load your credits\./)).toBeNull();
  });

  it('paused (no reason) renders', async () => {
    await render(<MemberWallet {...props({ memberships: [{ ...A, status: 'paused' }] })} />);
    expect(await screen.findByText(/Paused at E2E Center/)).toBeOnTheScreen();
    expect(
      screen.getByText("You can't order here until your center resumes your membership. Your credits are kept."),
    ).toBeOnTheScreen();
    // Balance stays; status is text + icon; no reason anywhere (O-5, D-36).
    expect(screen.getByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    // Owner change #17 (5 Dec): collect rendered text + accessibility text instead of serialising the tree
    // (the ScrollView mock keeps `refreshControl` as a host prop, which makes the JSON circular).
    const shown = renderedText();
    expect(shown).toContain('‖');
    expect(shown).not.toMatch(/reason/i);
    expect(screen.queryByText(/Active/)).toBeNull();
  });

  it('stale-center notice renders', async () => {
    mockStore.set(KEY, CENTER_B);
    const view = await render(<MemberWallet {...props({ memberships: [A, B] })} />);
    expect(await screen.findByLabelText('5 shakes left at E2E Center B')).toBeOnTheScreen();

    // Next re-read: E2E Center B is no longer readable (deactivated, D-40) → first remaining by name + notice.
    await view.rerender(<MemberWallet {...props({ memberships: [A] })} />);
    const notice = await screen.findByText(STALE);
    let node = notice.parent;
    let polite = false;
    while (node) {
      if (node.props.accessibilityLiveRegion === 'polite') polite = true;
      node = node.parent;
    }
    expect(polite).toBe(true);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(historyCall(mockLoadHistory.mock.calls.length - 1)).toEqual([CENTER_A, undefined]);
    expect(screen.queryByText(/We couldn't/)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(STALE)).toBeNull();
  });

  it('history page error renders', async () => {
    const forty = { ...A, balance: 40 };
    mockLoadHistory
      .mockResolvedValueOnce(PAGE_OF_20)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([OPENING_A]);
    await render(<MemberWallet {...props({ memberships: [forty] })} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more' }));
    const last = PAGE_OF_20[19]!;
    const cursor = { createdAt: last.created_at, id: last.id };
    expect(historyCall(0)).toEqual([CENTER_A, undefined]);
    expect(historyCall(1)).toEqual([CENTER_A, cursor]);

    expect(await screen.findByText(/We couldn't load more history\./)).toBeOnTheScreen();
    // Balance and loaded rows stay; only the page failed.
    expect(screen.getByLabelText('40 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Order E2E-ORDER-0001')).toBeOnTheScreen();
    expect(screen.queryByText(/We couldn't load your credits/)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(historyCall(2)).toEqual([CENTER_A, cursor]));
    expect(await screen.findByLabelText(OPENING_LABEL)).toBeOnTheScreen();
    expect(screen.queryByText(/We couldn't load more history\./)).toBeNull();
  });

  it('UX-AC-28 offline after load → no number/history row, offline card, Sign out, reconnect re-reads', async () => {
    const p = props();
    const view = await render(<MemberWallet {...p} />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByLabelText(OPENING_LABEL)).toBeOnTheScreen();

    await view.rerender(<MemberWallet {...p} online={false} />);
    expect(await screen.findByText(OFFLINE_CARD)).toBeOnTheScreen();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByText('E2E Center')).toBeOnTheScreen(); // center row stays (name only)
    expectNoBalanceOrHistory();
    expect(minHeight(screen.getByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(48);
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    await fireEvent.press(signOut);
    expect(p.onSignOut).toHaveBeenCalledTimes(1);

    // Connection returns: the wallet re-reads by itself (no tap) and shows the balance again.
    const before = mockLoadHistory.mock.calls.length;
    await view.rerender(<MemberWallet {...p} online />);
    await waitFor(() => expect(mockLoadHistory.mock.calls.length).toBeGreaterThan(before));
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByText(OFFLINE_CARD)).toBeNull();
    expect(screen.queryByText('No connection')).toBeNull();
  });

  it('first-load offline → same card', async () => {
    await render(<MemberWallet {...props({ online: false })} />);
    expect(await screen.findByText(OFFLINE_CARD)).toBeOnTheScreen();
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expectNoBalanceOrHistory();
  });

  it('UX-AC-30 hero one item "10 shakes left at E2E Center"', async () => {
    await render(<MemberWallet {...props()} />);
    const hero = await screen.findByLabelText('10 shakes left at E2E Center');
    expect(hero.props.accessible).toBe(true);
    expect(within(hero).getByText('10')).toBeOnTheScreen();
    expect(heroes()).toHaveLength(1);
    // History rows are one item each (UX-AC-30), under "History at E2E Center".
    expect(screen.getByText('History at E2E Center')).toBeOnTheScreen();
    expect(screen.getByLabelText(OPENING_LABEL).props.accessible).toBe(true);
  });

  it('labels via ledgerCopy', async () => {
    const types: Array<[string, number, string | null]> = [
      ['grant', 7, 'E2E-ORDER-0001'],
      ['grant_void', -7, null],
      ['opening_balance', 10, null],
      ['opening_balance_void', -10, null],
      ['debit', -1, null],
      ['refund', 1, null],
      ['e2e_unknown_type', 2, null],
    ];
    mockLoadHistory.mockResolvedValue(
      types.map(([t, q, ref], i) => entry(i + 1, { entry_type: t as Row['entry_type'], quantity: q, order_ref: ref })),
    );
    await render(<MemberWallet {...props()} />);
    expect(await screen.findByText(ledgerEntryLabel('grant', 'android'))).toBeOnTheScreen();
    for (const [t, q] of types) {
      expect(screen.getByText(ledgerEntryLabel(t as LedgerEntryType, 'android'))).toBeOnTheScreen();
      expect(screen.getByText(formatCreditChange(q))).toBeOnTheScreen();
    }
    expect(screen.getByText('Other entry')).toBeOnTheScreen();
    expect(screen.getByText('Order E2E-ORDER-0001')).toBeOnTheScreen();
  });

  it('≥ 48 dp', async () => {
    mockLoadHistory.mockResolvedValue(PAGE_OF_20);
    const p = props({ memberships: [A, B] });
    const view = await render(<MemberWallet {...p} />);
    await screen.findByRole('button', { name: 'Show more' });
    for (const name of ['Sign out', 'Change center, current E2E Center', 'Show more']) {
      expect(minHeight(screen.getByRole('button', { name }))).toBeGreaterThanOrEqual(48);
    }
    await view.rerender(<MemberWallet {...p} online={false} />);
    expect(minHeight(await screen.findByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(48);
  });

  it('UX-AC-32 center name on screen, no transfer/total', async () => {
    await render(<MemberWallet {...props({ memberships: [A, B] })} />);
    expect(await screen.findByLabelText('10 shakes left at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('History at E2E Center')).toBeOnTheScreen();
    expect(screen.getByText('Credits are kept separately at each center.')).toBeOnTheScreen();
    // Only the selected center's balance: no other center's balance, no total, no portability words.
    expect(screen.queryByLabelText(/at E2E Center B/)).toBeNull();
    expect(screen.queryByText('5')).toBeNull();
    expect(screen.queryByText('15')).toBeNull();
    expect(screen.queryAllByText(/transfer|move credits|total|across centers|wallet|points/i)).toHaveLength(0);
  });

  it('UX-AC-25 one membership → no Change center', async () => {
    const view = await render(<MemberWallet {...props()} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    expect(screen.queryByRole('button', { name: /Change center/ })).toBeNull();
    expect(screen.queryByText('Change center')).toBeNull();

    // With ≥ 2 memberships the control exists, is labelled with the current center and opens the chooser.
    await view.rerender(<MemberWallet {...props({ memberships: [A, B] })} />);
    const change = await screen.findByRole('button', { name: 'Change center, current E2E Center' });
    await fireEvent.press(change);
    expect(await screen.findByText('Choose a center')).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 03 B7 — reviewer B7(d) N-2. Additions only; every case above is unchanged.
// A history response that arrives after the member switched center is stale: A's rows (first page or "Show more")
// must never appear under B.
// ---------------------------------------------------------------------------------------------
import { act } from '@testing-library/react-native';

type B7Deferred = { promise: Promise<Row[]>; resolve: (rows: Row[]) => void };
const b7Deferred = (): B7Deferred => {
  let resolve: (rows: Row[]) => void = () => {};
  const promise = new Promise<Row[]>((r) => (resolve = r));
  return { promise, resolve };
};
const b7SwitchToB = async () => {
  await fireEvent.press(screen.getByRole('button', { name: 'Change center, current E2E Center' }));
  await fireEvent.press(await screen.findByRole('radio', { name: 'E2E Center B, Active' }));
};
const b7ExpectOnlyB = () => {
  expect(screen.getByLabelText('5 shakes left at E2E Center B')).toBeOnTheScreen();
  expect(screen.getByText('History at E2E Center B')).toBeOnTheScreen();
  expect(screen.getByText('Order E2E-FIX-B-0001')).toBeOnTheScreen();
  expect(screen.queryByLabelText(OPENING_LABEL)).toBeNull();
  expect(screen.queryByText(/Carried over from your old card/)).toBeNull();
  expect(screen.queryByText(/E2E-ORDER-/)).toBeNull();
  expect(screen.queryByLabelText(/at E2E Center$/)).toBeNull();
};

describe('MemberWallet — 03 B7 N-2 stale history response after a center switch', () => {
  it("A's first page pending → switch to B → B resolves → A resolves late: only B's rows", async () => {
    const aFirst = b7Deferred();
    mockLoadHistory.mockImplementation((centerId: string) =>
      centerId === CENTER_B ? Promise.resolve([GRANT_B]) : aFirst.promise,
    );
    await render(<MemberWallet {...props({ memberships: [A, B] })} />);
    expect(await screen.findByLabelText('Loading your credits')).toBeOnTheScreen();
    await waitFor(() => expect(historyCall(0)).toEqual([CENTER_A, undefined]));

    await b7SwitchToB();
    expect(await screen.findByLabelText('5 shakes left at E2E Center B')).toBeOnTheScreen();
    expect(screen.getByText('Order E2E-FIX-B-0001')).toBeOnTheScreen();

    // A's first page arrives late.
    await act(async () => {
      aFirst.resolve([OPENING_A]);
      await aFirst.promise;
    });
    b7ExpectOnlyB();
  });

  it("A's \"Show more\" pending → switch to B → B resolves → A's page resolves late: only B's rows", async () => {
    const forty = { ...A, balance: 40 };
    const aMore = b7Deferred();
    mockLoadHistory.mockImplementation((centerId: string, before?: unknown) => {
      if (centerId === CENTER_B) return Promise.resolve([GRANT_B]);
      return before ? aMore.promise : Promise.resolve(PAGE_OF_20);
    });
    await render(<MemberWallet {...props({ memberships: [forty, B] })} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByLabelText('Loading more history')).toBeOnTheScreen();
    const last = PAGE_OF_20[19]!;
    expect(historyCall(1)).toEqual([CENTER_A, { createdAt: last.created_at, id: last.id }]);

    await b7SwitchToB();
    expect(await screen.findByLabelText('5 shakes left at E2E Center B')).toBeOnTheScreen();
    expect(screen.getByText('Order E2E-FIX-B-0001')).toBeOnTheScreen();

    // A's older page arrives late.
    await act(async () => {
      aMore.resolve([OPENING_A]);
      await aMore.promise;
    });
    b7ExpectOnlyB();
    expect(screen.queryByLabelText('Loading more history')).toBeNull();
    expect(screen.queryByText(/We couldn't load more history\./)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8 — Check in entry + "View your order" row (UX §1; UX-AC-1, UX-AC-8 part; owner-approved #28: additions only,
// every case above is unchanged and no render call above changes, because the new prop is optional).
// Contract (tester, B8): `MemberWallet` gains the OPTIONAL prop `activeVisits?: readonly MyVisit[]` (default []):
// the member's active `my_visits` rows (any center), read by the parent with every account read. The wallet shows
// the row at its selected center only (`ActiveVisitRow`), above the Check in button.
//   - "Check in" (visible text) primary button, label "Check in, scan the QR code at your center", sub-text
//     "Scan the QR code at your center's counter.", placed between the center row and the balance hero; shown with
//     ≥ 1 membership (also paused or at 0); press → the scanner: `router.push('/scan')` (push or navigate, string or
//     `{ pathname: '/scan' }`).
//   - Offline: the button is disabled (`accessibilityState.disabled`), the sub-text is replaced by "Connect to the
//     internet to check in." right under it; a press does nothing.
//   - 0 memberships: no button.
// expo-router is mocked for the whole file (jest.mock is hoisted; the cases above never navigate).
// ---------------------------------------------------------------------------------------------
jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return { useRouter: jest.fn(() => nav), useLocalSearchParams: jest.fn(() => ({})), router: nav };
});
import { router as b8Router } from 'expo-router';
import type { MyVisit } from '../lib/supabase';

const b8Nav = b8Router as unknown as { push: jest.Mock; replace: jest.Mock; navigate: jest.Mock };
const B8_CHECKIN = 'Check in, scan the QR code at your center';
const B8_SUB = "Scan the QR code at your center's counter.";
const B8_OFFLINE = 'Connect to the internet to check in.';
const B8_ROW = 'View your order, token 0 1 2';
const b8Visit = (centerId: string, centerName: string, token: number): MyVisit => ({
  visit_id: `22222222-0000-4000-8000-${String(token).padStart(12, '0')}`,
  center_id: centerId,
  center_name: centerName,
  token_no: token,
  service_day: '2026-12-07',
  status: 'active',
  accepted_at: '2026-12-07T05:10:00.000+00:00',
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Hot',
  surprise: false,
  shake_state: 'locked',
  shake_label: 'Vanilla',
});
const b8Navigations = () => [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls, ...b8Nav.replace.mock.calls];
const b8ToScan = () =>
  [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls].filter(
    ([to]) => to === '/scan' || (to as { pathname?: string })?.pathname === '/scan',
  );
const b8ToVisit = (centerId: string) =>
  [...b8Nav.push.mock.calls, ...b8Nav.navigate.mock.calls].filter(([to]) => {
    const t = to as { pathname?: string; params?: { centerId?: string } };
    return t?.pathname === '/visit' && t.params?.centerId === centerId;
  });
const b8Disabled = (el: { props: Record<string, unknown> }) =>
  (el.props.accessibilityState as { disabled?: boolean } | undefined)?.disabled === true;

describe('MemberWallet — 04 B8 Check in + active visit row', () => {
  it('button + sub-text; offline disabled + reason', async () => {
    const p = props();
    const view = await render(<MemberWallet {...p} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    const button = screen.getByRole('button', { name: B8_CHECKIN });
    expect(within(button).getByText('Check in')).toBeOnTheScreen();
    expect(screen.getByText(B8_SUB)).toBeOnTheScreen();
    expect(b8Disabled(button)).toBe(false);
    // Between the center row and the balance hero (§1).
    const order = renderedText();
    expect(order.indexOf('YOUR CENTER')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('YOUR CENTER')).toBeLessThan(order.indexOf(B8_SUB));
    expect(order.indexOf(B8_SUB)).toBeLessThan(order.indexOf('SHAKES LEFT AT E2E CENTER'));

    await fireEvent.press(button);
    expect(b8ToScan()).toHaveLength(1);

    // Offline: disabled, reason visible right under it instead of the sub-text; a press does nothing.
    jest.clearAllMocks();
    await view.rerender(<MemberWallet {...p} online={false} />);
    const off = await screen.findByRole('button', { name: B8_CHECKIN });
    expect(b8Disabled(off)).toBe(true);
    expect(screen.getByText(B8_OFFLINE)).toBeOnTheScreen();
    expect(screen.queryByText(B8_SUB)).toBeNull();
    await fireEvent.press(off);
    expect(b8Navigations()).toHaveLength(0);

    // Back online: enabled again with the sub-text.
    await view.rerender(<MemberWallet {...p} online />);
    expect(b8Disabled(await screen.findByRole('button', { name: B8_CHECKIN }))).toBe(false);
    expect(screen.getByText(B8_SUB)).toBeOnTheScreen();
    expect(screen.queryByText(B8_OFFLINE)).toBeNull();
  });

  it('paused or 0 at the selected center: Check in still shown (the scanned center decides, §7)', async () => {
    for (const m of [{ ...A, status: 'paused' as const }, { ...A, balance: 0 }]) {
      const view = await render(<MemberWallet {...props({ memberships: [m] })} />);
      await screen.findByLabelText(/shakes? left at E2E Center/);
      expect(screen.getByRole('button', { name: B8_CHECKIN })).toBeOnTheScreen();
      await view.unmount();
    }
  });

  it('0 memberships none', async () => {
    await render(<MemberWallet {...props({ memberships: [], activeVisits: [b8Visit(CENTER_A, 'E2E Center', 12)] })} />);
    expect(await screen.findByText('No center yet')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: B8_CHECKIN })).toBeNull();
    expect(screen.queryByText('Check in')).toBeNull();
    expect(screen.queryByLabelText(B8_ROW)).toBeNull();
  });

  it('active visit at the selected center → "View your order · Token 012" row above Check in → status; other center → no row', async () => {
    const visitA = b8Visit(CENTER_A, 'E2E Center', 12);
    const view = await render(<MemberWallet {...props({ memberships: [A, B], activeVisits: [visitA] })} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    const row = screen.getByRole('button', { name: B8_ROW });
    expect(screen.getByText('View your order · Token 012')).toBeOnTheScreen();
    const order = renderedText();
    expect(order.indexOf('View your order · Token 012')).toBeLessThan(order.indexOf(B8_SUB));
    // The Check in button stays (one active visit per member per center).
    expect(screen.getByRole('button', { name: B8_CHECKIN })).toBeOnTheScreen();
    // The wallet never opens the status screen by itself.
    expect(b8Navigations()).toHaveLength(0);
    await fireEvent.press(row);
    expect(b8ToVisit(CENTER_A)).toHaveLength(1);
    await view.unmount();

    // Selected center B, visit only at A: no row (the visit shows when A is selected).
    jest.clearAllMocks();
    mockStore.set(KEY, CENTER_B);
    await render(<MemberWallet {...props({ memberships: [A, B], activeVisits: [visitA] })} />);
    await screen.findByLabelText('5 shakes left at E2E Center B');
    expect(screen.queryByRole('button', { name: B8_ROW })).toBeNull();
    expect(screen.queryByText(/View your order/)).toBeNull();
    expect(screen.getByRole('button', { name: B8_CHECKIN })).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass: Check in button (spec UX §0 "Accessibility mechanics for B9" items 1, 6; §1;
// ui-reference "Disabled"; UX-AC-22; W2 verifier carry-forward 4). Owner approval 7 Dec: additions only to this 03
// file; no case, helper or mock line above is changed.
// Contract (tester, B9):
//   - "Check in" minHeight 52; the 03 wallet "Try again" stays ≥ 48 (unchanged by any 04 size prop).
//   - Offline: `line` fill with ink text (9.87:1), no opacity fade, `accessibilityState.disabled`; the reason
//     "Connect to the internet to check in." directly under the button in `muted` (on the cream screen).
//   - Online: green fill, paper text (7.71:1).
// ---------------------------------------------------------------------------------------------
import { colors as b9Colors } from '../lib/theme';

type B9Json = { type: string; props: Record<string, unknown>; children: Array<B9Json | string> | null };
const b9Flat = (n: { props: Record<string, unknown> }) => (StyleSheet.flatten(n.props.style as never) ?? {}) as Record<string, unknown>;
/** The Check in button node (host tree) and the element right after it in its parent. */
const b9CheckInAndNext = () => {
  let found: { button: B9Json; next: B9Json | string | undefined } | null = null;
  const visit = (n: B9Json | string) => {
    if (typeof n === 'string' || found) return;
    const kids = n.children ?? [];
    kids.forEach((c, i) => {
      if (!found && typeof c !== 'string' && c.props.accessibilityLabel === B8_CHECKIN && c.props.accessibilityRole === 'button') {
        found = { button: c, next: kids[i + 1] };
      }
    });
    kids.forEach(visit);
  };
  const root = screen.toJSON() as unknown as B9Json | B9Json[] | null;
  for (const n of Array.isArray(root) ? root : root ? [root] : []) visit(n);
  expect(found).not.toBeNull();
  return found as unknown as { button: B9Json; next: B9Json | string | undefined };
};

describe('MemberWallet — accessibility: Check in (B9)', () => {
  it('targets: Check in minHeight 52; 03 wallet TryAgain stays ≥ 48 (§0 9.1)', async () => {
    const view = await render(<MemberWallet {...props()} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    expect(minHeight(screen.getByRole('button', { name: B8_CHECKIN }))).toBeGreaterThanOrEqual(52);
    await view.unmount();

    mockLoadHistory.mockRejectedValueOnce(new Error('network down'));
    await render(<MemberWallet {...props()} />);
    expect(await screen.findByText(/We couldn't load your credits\./)).toBeOnTheScreen();
    expect(minHeight(screen.getByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(48);
  });

  it('disabled Check in (offline): `line` fill + ink text, no opacity, accessibilityState.disabled, reason visible under it in muted on cream (§0 9.6)', async () => {
    const p = props();
    const view = await render(<MemberWallet {...p} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    // Online: green fill, paper text.
    const on = b9CheckInAndNext();
    expect(b9Flat(on.button).backgroundColor).toBe(b9Colors.green);
    expect(b9Flat(within(screen.getByRole('button', { name: B8_CHECKIN })).getByText('Check in')).color).toBe(b9Colors.paper);

    await view.rerender(<MemberWallet {...p} online={false} />);
    const off = await screen.findByRole('button', { name: B8_CHECKIN });
    expect((off.props.accessibilityState as { disabled?: boolean }).disabled).toBe(true);
    const { button, next } = b9CheckInAndNext();
    const look = b9Flat(button);
    expect(look.backgroundColor).toBe(b9Colors.line);
    expect(look.opacity === undefined || look.opacity === 1).toBe(true);
    const label = within(off).getByText('Check in');
    expect(b9Flat(label).color).toBe(b9Colors.ink);
    expect(b9Flat(label).opacity === undefined || b9Flat(label).opacity === 1).toBe(true);
    // The reason, directly under the button, muted.
    expect(next !== undefined && typeof next !== 'string' && next.type === 'Text').toBe(true);
    expect((next as B9Json).children).toEqual([B8_OFFLINE]);
    expect(b9Flat(next as B9Json).color).toBe(b9Colors.muted);
    expect(b9Flat(next as B9Json).backgroundColor === undefined || b9Flat(next as B9Json).backgroundColor === b9Colors.cream).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — single navigation (B11 reviewer I-2; plan B10b, P-10). Additions only: no case, helper or mock line above
// is changed. Contract: Check in pushes through `useNavGuard()` (lib/navGuard); rendered alone the wallet owns one
// guard, so a second tap before the screen is left pushes nothing more (one `/scan` per press, never two).
// ---------------------------------------------------------------------------------------------
describe('MemberWallet — single navigation (B10b, I-2)', () => {
  it('double tap Check in → one push to /scan', async () => {
    await render(<MemberWallet {...props()} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    const button = screen.getByRole('button', { name: B8_CHECKIN });
    await fireEvent.press(button);
    await fireEvent.press(button);
    expect(b8ToScan()).toHaveLength(1);
    expect(b8Navigations()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// 05 B6 (spec AC-32: "an active visit with is_current_day=false is treated as ended: the wallet offers Check in, and
// the check-in closes it (AC-14)"; #10 C-1). Additions only. `activeVisits` rows now carry `is_current_day`.
// ---------------------------------------------------------------------------------------------
describe('MemberWallet — earlier-day active visit (05 B6)', () => {
  it('is_current_day false → no "View your order" row, Check in enabled and pushes /scan; is_current_day true → row', async () => {
    const stale = { ...b8Visit(CENTER_A, 'E2E Center', 12), end_reason: null, ended_at: null, is_current_day: false, refunded: false } as MyVisit;
    const view = await render(<MemberWallet {...props({ activeVisits: [stale] })} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    expect(screen.queryByRole('button', { name: B8_ROW })).toBeNull();
    expect(screen.queryByText(/View your order/)).toBeNull();
    const button = screen.getByRole('button', { name: B8_CHECKIN });
    expect(b8Disabled(button)).toBe(false);
    expect(screen.getByText(B8_SUB)).toBeOnTheScreen();
    await fireEvent.press(button);
    expect(b8ToScan()).toHaveLength(1);
    expect(b8ToVisit(CENTER_A)).toHaveLength(0);
    await view.unmount();

    jest.clearAllMocks();
    historyByCenter();
    await render(<MemberWallet {...props({ activeVisits: [{ ...stale, is_current_day: true } as MyVisit] })} />);
    await screen.findByLabelText('10 shakes left at E2E Center');
    expect(screen.getByRole('button', { name: B8_ROW })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: B8_CHECKIN })).toBeOnTheScreen();
  });
});

// ---------------------------------------------------------------------------------------------
// 09 S6 (ux.md §1 C1, UX-AC-1, UX-AC-3; spec AC-15): the hero's small line is the owner's combo copy, exactly
// "Tea + Shake Combo - 1 Credit" (U+002B, U+002D, single spaces), on its own Text `wallet-price-line`; the hero
// stays one accessible element whose label is unchanged ("{n} shakes left at {center}"). Additions only.
// ---------------------------------------------------------------------------------------------
describe('MemberWallet — 09 combo price line', () => {
  it('hero shows "Tea + Shake Combo - 1 Credit" (wallet-price-line), hero label unchanged, no "free"', async () => {
    await render(<MemberWallet {...props()} />);
    const hero = await screen.findByLabelText('10 shakes left at E2E Center');
    expect(hero.props.accessible).toBe(true);
    expect(hero.props.accessibilityLabel).toBe('10 shakes left at E2E Center');
    expect(heroes()).toHaveLength(1);
    const line = screen.getByTestId('wallet-price-line', { includeHiddenElements: true });
    expect(line).toHaveTextContent('Tea + Shake Combo - 1 Credit', { exact: true });
    // Inside the hero (same place as before).
    expect(within(hero).getByTestId('wallet-price-line', { includeHiddenElements: true })).toBe(line);
    // Old copy gone.
    const text = renderedText();
    expect(text).not.toMatch(/\bfree\b/i);
    expect(text).not.toMatch(/shake credit|uses 1 credit/i);
  });
});

// 04 B5 — Confirm center (UX §4, §7a/b/c′/d; AC-23 part, AC-26 part; UX-AC-5/12/13/14/17; R-1).
// Contract (tester, B5):
//   - `ConfirmCenterScreen({ slug, userId, onClose, onScanAgain, onContinue, onActiveVisit })`; `app/checkin/[slug].tsx`
//     renders it with the route's slug (Scanner → `/checkin/<slug>`) and wires the callbacks to the router.
//   - Reads, all through lib modules (test doubles here), never a table directly and never a server call to decide
//     the center (R-1): `loadMemberships()` (lib/wallet: `my_memberships` incl. `center_slug`); the scanned slug is
//     matched against `center_slug` (an absent `center_slug` or an absent slug never matches, D-11). For the matched
//     membership only: `fetchActiveVisit(center_id)` (lib/visits) and `fetchMenu(center_id)` (lib/menu), both read
//     before the success layout shows so Order opens instantly.
//   - The wallet's selected center comes from `useMemberCenter(userId, memberships)` (device preference); Confirm
//     never changes it (`select()` only after an accepted order, B6), so Back leaves the wallet where it was.
//   - Outcomes:
//       success → eyebrow "CHECK IN AT", center name (header), "<n> shakes left at <center>" (one element), status
//         ("Active"), price line "Tea + Shake Combo - 1 Credit" (09 C2; testID `confirm-price-line`, TalkBack
//         label "Tea and shake combo, 1 credit"), primary "Continue" →
//         `onContinue({ membership, menu })`, secondary "Not this center? Scan again" → `onScanAgain`;
//         if the scanned center ≠ the wallet's selected center: "This is a different center from the one you were
//         viewing (<selected>)." and no balance of any other center;
//       paused / balance 0 (from the membership row) → `CheckInBlocked` §7a / §7b in place, no menu, no Continue;
//       own active visit there → `onActiveVisit({ visit, notice })`, notice "You're already checked in at <center>,
//         token <formatToken>." (§7d), no Confirm and no Order;
//       slug not in memberships (another center, unknown, deactivated per D-40) → `CheckInBlocked` §7c′, no center
//         name, no further read;
//       loading → "Finding your center…" (spinner with that label); header "Back" → `onClose` at any time;
//       read error → "We couldn't load this center." + "Try again" (same slug, reads again) + "Back to home";
//       offline (`useOnline()` false) → "You're offline. Connect to the internet to check in at this center." +
//         "Try again"; on reconnect it reads again by itself, no rescan.
//   - Never a `member-checkin` call (Place order is B6), never an RPC.
const mockStore = new Map<string, string>();
jest.mock('../../lib/secureStorage', () => ({
  secureStorage: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
    removeItem: jest.fn(async (k: string) => void mockStore.delete(k)),
  },
}));
jest.mock('../../lib/wallet', () => ({ loadMemberships: jest.fn(), loadHistory: jest.fn() }));
jest.mock('../../lib/visits', () => ({ fetchActiveVisit: jest.fn() }));
jest.mock('../../lib/menu', () => ({ fetchMenu: jest.fn() }));
jest.mock('../../lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('Confirm reads through lib/wallet, lib/visits and lib/menu only');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));
const mockOnline = { current: true };
jest.mock('../../lib/useOnline', () => ({ useOnline: jest.fn(() => mockOnline.current) }));
jest.mock('expo-router', () => {
  const nav = {
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
    back: jest.fn(),
    dismiss: jest.fn(),
    canGoBack: jest.fn(() => true),
  };
  return {
    useLocalSearchParams: jest.fn(() => ({})),
    useRouter: jest.fn(() => nav),
    useFocusEffect: jest.fn(),
    router: nav,
  };
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { errorCopy } from '@wp/domain';
import type { ComponentProps } from 'react';
import { fetchMenu } from '../../lib/menu';
import { secureStorage } from '../../lib/secureStorage';
import { supabase, type MenuItem, type MyMembership, type MyVisit } from '../../lib/supabase';
import { fetchActiveVisit } from '../../lib/visits';
import { loadMemberships } from '../../lib/wallet';
import { ConfirmCenterScreen } from './ConfirmCenterScreen';

type Props = ComponentProps<typeof ConfirmCenterScreen>;

const mockLoadMemberships = jest.mocked(loadMemberships);
const mockFetchActiveVisit = jest.mocked(fetchActiveVisit);
const mockFetchMenu = jest.mocked(fetchMenu);
const mockInvoke = jest.mocked(supabase.functions.invoke);
const mockRpc = jest.mocked(supabase.rpc);
const mockFrom = jest.mocked(supabase.from);
const mockSetItem = jest.mocked(secureStorage.setItem);

const USER = '00000000-0000-4000-8000-000000000001';
const KEY = `wp_member_center:${USER}`;
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const CENTER_C = 'cccccccc-0000-4000-8000-00000000000c';

const A: MyMembership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 10,
  center_slug: 'e2e-center',
};
const B: MyMembership = {
  membership_id: 'bbbbbbbb-0000-4000-8000-0000000000b1',
  center_id: CENTER_B,
  center_name: 'E2E Center B',
  center_location: null,
  status: 'active',
  balance: 5,
  center_slug: 'e2e-center-b',
};
// 03 fixture shape (D-11): no `center_slug`.
const C_NO_SLUG: MyMembership = {
  membership_id: 'cccccccc-0000-4000-8000-0000000000c1',
  center_id: CENTER_C,
  center_name: 'E2E Center C',
  center_location: null,
  status: 'active',
  balance: 3,
};

const MENU = (centerId: string): MenuItem[] => [
  { id: `${centerId.slice(0, 8)}-0000-4000-8000-000000000001`, kind: 'tea_flavor', code: 'ginger', label: 'Ginger' },
  { id: `${centerId.slice(0, 8)}-0000-4000-8000-000000000002`, kind: 'tea_temperature', code: 'hot', label: 'Hot' },
  { id: `${centerId.slice(0, 8)}-0000-4000-8000-000000000003`, kind: 'shake', code: 'vanilla', label: 'Vanilla' },
];

const VISIT_A: MyVisit = {
  visit_id: '22222222-0000-4000-8000-000000000001',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  token_no: 12,
  service_day: '2026-12-07',
  status: 'active',
  accepted_at: '2026-12-07T04:45:00.123+00:00',
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Hot',
  surprise: false,
  shake_state: 'locked',
  shake_label: 'Vanilla',
};

const CHECK_IN_AT = 'CHECK IN AT';
const CONTINUE = 'Continue';
const SCAN_AGAIN_SECONDARY = 'Not this center? Scan again';
const FINDING = 'Finding your center…';
const LOAD_ERROR = "We couldn't load this center.";
const OFFLINE = "You're offline. Connect to the internet to check in at this center.";
const TRY_AGAIN = 'Try again';
const BACK_HOME = 'Back to home';
const DIFFERENT = (selected: string) => `This is a different center from the one you were viewing (${selected}).`;
const LEFT = (n: number, center: string) => `${n} ${n === 1 ? 'shake' : 'shakes'} left at ${center}`;
const PRICE_LINE = 'Tea + Shake Combo - 1 Credit';
const PRICE_LABEL = 'Tea and shake combo, 1 credit';
const NOT_YOURS_H1 = "You're not a member at this center";
const NOT_YOURS_BODY = 'Ask the center admin here to add you, or scan the code at your own center.';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Every rendered string plus accessibility labels/hints/values in the host tree (MemberWallet.test.tsx pattern).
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

/** One element carrying exactly `text`, as its text or as its accessible label. */
const oneElement = (text: string) =>
  screen.queryAllByText(text).length + screen.queryAllByLabelText(text).length > 0;

const renderConfirm = async (slug: string | undefined, over: Partial<Props> = {}) => {
  const props = {
    slug,
    userId: USER,
    onClose: jest.fn(),
    onScanAgain: jest.fn(),
    onContinue: jest.fn(),
    onActiveVisit: jest.fn(),
    ...over,
  } as unknown as Props;
  const view = await render(<ConfirmCenterScreen {...props} />);
  return { props, view };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockOnline.current = true;
  mockLoadMemberships.mockResolvedValue([A, B]);
  mockFetchActiveVisit.mockResolvedValue(null);
  mockFetchMenu.mockImplementation(async (centerId: string) => MENU(centerId));
});

afterEach(() => {
  // R-1 / B6 boundary: Confirm never places an order, never calls an RPC, never reads a table directly.
  expect(mockInvoke).not.toHaveBeenCalled();
  expect(mockRpc).not.toHaveBeenCalled();
  expect(mockFrom).not.toHaveBeenCalled();
});

describe('ConfirmCenterScreen (UX §4)', () => {
  it('found → name, balance, status, menu prefetched', async () => {
    // One membership: the scanned center is the wallet's center (no "different center" line).
    mockLoadMemberships.mockResolvedValue([A]);
    const menu = deferred<MenuItem[]>();
    mockFetchMenu.mockImplementation(() => menu.promise);
    const { props } = await renderConfirm('e2e-center');

    // Loading: "Finding your center…" (spinner with that label); Back works meanwhile.
    expect(oneElement(FINDING)).toBe(true);
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    // The menu is read for the matched center before the screen shows.
    await waitFor(() => expect(mockFetchMenu).toHaveBeenCalledWith(CENTER_A));
    expect(mockFetchActiveVisit).toHaveBeenCalledWith(CENTER_A);
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    expect(oneElement(FINDING)).toBe(true);

    menu.resolve(MENU(CENTER_A));
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    expect(oneElement(FINDING)).toBe(false);

    expect(screen.getByText(CHECK_IN_AT)).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(oneElement(LEFT(10, 'E2E Center'))).toBe(true);
    expect(screen.getByText('Active')).toBeOnTheScreen();
    expect(screen.getByText(PRICE_LINE)).toBeOnTheScreen();
    expect(screen.getByTestId('confirm-price-line')).toHaveTextContent(PRICE_LINE, { exact: true });
    expect(screen.getByTestId('confirm-price-line').props.accessibilityLabel).toBe(PRICE_LABEL);
    expect(screen.getByRole('button', { name: SCAN_AGAIN_SECONDARY })).toBeOnTheScreen();
    expect(renderedText()).not.toMatch(/different center/);
    expect(renderedText()).not.toMatch(/\bfree\b|shake credit|uses 1 credit/i);

    // Continue → Order with the matched membership and the prefetched menu; no further menu read.
    await fireEvent.press(screen.getByRole('button', { name: CONTINUE }));
    expect(props.onContinue).toHaveBeenCalledTimes(1);
    expect(props.onContinue).toHaveBeenCalledWith(
      expect.objectContaining({
        membership: expect.objectContaining({ center_id: CENTER_A, membership_id: A.membership_id }),
        menu: MENU(CENTER_A),
      }),
    );
    expect(mockFetchMenu).toHaveBeenCalledTimes(1);
    // Every read was for the matched center only.
    for (const [id] of mockFetchMenu.mock.calls) expect(id).toBe(CENTER_A);
    for (const [id] of mockFetchActiveVisit.mock.calls) expect(id).toBe(CENTER_A);

    // "Not this center? Scan again" → scanner.
    await fireEvent.press(screen.getByRole('button', { name: SCAN_AGAIN_SECONDARY }));
    expect(props.onScanAgain).toHaveBeenCalledTimes(1);
    expect(props.onActiveVisit).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();

    // Back while loading also works (a fresh render whose reads never answer).
    await screen.unmount();
    mockLoadMemberships.mockImplementation(() => new Promise(() => undefined));
    const slow = await renderConfirm('e2e-center');
    expect(oneElement(FINDING)).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(slow.props.onClose).toHaveBeenCalledTimes(1);
  });

  it('different-center line, no other balance, Back keeps selection', async () => {
    // Wallet shows E2E Center (stored choice); the member scans E2E Center B (UX-AC-5).
    mockStore.set(KEY, CENTER_A);
    const { props } = await renderConfirm('e2e-center-b');

    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(await screen.findByText(DIFFERENT('E2E Center'))).toBeOnTheScreen();
    expect(oneElement(LEFT(5, 'E2E Center B'))).toBe(true);
    expect(screen.getByText('Active')).toBeOnTheScreen();
    expect(screen.getByText(PRICE_LINE)).toBeOnTheScreen();
    expect(screen.getByTestId('confirm-price-line')).toHaveTextContent(PRICE_LINE, { exact: true });
    expect(screen.getByTestId('confirm-price-line').props.accessibilityLabel).toBe(PRICE_LABEL);
    // No E2E Center balance anywhere (the wallet's center is named only in the info line).
    const text = renderedText();
    expect(text).not.toMatch(/\b10\b/);
    expect(text).not.toMatch(/left at E2E Center(?! B)/);
    // Reads only for the scanned center.
    expect(mockFetchMenu.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining([CENTER_B]));
    for (const [id] of mockFetchMenu.mock.calls) expect(id).toBe(CENTER_B);
    for (const [id] of mockFetchActiveVisit.mock.calls) expect(id).toBe(CENTER_B);

    // Back → wallet; the selected center is not changed (select() only after an accepted order, B6).
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onContinue).not.toHaveBeenCalled();
    expect(mockSetItem).not.toHaveBeenCalled();
    expect(mockStore.get(KEY)).toBe(CENTER_A);

    // Scanning the center the wallet already shows → no info line.
    await screen.unmount();
    await renderConfirm('e2e-center');
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(renderedText()).not.toMatch(/different center/);
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('paused / 0 → blocked, no menu, 0 member-checkin calls', async () => {
    const checks: Array<{ rows: MyMembership[]; h1: string; body: string }> = [
      {
        rows: [{ ...A, status: 'paused', balance: 3 }, B],
        h1: 'Paused at E2E Center',
        body: "Your membership at E2E Center is paused, so you can't order here right now. Your credits are kept. Please speak to the center admin.",
      },
      {
        rows: [{ ...A, balance: 0 }, B],
        h1: 'No credits left at E2E Center',
        body: 'You have 0 shakes left at E2E Center. Ask the center admin to add your plan. Tea is served only with a shake order.',
      },
    ];
    for (const c of checks) {
      jest.clearAllMocks();
      mockLoadMemberships.mockResolvedValue(c.rows);
      const { props } = await renderConfirm('e2e-center');

      expect(await screen.findByRole('header', { name: c.h1 })).toBeOnTheScreen();
      expect(screen.getByText(c.body)).toBeOnTheScreen();
      // UX-AC-17: the h1 is the check-in errorCopy string for that code.
      expect(c.h1).toBe(
        errorCopy(c.rows[0]!.status === 'paused' ? 'membership_paused' : 'no_credits', {
          surface: 'checkin',
          center: 'E2E Center',
        }),
      );
      // No confirm, no menu, no Order.
      expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
      expect(screen.queryByText(CHECK_IN_AT)).toBeNull();
      for (const label of ['Ginger', 'Hot', 'Vanilla']) expect(screen.queryByText(label)).toBeNull();
      expect(props.onContinue).not.toHaveBeenCalled();
      // Back to home → wallet; nothing is sent.
      await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(mockInvoke).not.toHaveBeenCalled();
      expect(mockSetItem).not.toHaveBeenCalled();
      await screen.unmount();
    }

    // Paused at E2E Center but active with credits at E2E Center B: B's link → Confirm shows B normally (PRD §13.5).
    jest.clearAllMocks();
    mockLoadMemberships.mockResolvedValue([{ ...A, status: 'paused', balance: 0 }, B]);
    await renderConfirm('e2e-center-b');
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(oneElement(LEFT(5, 'E2E Center B'))).toBe(true);
    expect(renderedText()).not.toMatch(/Paused|No credits|0 shakes/);
  });

  it('active visit → status + notice', async () => {
    mockLoadMemberships.mockResolvedValue([A, B]);
    mockFetchActiveVisit.mockImplementation(async (centerId?: string) => (centerId === CENTER_A ? VISIT_A : null));
    const { props } = await renderConfirm('e2e-center');

    await waitFor(() => expect(props.onActiveVisit).toHaveBeenCalledTimes(1));
    expect(mockFetchActiveVisit).toHaveBeenCalledWith(CENTER_A);
    expect(props.onActiveVisit).toHaveBeenCalledWith(
      expect.objectContaining({
        visit: expect.objectContaining({ visit_id: VISIT_A.visit_id, token_no: 12 }),
        notice: "You're already checked in at E2E Center, token 012.",
      }),
    );
    // §7d notice copy is the check-in errorCopy string (UX-AC-17).
    expect(errorCopy('active_visit_exists', { surface: 'checkin', center: 'E2E Center', token: '012' })).toBe(
      "You're already checked in at E2E Center, token 012.",
    );
    // No confirm and no Order for that center.
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    expect(props.onContinue).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('slug not in memberships → §7c′ no name, 0 requests', async () => {
    // (a) another center / unknown slug / a center D-40 hides: no membership row has this slug.
    // (b) a 03-shape membership row without `center_slug` (D-11) never matches a scanned slug.
    // (c) no scanned slug at all and a row without `center_slug`: undefined never equals undefined.
    const cases: Array<{ slug: string | undefined; rows: MyMembership[] }> = [
      { slug: 'e2e-center-z', rows: [A, B] },
      { slug: 'e2e-center-c', rows: [A, C_NO_SLUG] },
      { slug: undefined, rows: [C_NO_SLUG] },
    ];
    for (const c of cases) {
      jest.clearAllMocks();
      mockLoadMemberships.mockResolvedValue(c.rows);
      const { props } = await renderConfirm(c.slug);

      expect(await screen.findByRole('header', { name: NOT_YOURS_H1 })).toBeOnTheScreen();
      expect(screen.getByText(NOT_YOURS_BODY)).toBeOnTheScreen();
      // No center name at all (not the scanned one, which is unknown, nor any of the member's own centers).
      expect(renderedText()).not.toMatch(/E2E Center/);
      expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();

      // No further read and no request: only the memberships read happened.
      expect(mockLoadMemberships).toHaveBeenCalled();
      expect(mockFetchActiveVisit).not.toHaveBeenCalled();
      expect(mockFetchMenu).not.toHaveBeenCalled();
      expect(mockInvoke).not.toHaveBeenCalled();

      await fireEvent.press(screen.getByRole('button', { name: 'Scan again' }));
      expect(props.onScanAgain).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(props.onContinue).not.toHaveBeenCalled();
      expect(props.onActiveVisit).not.toHaveBeenCalled();
      await screen.unmount();
    }
  });

  it('offline / error', async () => {
    // Offline at open: offline card with Try again; no center shown; nothing decided.
    mockOnline.current = false;
    const { props, view } = await renderConfirm('e2e-center-b');
    expect(await screen.findByText(OFFLINE)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: TRY_AGAIN })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
    expect(renderedText()).not.toMatch(/shakes? left/);

    // Reconnect: read again by itself with the same slug (no rescan, no tap) → Confirm for E2E Center B.
    mockOnline.current = true;
    await view.rerender(<ConfirmCenterScreen {...props} />);
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(screen.queryByText(OFFLINE)).toBeNull();
    expect(props.onScanAgain).not.toHaveBeenCalled();
    await screen.unmount();

    // Read error while online ("!" glyph separate from the text): Try again reads again for the same slug.
    jest.clearAllMocks();
    mockLoadMemberships.mockRejectedValueOnce(new Error('memberships_unavailable')).mockResolvedValue([A, B]);
    const err = await renderConfirm('e2e-center-b');
    expect(await screen.findByText(LOAD_ERROR)).toBeOnTheScreen();
    expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: BACK_HOME })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    expect(mockLoadMemberships).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: TRY_AGAIN }));
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    expect(mockLoadMemberships).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('header', { name: 'E2E Center B' })).toBeOnTheScreen();
    expect(err.props.onScanAgain).not.toHaveBeenCalled();
    await screen.unmount();

    // A failed menu read is a load error too (never a Confirm without its menu); Back to home → wallet.
    jest.clearAllMocks();
    mockFetchMenu.mockRejectedValue(new Error('menu_unavailable'));
    const menuErr = await renderConfirm('e2e-center');
    expect(await screen.findByText(LOAD_ERROR)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: BACK_HOME }));
    expect(menuErr.props.onClose).toHaveBeenCalledTimes(1);

    // A failed active-visit read is a load error too (never read as "no active visit").
    await screen.unmount();
    jest.clearAllMocks();
    mockFetchMenu.mockImplementation(async (centerId: string) => MENU(centerId));
    mockFetchActiveVisit.mockRejectedValue(new Error('visit_unavailable'));
    const visitErr = await renderConfirm('e2e-center');
    expect(await screen.findByText(LOAD_ERROR)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: CONTINUE })).toBeNull();
    expect(visitErr.props.onContinue).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass (spec UX §0 "Accessibility mechanics for B9" items 1–5, §4 States; UX-AC-22, 23, 24).
// Additions only: no case, helper or mock line above is changed.
// Contract (tester, B9):
//   - Targets: "Continue" and the error/offline card "Try again" minHeight 52; "Not this center? Scan again",
//     "Back to home", header "Back" ≥ 48.
//   - "Finding your center…": one accessible element labelled with the text, spinner hidden (or grouped in it).
//   - Focus targets (§0 9.5): the loading text while loading; the center name (header) on success; the error message
//     or the offline text when that card replaces the content: focus once, nothing announced (no announcement call,
//     no live region); "!" and "i" glyphs hidden. The different-center info line is announced politely, no focus.
//   - 320 dp × 200 %: every state in the ScrollView, nothing absolutely positioned, Continue in the scroll flow.
// ---------------------------------------------------------------------------------------------
import { act as b9Act } from '@testing-library/react-native';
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

describe('ConfirmCenterScreen — accessibility (B9)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
  });
  const b9Wait = async (ms: number) => {
    await b9Act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  };

  it('targets: Continue and card "Try again" minHeight 52; Scan again, Back to home, Back ≥ 48 (§0 9.1)', async () => {
    await renderConfirm('e2e-center');
    const cont = await screen.findByRole('button', { name: CONTINUE });
    expect(b9MinHeight(cont)).toBeGreaterThanOrEqual(52);
    expect(b9MinHeight(screen.getByRole('button', { name: SCAN_AGAIN_SECONDARY }))).toBeGreaterThanOrEqual(48);
    expect(b9MinHeight(screen.getByRole('button', { name: 'Back' }))).toBeGreaterThanOrEqual(48);
    await screen.unmount();

    mockLoadMemberships.mockRejectedValueOnce(new Error('memberships_unavailable'));
    await renderConfirm('e2e-center');
    expect(await screen.findByText(LOAD_ERROR)).toBeOnTheScreen();
    expect(b9MinHeight(screen.getByRole('button', { name: TRY_AGAIN }))).toBeGreaterThanOrEqual(52);
    expect(b9MinHeight(screen.getByRole('button', { name: BACK_HOME }))).toBeGreaterThanOrEqual(48);
    await screen.unmount();

    mockOnline.current = false;
    await renderConfirm('e2e-center');
    expect(await screen.findByText(OFFLINE)).toBeOnTheScreen();
    expect(b9MinHeight(screen.getByRole('button', { name: TRY_AGAIN }))).toBeGreaterThanOrEqual(52);
  });

  it('spinner with text = one accessible element labelled with the text, ActivityIndicator hidden: "Finding your center…" (§0 9.3)', async () => {
    const memberships = deferred<MyMembership[]>();
    mockLoadMemberships.mockImplementationOnce(() => memberships.promise);
    await renderConfirm('e2e-center');
    expect(screen.queryAllByText(FINDING).length + screen.queryAllByLabelText(FINDING).length).toBeGreaterThan(0);
    expect(b9Spinners().length).toBeGreaterThan(0);
    expect(b9Exposures(FINDING)).toBe(1);
    b9SpinnersQuiet();
    memberships.resolve([A, B]);
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
  });

  it('focus targets per screen: loading text, then the center name (header) once (UX-AC-24, §0 9.5)', async () => {
    const memberships = deferred<MyMembership[]>();
    mockLoadMemberships.mockImplementationOnce(() => memberships.promise);
    await renderConfirm('e2e-center');
    await b9Wait(600);
    expect(a11y.focused().filter((t) => t.includes(FINDING))).toHaveLength(1);
    memberships.resolve([A, B]);
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    await b9Wait(600);
    expect(screen.getByRole('header', { name: 'E2E Center' })).toBeOnTheScreen();
    expect(a11y.focused().filter((t) => t === 'E2E Center')).toHaveLength(1);
  });

  it('focus or announce, never both: §4 error card → focus once on "We couldn\'t load this center.", not announced; "!" hidden (§0 9.4)', async () => {
    mockLoadMemberships.mockRejectedValueOnce(new Error('memberships_unavailable'));
    await renderConfirm('e2e-center');
    expect(await screen.findByText(LOAD_ERROR)).toBeOnTheScreen();
    await b9Wait(600);
    expect(a11y.focused().filter((t) => t.includes(LOAD_ERROR))).toHaveLength(1);
    const { calls, live } = b9AnnouncedOrLive(LOAD_ERROR, a11y.announced());
    expect(calls).toBe(0);
    expect(live).toBe(false);
    b9GlyphsHidden();
  });

  it('focus or announce, never both: §4 offline card → focus once on the offline text, not announced (§0 9.4)', async () => {
    mockOnline.current = false;
    await renderConfirm('e2e-center');
    expect(await screen.findByText(OFFLINE)).toBeOnTheScreen();
    await b9Wait(600);
    expect(a11y.focused().filter((t) => t.includes(OFFLINE))).toHaveLength(1);
    const { calls, live } = b9AnnouncedOrLive(OFFLINE, a11y.announced());
    expect(calls).toBe(0);
    expect(live).toBe(false);
  });

  it('focus or announce, never both: different-center line announced politely, focus stays on the center name; "i" hidden (§0 9.4)', async () => {
    mockStore.set(KEY, CENTER_A);
    await renderConfirm('e2e-center-b');
    expect(await screen.findByText(DIFFERENT('E2E Center'))).toBeOnTheScreen();
    await b9Wait(600);
    const { calls, live } = b9AnnouncedOrLive(DIFFERENT('E2E Center'), a11y.announced());
    expect(calls + (live ? 1 : 0)).toBe(1);
    expect(a11y.focused().filter((t) => t.includes(DIFFERENT('E2E Center')))).toHaveLength(0);
    expect(a11y.focused().filter((t) => t === 'E2E Center B')).toHaveLength(1);
    b9GlyphsHidden();
  });

  it('320 dp × 200 %: loading, success, error and offline in a ScrollView, no fixed bottom bar, Continue in the scroll flow (UX-AC-23)', async () => {
    b9SmallLargeFont();
    const memberships = deferred<MyMembership[]>();
    mockLoadMemberships.mockImplementationOnce(() => memberships.promise);
    await renderConfirm('e2e-center');
    expect(b9TextEntries(FINDING).every(b9InScroll) && b9TextEntries(FINDING).length > 0).toBe(true);
    memberships.resolve([A, B]);
    expect(await screen.findByRole('button', { name: CONTINUE })).toBeOnTheScreen();
    for (const text of ['E2E Center', CONTINUE, SCAN_AGAIN_SECONDARY, PRICE_LINE]) {
      const entry = b9TextEntries(text)[0];
      expect(entry).toBeDefined();
      expect(b9InScroll(entry!)).toBe(true);
    }
    b9NoFixedBar();
    await screen.unmount();

    mockLoadMemberships.mockRejectedValueOnce(new Error('memberships_unavailable'));
    await renderConfirm('e2e-center');
    expect(await screen.findByText(LOAD_ERROR)).toBeOnTheScreen();
    for (const text of [LOAD_ERROR, TRY_AGAIN, BACK_HOME]) expect(b9InScroll(b9TextEntries(text)[0]!)).toBe(true);
    b9NoFixedBar();
    await screen.unmount();

    mockOnline.current = false;
    await renderConfirm('e2e-center');
    expect(await screen.findByText(OFFLINE)).toBeOnTheScreen();
    for (const text of [OFFLINE, TRY_AGAIN]) expect(b9InScroll(b9TextEntries(text)[0]!)).toBe(true);
    b9NoFixedBar();
  });
});

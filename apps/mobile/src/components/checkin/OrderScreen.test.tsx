// 04 B6 — Order + submit + recovery (UX §5, §6, §7 at submit, §11; AC-23 part, AC-24, AC-26; UX-AC-6/7/8/9/10/14/17).
// Contract (tester, B6):
//   - `OrderScreen({ userId, membership, memberships, menu, scannedAt?, onBack, onClose, onScanAgain })`:
//       membership  = the scanned center's `my_memberships` row from Confirm (name, slug, balance);
//       memberships = every own row Confirm read (the wallet's `useMemberCenter(userId, memberships)` needs them);
//       menu        = Confirm's prefetched `menu_items` rows (tea_flavor / tea_temperature / shake);
//       scannedAt   = `Date.now()` when the center link was decoded (UX §0 timing; the route records it);
//       onBack      = header "Back" → Confirm; onClose = "Cancel" / "Back to home" → wallet;
//       onScanAgain = §7 "Scan again".
//   - `app/checkin/[slug].tsx`: Confirm's "Continue" shows Order for that center (B5 verifier finding 1); Order's
//     "Back" shows Confirm again; the route records the scan time when it opens (≈ decode, the scanner replaces itself
//     with this route) and passes it as `scannedAt`.
//   - Layout/copy (§5, §12 exact): eyebrow "YOUR ORDER AT <CENTER>", h1 (header) "Choose your tea and shake";
//     radiogroups "Tea flavor" (tiles = active flavors + "Surprise me", label "Surprise me, we pick a tea flavor for
//     you", sub-text "We pick a flavor for you"), "Tea temperature", "Shake" (heading "Shake", 09 C3); each
//     tile `accessibilityRole="radio"` with `accessibilityState.checked`; nothing preselected except a 1-item group;
//     summary (09 C4–C6) "<tea> · <temp>" ("Surprise me · <temp>"; testID `order-summary-tea`), "<shake>" (testID
//     `order-summary-shake`), price line "Tea + Shake Combo - 1 Credit" (complete choice only; testID
//     `order-price-line`, TalkBack label "Tea and shake combo, 1 credit"),
//     "1 credit will be used at <center>.", "Shakes left after: <balance − 1>"; incomplete → "Choose a tea and a
//     shake to see the total."; primary "Place order"; text "Cancel". Empty tea or shake menu → "<center> hasn't set
//     up its drink menu yet. Please ask at the counter." and no "Place order".
//   - Place order with a group empty → no request; "! Choose a tea flavor." / "! Choose a shake." and focus to the
//     Tea group. Offline → "Place order" disabled + "Connect to the internet to place your order.", no request.
//   - Submit through `lib/checkin` `createCheckInAttempt()` (the `member-checkin` double below is
//     `supabase.functions.invoke`): payload `{ centerSlug, teaFlavorId (null with Surprise), surprise, temperatureId,
//     shakeId, iceId (10, AC-21: the chosen ice item, or null when the centre offers no ice; always sent),
//     scanToSubmitMs = normalizeScanToSubmitMs(Date.now() − scannedAt) }` (scanToSubmitMs omitted when null). `submit` is
//     called inside try/await (uuid.v4 can throw synchronously: then nothing was sent, the screen is not left busy).
//     Busy: "Placing order…", every choice and "Back" disabled; a double tap sends one request.
//   - Outcomes: accepted → `useMemberCenter(...).select(centerId)` once, then
//       `router.replace({ pathname: '/visit', params: { centerId } })` (Back from status → wallet, never Order);
//     no answer → alert "! We couldn't confirm your order. Your credit is only used if the order went through. Try
//       again to check." + "Try again" (`retry()`: same key + payload) + "Change order" (`reset()`, choices unlocked,
//       the next Place order makes a new key); choices stay locked while the alert shows;
//     `active_visit_exists` → `router.replace({ pathname: '/visit', params: { centerId, notice } })` with notice
//       "You're already checked in at <center>, token <012>." (§7d);
//     `membership_paused` / `no_credits` / `not_member` / `center_inactive` / `center_not_found` → `CheckInBlocked`
//       §7a/b/c/e/f in place (centerName from the response, else the membership row);
//     `shake_required` / `invalid_order` / `menu_item_unavailable` / `idempotency_conflict` / `rate_limited` /
//       `invalid_request` → stay on Order with the §5/§6/§11 copy; `menu_item_unavailable` re-reads the menu
//       (`fetchMenu(center_id)`), items still on it stay selected; the next press uses a new key;
//     `unauthorized` / `pin_change_required` → 02 R9: `signOutLocal()` then `router.replace('/')` (the home route
//       shows "Your access changed. Please sign in again." for a sign-out it did not start).
//   - `select()` from Order reaches the wallet's mounted `useMemberCenter` instance (Back from status shows the
//     scanned center, UX-AC-8), proven in the route case below.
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
jest.mock('../../lib/auth', () => ({ signOutLocal: jest.fn(async () => undefined) }));
jest.mock('../../lib/supabase', () => ({
  supabase: {
    from: jest.fn(() => {
      throw new Error('Order reads through lib modules only');
    }),
    rpc: jest.fn(),
    functions: { invoke: jest.fn() },
    auth: {
      getSession: jest.fn(async () => ({
        data: { session: { user: { id: '00000000-0000-4000-8000-000000000001' } } },
        error: null,
      })),
      onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
    },
  },
  SUPABASE_URL: 'http://fake.test',
  SUPABASE_ANON_KEY: 'anon',
}));
const mockOnline = { current: true };
jest.mock('../../lib/useOnline', () => ({ useOnline: jest.fn(() => mockOnline.current) }));
// The real hook, with `select` observed (the route case relies on the real storage write and instance sync).
const mockSelect = jest.fn();
jest.mock('../../lib/useMemberCenter', () => {
  const actual = jest.requireActual('../../lib/useMemberCenter');
  return {
    ...actual,
    useMemberCenter: jest.fn((userId: string, memberships: unknown) => {
      const real = actual.useMemberCenter(userId, memberships);
      return {
        ...real,
        select: (centerId: string) => {
          mockSelect(centerId);
          return real.select(centerId);
        },
      };
    }),
  };
});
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
    useFocusEffect: jest.fn(),
    useNavigation: jest.fn(() => ({ addListener: jest.fn(() => jest.fn()), setOptions: jest.fn() })),
    router: nav,
  };
});

import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react-native';
import { errorCopy } from '@wp/domain';
import { uuid } from 'expo';
import { router } from 'expo-router';
import type { ComponentProps } from 'react';
import * as ReactNative from 'react-native';
import { AccessibilityInfo } from 'react-native';
import CheckInSlug from '../../app/checkin/[slug]';
import { signOutLocal } from '../../lib/auth';
import { fetchMenu } from '../../lib/menu';
import { secureStorage } from '../../lib/secureStorage';
import { supabase, type CheckInOk, type MenuItem, type MyMembership } from '../../lib/supabase';
import { useMemberCenter } from '../../lib/useMemberCenter';
import { fetchActiveVisit } from '../../lib/visits';
import { loadMemberships } from '../../lib/wallet';
import { OrderScreen } from './OrderScreen';

type Props = ComponentProps<typeof OrderScreen>;

const mockInvoke = jest.mocked(supabase.functions.invoke) as unknown as jest.Mock;
const mockRpc = jest.mocked(supabase.rpc);
const mockFrom = jest.mocked(supabase.from);
const mockFetchMenu = jest.mocked(fetchMenu);
const mockFetchActiveVisit = jest.mocked(fetchActiveVisit);
const mockLoadMemberships = jest.mocked(loadMemberships);
const mockSignOut = jest.mocked(signOutLocal);
const mockUseMemberCenter = jest.mocked(useMemberCenter);
const mockSetItem = jest.mocked(secureStorage.setItem);
const nav = router as unknown as {
  push: jest.Mock;
  replace: jest.Mock;
  navigate: jest.Mock;
  back: jest.Mock;
};

const USER = '00000000-0000-4000-8000-000000000001';
const KEY = `wp_member_center:${USER}`;
const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CENTER_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const VISIT_ID = '22222222-0000-4000-8000-000000000001';

const A: MyMembership = {
  membership_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  center_location: null,
  status: 'active',
  balance: 3,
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

const id = (n: number) => `33333333-0000-4000-8000-${String(n).padStart(12, '0')}`;
const GINGER = id(1);
const MINT = id(2);
const HOT = id(3);
const WARM = id(4);
const VANILLA = id(5);
const MANGO = id(6);
const ITEM: Record<string, MenuItem> = {
  ginger: { id: GINGER, kind: 'tea_flavor', code: 'ginger', label: 'Ginger' },
  mint: { id: MINT, kind: 'tea_flavor', code: 'mint', label: 'Mint' },
  hot: { id: HOT, kind: 'tea_temperature', code: 'hot', label: 'Hot' },
  warm: { id: WARM, kind: 'tea_temperature', code: 'warm', label: 'Warm' },
  vanilla: { id: VANILLA, kind: 'shake', code: 'vanilla', label: 'Vanilla' },
  mango: { id: MANGO, kind: 'shake', code: 'mango', label: 'Mango' },
};
const FULL_MENU: MenuItem[] = [ITEM.ginger!, ITEM.mint!, ITEM.hot!, ITEM.warm!, ITEM.vanilla!, ITEM.mango!];

// §5 / §6 / §12 copy (exact).
const H1 = 'Choose your tea and shake';
const EYEBROW = (center: string) => `YOUR ORDER AT ${center.toUpperCase()}`;
const PLACE = 'Place order';
const PLACING = 'Placing order…';
const CANCEL = 'Cancel';
const SURPRISE_LABEL = 'Surprise me, we pick a tea flavor for you';
const SURPRISE_SUB = 'We pick a flavor for you';
const SHAKE_HEADING = 'Shake';
const NEED_TEA = 'Choose a tea flavor.';
const NEED_SHAKE = 'Choose a shake.';
const NEED_BOTH = 'Choose a tea and a shake to see the total.';
const WILL_USE = (center: string) => `1 credit will be used at ${center}.`;
const PRICE_LINE = 'Tea + Shake Combo - 1 Credit';
const PRICE_LABEL = 'Tea and shake combo, 1 credit';
// 09: summary lines are matched by testID with exact text (a bare "Vanilla" would also match the shake tile).
const summaryTea = () => screen.getByTestId('order-summary-tea');
const summaryShake = () => screen.getByTestId('order-summary-shake');
const expectPriceLine = () => {
  const line = screen.getByTestId('order-price-line');
  expect(line).toHaveTextContent(PRICE_LINE, { exact: true });
  expect(line.props.accessibilityLabel).toBe(PRICE_LABEL);
};
const LEFT_AFTER = (n: number) => `Shakes left after: ${n}`;
const NO_MENU = (center: string) => `${center} hasn't set up its drink menu yet. Please ask at the counter.`;
const OFFLINE_REASON = 'Connect to the internet to place your order.';
const NETWORK =
  "We couldn't confirm your order. Your credit is only used if the order went through. Try again to check.";
const TRY_AGAIN = 'Try again';
const CHANGE_ORDER = 'Change order';
const UNAVAILABLE = "That choice isn't available now. Choose another.";
const CONFLICT = 'Your order changed after it was sent. Check your choices and place it again.';
const RATE_LIMITED = 'Too many changes in a short time. Wait a minute and try again.';
const BACK_HOME = 'Back to home';
const SCAN_AGAIN = 'Scan again';

// ---------- member-checkin double (supabase.functions.invoke) ----------
type InvokeAnswer = { data: unknown; error: unknown };
const ok = (body: CheckInOk): InvokeAnswer => ({ data: body, error: null });
const refuse = (status: number, body: Record<string, unknown>): InvokeAnswer => ({
  data: null,
  error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status, json: async () => body } },
});
const noAnswer = (): InvokeAnswer => ({
  data: null,
  error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function' },
});

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
// Every pending answer is settled after each test, so no 15 s timer outlives it.
const pending: Array<Deferred<InvokeAnswer>> = [];
const answerLater = (): Deferred<InvokeAnswer> => {
  const d = deferred<InvokeAnswer>();
  pending.push(d);
  mockInvoke.mockImplementationOnce(() => d.promise);
  return d;
};
const answerNext = (a: InvokeAnswer) => mockInvoke.mockImplementationOnce(async () => a);

const accepted = (over: Partial<CheckInOk> = {}): CheckInOk => ({
  ok: true,
  visitId: VISIT_ID,
  centerId: CENTER_A,
  centerName: 'E2E Center',
  tokenNo: 12,
  serviceDay: '2026-12-07',
  acceptedAt: '2026-12-07T04:45:00.123+00:00',
  balance: 2,
  tea: { orderId: id(101), state: 'queued', flavorId: GINGER, label: 'Ginger', temperatureLabel: 'Hot', surprise: false },
  shake: { orderId: id(102), state: 'locked', shakeId: VANILLA, label: 'Vanilla' },
  ...over,
});

type SentBody = {
  idempotencyKey: string;
  centerSlug: string;
  teaFlavorId: string | null;
  surprise: boolean;
  temperatureId: string;
  shakeId: string;
  iceId?: string | null;
  scanToSubmitMs?: number;
};
const sent = (i: number): SentBody => {
  const call = mockInvoke.mock.calls[i] as [string, { body: SentBody }] | undefined;
  if (!call) throw new Error(`no member-checkin call #${i}`);
  expect(call[0]).toBe('member-checkin');
  return call[1].body;
};
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---------- render helpers ----------
type HostNode = { props: Record<string, unknown>; children: Array<HostNode | string> };
const renderedText = (): string => {
  const out: string[] = [];
  const walk = (n: HostNode | string | null) => {
    if (n === null) return;
    if (typeof n === 'string') return void out.push(n);
    for (const k of ['accessibilityLabel', 'accessibilityHint', 'aria-label']) {
      if (typeof n.props[k] === 'string') out.push(n.props[k] as string);
    }
    for (const c of n.children ?? []) walk(c);
  };
  const root = screen.toJSON() as unknown as HostNode | HostNode[] | null;
  for (const n of Array.isArray(root) ? root : [root]) walk(n);
  return out.join('\n');
};
/** `text` rendered (all on one line of the tree, so a summary line split over nested Text still counts). */
const shows = (text: string): boolean => renderedText().includes(text) || screen.queryAllByText(text, { exact: true }).length > 0;

const teaGroup = () => screen.getByRole('radiogroup', { name: 'Tea flavor' });
const tempGroup = () => screen.getByRole('radiogroup', { name: 'Tea temperature' });
const shakeGroup = () => screen.getByRole('radiogroup', { name: 'Shake' });
const pick = async (group: () => ReturnType<typeof teaGroup>, name: string) =>
  fireEvent.press(within(group()).getByRole('radio', { name }));
const placeButton = () => screen.getByRole('button', { name: PLACE });
const press = async (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const chooseAll = async (tea = 'Ginger', temp = 'Hot', shake = 'Vanilla') => {
  await pick(teaGroup, tea);
  await pick(tempGroup, temp);
  await pick(shakeGroup, shake);
};

let sendEvent: jest.SpyInstance;
let setFocus: jest.SpyInstance;
/** A focus move landed on the Tea group (its radiogroup, its heading or its error line). */
const focusedOnTea = () =>
  [...sendEvent.mock.calls.filter(([, type]) => type === 'focus').map(([node]) => node), ...setFocus.mock.calls.map(([n]) => n)]
    .map((node) => {
      const props = (node as { props?: Record<string, unknown> } | null)?.props ?? {};
      const label = typeof props.accessibilityLabel === 'string' ? props.accessibilityLabel : '';
      const children = typeof props.children === 'string' ? props.children : '';
      return [label, children];
    })
    .some((pair) => pair.some((s) => /^(Tea flavor|Tea|Choose a tea flavor\.)$/.test(s)));

const renderOrder = async (over: Partial<Props> = {}) => {
  const props = {
    userId: USER,
    membership: A,
    memberships: [A, B],
    menu: FULL_MENU,
    scannedAt: Date.now() - 4321,
    onBack: jest.fn(),
    onClose: jest.fn(),
    onScanAgain: jest.fn(),
    ...over,
  } as unknown as Props;
  const view = await render(<OrderScreen {...props} />);
  await screen.findByRole('header', { name: H1 });
  return { props, view };
};

// Cold-worker warm-up (B5 verifier finding 2): resolve react-native's lazy ScrollView/ActivityIndicator getters (and
// load the screen modules above) outside any test's 5 s budget.
beforeAll(() => {
  void ReactNative.ScrollView;
  void ReactNative.ActivityIndicator;
  void ReactNative.RefreshControl;
}, 30_000);

beforeEach(() => {
  jest.clearAllMocks();
  mockInvoke.mockReset();
  mockStore.clear();
  mockOnline.current = true;
  mockParams.current = {};
  mockLoadMemberships.mockResolvedValue([A, B]);
  mockFetchActiveVisit.mockResolvedValue(null);
  mockFetchMenu.mockImplementation(async () => FULL_MENU);
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  setFocus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const d of pending.splice(0)) d.resolve(noAnswer());
  await act(async () => undefined);
  sendEvent.mockRestore();
  setFocus.mockRestore();
  jest.restoreAllMocks();
  // Order never reads a table directly and never calls an RPC (submit is the Edge Function only).
  expect(mockRpc).not.toHaveBeenCalled();
  expect(mockFrom).not.toHaveBeenCalled();
});

describe('OrderScreen (UX §5, §6)', () => {
  it('empty groups → 0 requests, both errors, focus Tea', async () => {
    const { props } = await renderOrder();

    // Layout (§5, exact copy).
    expect(screen.getByText(EYEBROW('E2E Center'))).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: H1 })).toBeOnTheScreen();
    expect(teaGroup()).toBeOnTheScreen();
    expect(tempGroup()).toBeOnTheScreen();
    expect(shakeGroup()).toBeOnTheScreen();
    expect(screen.getByText(SHAKE_HEADING)).toBeOnTheScreen();
    // 09 UX-AC-4: the visible heading is plain "Shake"; no "uses 1 credit"; price line only for a complete choice.
    expect(renderedText()).not.toMatch(/uses 1 credit/);
    expect(screen.queryByTestId('order-price-line', { includeHiddenElements: true })).toBeNull();
    expect(within(teaGroup()).getByRole('radio', { name: SURPRISE_LABEL })).toBeOnTheScreen();
    expect(screen.getByText(SURPRISE_SUB)).toBeOnTheScreen();
    // Nothing preselected (two options in every group).
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeChecked();
    expect(screen.queryByText(NEED_TEA)).toBeNull();
    expect(screen.queryByText(NEED_SHAKE)).toBeNull();

    // Place order is enabled (03 rule) and, with nothing chosen, sends nothing.
    expect(placeButton()).not.toBeDisabled();
    sendEvent.mockClear();
    setFocus.mockClear();
    await press(PLACE);
    expect(await screen.findByText(NEED_TEA)).toBeOnTheScreen();
    expect(screen.getByText(NEED_SHAKE)).toBeOnTheScreen();
    expect(shows(NEED_BOTH)).toBe(true);
    // "!" error glyph (hidden from TalkBack) with each error line.
    expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(2);
    // Each error sits under its own group: tea error before the temperature group, shake error after the shake heading.
    const text = renderedText();
    expect(text.indexOf(NEED_TEA)).toBeGreaterThan(text.indexOf('Tea flavor'));
    expect(text.indexOf(NEED_TEA)).toBeLessThan(text.indexOf('Tea temperature'));
    expect(text.indexOf(NEED_SHAKE)).toBeGreaterThan(text.indexOf(SHAKE_HEADING));
    await waitFor(() => expect(focusedOnTea()).toBe(true));
    expect(mockInvoke).not.toHaveBeenCalled();

    // Tea + shake chosen but no temperature (two options, none preselected): still nothing is sent.
    await pick(teaGroup, 'Ginger');
    await pick(shakeGroup, 'Vanilla');
    await press(PLACE);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(screen.queryByText(NEED_TEA)).toBeNull();
    expect(screen.queryByText(NEED_SHAKE)).toBeNull();

    // Complete → exactly one request.
    answerLater();
    await pick(tempGroup, 'Hot');
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));

    // Header Back → Confirm; Cancel → wallet (fresh render, idle).
    await screen.unmount();
    const idle = await renderOrder();
    await press(CANCEL);
    expect(idle.props.onClose).toHaveBeenCalledTimes(1);
    await press('Back');
    expect(idle.props.onBack).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('no tea-only path', async () => {
    // (a) Tea + temperature, no shake → nothing sent, only the shake error.
    await renderOrder();
    await pick(teaGroup, 'Ginger');
    await pick(tempGroup, 'Hot');
    await press(PLACE);
    expect(await screen.findByText(NEED_SHAKE)).toBeOnTheScreen();
    expect(screen.queryByText(NEED_TEA)).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
    // A chosen shake cannot be unchosen (radio): pressing it again keeps it checked.
    await pick(shakeGroup, 'Vanilla');
    await pick(shakeGroup, 'Vanilla');
    expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
    // No control offers tea without a shake.
    expect(renderedText()).not.toMatch(/tea only|without (a )?shake|skip (the )?shake/i);
    await screen.unmount();

    // (b) No shake on the menu, (c) no tea flavor on the menu → drink-menu card, no Place order, nothing sent.
    for (const menu of [
      [ITEM.ginger!, ITEM.hot!],
      [ITEM.hot!, ITEM.vanilla!],
    ]) {
      await render(
        <OrderScreen
          {...({ userId: USER, membership: A, memberships: [A, B], menu, scannedAt: Date.now(), onBack: jest.fn(), onClose: jest.fn(), onScanAgain: jest.fn() } as unknown as Props)}
        />,
      );
      expect(await screen.findByText(NO_MENU('E2E Center'))).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: PLACE })).toBeNull();
      expect(mockInvoke).not.toHaveBeenCalled();
      await screen.unmount();
    }
  });

  it('summary incl. Surprise', async () => {
    // Balance 3 at E2E Center (UX-AC-7).
    await renderOrder();
    await chooseAll('Ginger', 'Warm', 'Vanilla');
    for (const [group, name] of [
      [teaGroup, 'Ginger'],
      [tempGroup, 'Warm'],
      [shakeGroup, 'Vanilla'],
    ] as const) {
      expect(within(group()).getByRole('radio', { name })).toBeChecked();
    }
    expect(within(teaGroup()).getByRole('radio', { name: 'Mint' })).not.toBeChecked();
    // Selected tile carries the ✓ glyph (never colour alone).
    expect(screen.getAllByText('✓', { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(3);
    expect(summaryTea()).toHaveTextContent('Ginger · Warm', { exact: true });
    expect(summaryShake()).toHaveTextContent('Vanilla', { exact: true });
    expectPriceLine();
    expect(renderedText()).not.toMatch(/\bfree\b|shake credit|uses 1 credit/i);
    expect(screen.getByText(WILL_USE('E2E Center'))).toBeOnTheScreen();
    const left = screen.getByText(LEFT_AFTER(2));
    // One live line, updated politely as choices change.
    type Up = { props: Record<string, unknown>; parent: Up | null };
    let node: Up | null = left as unknown as Up;
    let live = false;
    for (let i = 0; node && i < 4; i++) {
      if (node.props.accessibilityLiveRegion === 'polite') live = true;
      node = node.parent;
    }
    expect(live).toBe(true);
    expect(shows(NEED_BOTH)).toBe(false);

    // Surprise me replaces the flavor: summary "Surprise me · Warm"; Ginger unchecked.
    await pick(teaGroup, SURPRISE_LABEL);
    expect(within(teaGroup()).getByRole('radio', { name: SURPRISE_LABEL })).toBeChecked();
    expect(within(teaGroup()).getByRole('radio', { name: 'Ginger' })).not.toBeChecked();
    expect(summaryTea()).toHaveTextContent('Surprise me · Warm', { exact: true });
    expect(shows('Ginger · Warm')).toBe(false);

    // The request carries every key explicitly: teaFlavorId null with Surprise (D-48 hash rule).
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    const body = sent(0);
    expect(body).toEqual({
      idempotencyKey: expect.stringMatching(UUID_V4),
      centerSlug: 'e2e-center',
      teaFlavorId: null,
      surprise: true,
      temperatureId: WARM,
      shakeId: VANILLA,
      iceId: null,
      scanToSubmitMs: expect.any(Number),
    });
    expect(Object.prototype.hasOwnProperty.call(body, 'teaFlavorId')).toBe(true);
    await screen.unmount();

    // Balance 1 → "Shakes left after: 0" (plain text). A one-option temperature group is preselected.
    await renderOrder({
      membership: { ...A, balance: 1 },
      menu: [ITEM.ginger!, ITEM.mint!, ITEM.hot!, ITEM.vanilla!, ITEM.mango!],
    });
    expect(within(tempGroup()).getByRole('radio', { name: 'Hot' })).toBeChecked();
    for (const r of within(teaGroup()).getAllByRole('radio')) expect(r).not.toBeChecked();
    for (const r of within(shakeGroup()).getAllByRole('radio')) expect(r).not.toBeChecked();
    await pick(teaGroup, 'Mint');
    await pick(shakeGroup, 'Mango');
    expect(summaryTea()).toHaveTextContent('Mint · Hot', { exact: true });
    expect(summaryShake()).toHaveTextContent('Mango', { exact: true });
    expectPriceLine();
    expect(screen.getByText(LEFT_AFTER(0))).toBeOnTheScreen();
  });

  it('scanToSubmitMs = time since the scan, sent with the order (UX §0, AC-16)', async () => {
    const scannedAt = Date.now() - 4321;
    await renderOrder({ scannedAt });
    await chooseAll();
    answerLater();
    const before = Date.now();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    const after = Date.now();
    const body = sent(0);
    expect(body).toEqual({
      idempotencyKey: expect.stringMatching(UUID_V4),
      centerSlug: 'e2e-center',
      teaFlavorId: GINGER,
      surprise: false,
      temperatureId: HOT,
      shakeId: VANILLA,
      iceId: null,
      scanToSubmitMs: expect.any(Number),
    });
    expect(Number.isInteger(body.scanToSubmitMs)).toBe(true);
    expect(body.scanToSubmitMs!).toBeGreaterThanOrEqual(before - scannedAt);
    expect(body.scanToSubmitMs!).toBeLessThanOrEqual(after - scannedAt);
    await screen.unmount();

    // Out of range (> 1 h since the scan) → not sent (normalizeScanToSubmitMs → null), never a refusal.
    mockInvoke.mockReset();
    await renderOrder({ scannedAt: Date.now() - 3_600_001 - 60_000 });
    await chooseAll();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(Object.prototype.hasOwnProperty.call(sent(0), 'scanToSubmitMs')).toBe(false);
  });

  it('busy, double tap → 1 call', async () => {
    const { props } = await renderOrder();
    await chooseAll();
    const answer = answerLater();
    const button = placeButton();
    await fireEvent.press(button);
    await fireEvent.press(button);
    await fireEvent.press(screen.getByRole('button', { name: new RegExp(`^(${PLACE}|${PLACING})$`) }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));

    // Busy: "Placing order…", every choice and Back disabled; pressing them changes nothing.
    expect(screen.getByText(PLACING)).toBeOnTheScreen();
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    await pick(shakeGroup, 'Mango');
    expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
    expect(within(shakeGroup()).getByRole('radio', { name: 'Mango' })).not.toBeChecked();
    await press('Back');
    expect(props.onBack).not.toHaveBeenCalled();
    // No optimistic order: nothing claims a token before the answer.
    expect(renderedText()).not.toMatch(/token/i);
    expect(nav.replace).not.toHaveBeenCalled();

    // One answer, one navigation.
    answer.resolve(ok(accepted()));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it('offline → Place order disabled with the reason, choices kept, nothing sent', async () => {
    mockOnline.current = false;
    const { view } = await renderOrder();
    await chooseAll();
    expect(screen.getByText(OFFLINE_REASON)).toBeOnTheScreen();
    expect(placeButton()).toBeDisabled();
    await press(PLACE);
    expect(mockInvoke).not.toHaveBeenCalled();
    // Back online: choices kept, Place order works.
    mockOnline.current = true;
    await view.rerender(
      <OrderScreen
        {...({ userId: USER, membership: A, memberships: [A, B], menu: FULL_MENU, scannedAt: Date.now(), onBack: jest.fn(), onClose: jest.fn(), onScanAgain: jest.fn() } as unknown as Props)}
      />,
    );
    await waitFor(() => expect(screen.queryByText(OFFLINE_REASON)).toBeNull());
    expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
  });

  it('no answer → Try again same key → same token', async () => {
    await renderOrder();
    await chooseAll();
    answerNext(noAnswer());
    await press(PLACE);

    // §6 alert under the summary with "!", Try again + Change order; nothing claims an order.
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    expect(errorCopy('error', { surface: 'checkin' })).toBe(NETWORK);
    expect(screen.getByRole('button', { name: TRY_AGAIN })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: CHANGE_ORDER })).toBeOnTheScreen();
    expect(screen.queryByText(PLACING)).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
    expect(mockSelect).not.toHaveBeenCalled();
    const first = sent(0);

    // Choices stay locked while the alert shows.
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled();
    await pick(shakeGroup, 'Mango');
    await pick(teaGroup, 'Mint');
    expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
    expect(within(teaGroup()).getByRole('radio', { name: 'Ginger' })).toBeChecked();

    // Try again → retry(): the same key and the same payload (incl. the same scanToSubmitMs).
    answerNext(ok(accepted()));
    await press(TRY_AGAIN);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(first);

    // Accepted (the replay of the same visit): select that center once, then replace with its status screen.
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledWith(CENTER_A);
    expect(nav.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/visit', params: expect.objectContaining({ centerId: CENTER_A }) }),
    );
    await screen.unmount();

    // uuid.v4 throwing synchronously inside submit (B3 carry-forward): nothing sent, no crash, not left busy; the
    // §6 alert shows, and "Change order" leads to a normal order with one request.
    mockInvoke.mockReset();
    jest.clearAllMocks();
    const v4 = jest.spyOn(uuid, 'v4').mockImplementationOnce(() => {
      throw new Error('uuidv4 unavailable');
    });
    await renderOrder();
    await chooseAll();
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    expect(screen.queryByText(PLACING)).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(v4).toHaveBeenCalledTimes(1);
    await press(CHANGE_ORDER);
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(sent(0).idempotencyKey).toMatch(UUID_V4);
  });

  it('Change order → new key → active_visit_exists → status + notice', async () => {
    await renderOrder();
    await chooseAll('Ginger', 'Hot', 'Vanilla');
    answerNext(noAnswer());
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    const first = sent(0);

    // Change order → reset(): alert gone, choices unlocked; a changed order goes out with a new key.
    await press(CHANGE_ORDER);
    await waitFor(() => expect(screen.queryByText(NETWORK)).toBeNull());
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeDisabled();
    await pick(shakeGroup, 'Mango');
    expect(within(shakeGroup()).getByRole('radio', { name: 'Mango' })).toBeChecked();

    // The lost first request was accepted after all: the new key is answered active_visit_exists (§7d).
    answerNext(refuse(409, { ok: false, code: 'active_visit_exists', visitId: VISIT_ID, tokenNo: 12, centerName: 'E2E Center' }));
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    const second = sent(1);
    expect(second.idempotencyKey).toMatch(UUID_V4);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(second.shakeId).toBe(MANGO);
    expect(first.shakeId).toBe(VANILLA);

    const notice = "You're already checked in at E2E Center, token 012.";
    expect(errorCopy('active_visit_exists', { surface: 'checkin', center: 'E2E Center', token: '012' })).toBe(notice);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(nav.replace).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: '/visit',
        params: expect.objectContaining({ centerId: CENTER_A, notice }),
      }),
    );
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('menu_item_unavailable → error + re-read', async () => {
    await renderOrder();
    await chooseAll('Ginger', 'Hot', 'Vanilla');
    // Vanilla was deactivated meanwhile: the re-read menu no longer has it.
    mockFetchMenu.mockImplementation(async () => [ITEM.ginger!, ITEM.mint!, ITEM.hot!, ITEM.warm!, ITEM.mango!]);
    answerNext(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    await press(PLACE);

    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    expect(errorCopy('menu_item_unavailable', { surface: 'checkin' })).toBe(UNAVAILABLE);
    await waitFor(() => expect(mockFetchMenu).toHaveBeenCalledWith(CENTER_A));
    expect(mockFetchMenu).toHaveBeenCalledTimes(1);
    // Under the summary.
    const text = renderedText();
    expect(text.indexOf(WILL_USE('E2E Center'))).toBeGreaterThan(-1);
    expect(text.indexOf(UNAVAILABLE)).toBeGreaterThan(text.indexOf(WILL_USE('E2E Center')));
    // The inactive item drops out; choices still on the menu stay selected.
    await waitFor(() => expect(within(shakeGroup()).queryByRole('radio', { name: 'Vanilla' })).toBeNull());
    expect(within(teaGroup()).getByRole('radio', { name: 'Ginger' })).toBeChecked();
    expect(within(tempGroup()).getByRole('radio', { name: 'Hot' })).toBeChecked();
    expect(within(shakeGroup()).getByRole('radio', { name: 'Mango' })).not.toBeChecked();
    expect(nav.replace).not.toHaveBeenCalled();

    // A definite answer: the next order goes out with a new key.
    await pick(shakeGroup, 'Mango');
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
    expect(sent(1).shakeId).toBe(MANGO);
  });

  it('refusal codes → §7 / §5 / 02 R9 (`not_member`, `center_inactive`, `center_not_found` → §7c/§7e/§7f, UX-AC-14)', async () => {
    // §7 blocked screens in place (state changed since Confirm).
    const blocked: Array<{
      status: number;
      body: Record<string, unknown>;
      h1: string;
      text: string;
      primary: typeof SCAN_AGAIN | typeof BACK_HOME;
    }> = [
      {
        status: 409,
        body: { ok: false, code: 'membership_paused', centerName: 'E2E Center' },
        h1: 'Paused at E2E Center',
        text: "Your membership at E2E Center is paused, so you can't order here right now. Your credits are kept. Please speak to the center admin.",
        primary: BACK_HOME,
      },
      {
        status: 409,
        body: { ok: false, code: 'no_credits', centerName: 'E2E Center', balance: 0 },
        h1: 'No credits left at E2E Center',
        text: 'You have 0 shakes left at E2E Center. Ask the center admin to add your plan. Tea is served only with a shake order.',
        primary: BACK_HOME,
      },
      {
        status: 403,
        body: { ok: false, code: 'not_member', centerName: 'E2E Center' },
        h1: "You're not a member at E2E Center",
        text: 'This QR code is for E2E Center. Ask the center admin there to add you, or scan the code at your own center.',
        primary: SCAN_AGAIN,
      },
      {
        status: 409,
        body: { ok: false, code: 'center_inactive', centerName: 'E2E Center' },
        h1: "E2E Center isn't taking check-ins",
        text: 'Check-in is turned off at this center right now. Please ask at the counter.',
        primary: BACK_HOME,
      },
      {
        status: 404,
        body: { ok: false, code: 'center_not_found' },
        h1: "We don't recognise this center",
        text: "This code doesn't match a Wellness Pass center. Scan the QR code shown at your center's counter.",
        primary: SCAN_AGAIN,
      },
    ];
    for (const c of blocked) {
      jest.clearAllMocks();
      mockInvoke.mockReset();
      const { props } = await renderOrder();
      await chooseAll();
      answerNext(refuse(c.status, c.body));
      await press(PLACE);

      expect(await screen.findByRole('header', { name: c.h1 })).toBeOnTheScreen();
      // UX-AC-17: the h1 is the check-in errorCopy string for that code.
      expect(c.h1).toBe(errorCopy(c.body.code as never, { surface: 'checkin', center: 'E2E Center' }));
      expect(screen.getByText(c.text)).toBeOnTheScreen();
      // Info tone: "i", never the "!" error glyph; the order is gone.
      expect(screen.queryAllByText('!', { includeHiddenElements: true })).toHaveLength(0);
      expect(screen.queryByRole('header', { name: H1 })).toBeNull();
      expect(screen.queryByRole('button', { name: PLACE })).toBeNull();
      // Buttons and their callbacks.
      expect(screen.getByRole('button', { name: BACK_HOME })).toBeOnTheScreen();
      if (c.primary === SCAN_AGAIN) {
        await press(SCAN_AGAIN);
        expect(props.onScanAgain).toHaveBeenCalledTimes(1);
      } else {
        expect(screen.queryByRole('button', { name: SCAN_AGAIN })).toBeNull();
      }
      await press(BACK_HOME);
      expect(props.onClose).toHaveBeenCalledTimes(1);
      expect(mockSelect).not.toHaveBeenCalled();
      expect(nav.replace).not.toHaveBeenCalled();
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      await screen.unmount();
    }

    // §5/§6 lines: stay on Order with the choices; the next press uses a new key (definite answer).
    const inline: Array<{ status: number; code: string; copy: string }> = [
      { status: 400, code: 'shake_required', copy: NEED_SHAKE },
      { status: 400, code: 'invalid_order', copy: 'Choose a tea and a shake.' },
      { status: 409, code: 'idempotency_conflict', copy: CONFLICT },
      { status: 429, code: 'rate_limited', copy: RATE_LIMITED },
      { status: 400, code: 'invalid_request', copy: NETWORK },
    ];
    for (const c of inline) {
      jest.clearAllMocks();
      mockInvoke.mockReset();
      await renderOrder();
      await chooseAll();
      answerNext(refuse(c.status, { ok: false, code: c.code }));
      await press(PLACE);
      expect(await screen.findByText(c.copy)).toBeOnTheScreen();
      expect(c.copy).toBe(errorCopy(c.code as never, { surface: 'checkin' }));
      expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole('header', { name: H1 })).toBeOnTheScreen();
      expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
      expect(nav.replace).not.toHaveBeenCalled();
      expect(mockSelect).not.toHaveBeenCalled();
      answerLater();
      await press(PLACE);
      await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
      expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
      await screen.unmount();
    }

    // 02 R9: unauthorized / pin_change_required → local sign-out, then home (which shows "Your access changed…").
    for (const c of [
      { status: 401, code: 'unauthorized' },
      { status: 403, code: 'pin_change_required' },
    ]) {
      jest.clearAllMocks();
      mockInvoke.mockReset();
      await renderOrder();
      await chooseAll();
      answerNext(refuse(c.status, { ok: false, code: c.code }));
      await press(PLACE);
      await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/'));
      expect(nav.replace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: '/visit' }));
      expect(mockSelect).not.toHaveBeenCalled();
      await screen.unmount();
    }
  });

  it('on accept `useMemberCenter.select(centerId)` called once, then replace to visit (AC-23)', async () => {
    // Order is at E2E Center B; the wallet shows E2E Center.
    mockStore.set(KEY, CENTER_A);
    await renderOrder({ membership: B, memberships: [A, B] });
    // The hook gets the signed-in user and every membership.
    expect(mockUseMemberCenter).toHaveBeenCalledWith(USER, expect.arrayContaining([
      expect.objectContaining({ center_id: CENTER_A }),
      expect.objectContaining({ center_id: CENTER_B }),
    ]));
    expect(screen.getByText(EYEBROW('E2E Center B'))).toBeOnTheScreen();
    await chooseAll();
    const answer = answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(sent(0).centerSlug).toBe('e2e-center-b');
    // Nothing selected before the server accepts.
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockSetItem).not.toHaveBeenCalled();

    answer.resolve(ok(accepted({ centerId: CENTER_B, centerName: 'E2E Center B', balance: 4 })));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledWith(CENTER_B);
    expect(mockSelect.mock.invocationCallOrder[0]!).toBeLessThan(nav.replace.mock.invocationCallOrder[0]!);
    // The real select() stored the choice (device preference) before the status screen opened.
    expect(mockSetItem).toHaveBeenCalledWith(KEY, CENTER_B);
    expect(mockSetItem.mock.invocationCallOrder[0]!).toBeLessThan(nav.replace.mock.invocationCallOrder[0]!);
    expect(nav.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/visit', params: expect.objectContaining({ centerId: CENTER_B }) }),
    );
    // Replace, never push (Back from status → wallet, never Order).
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });
});

describe('app/checkin/[slug] route: Confirm → Order (B5 verifier finding 1)', () => {
  it('Continue shows Order; Back shows Confirm; accept → the mounted wallet instance shows the scanned center', async () => {
    // The wallet (mounted under the flow) shows E2E Center; the member scanned E2E Center B.
    mockStore.set(KEY, CENTER_A);
    mockParams.current = { slug: 'e2e-center-b' };
    const wallet = await renderHook(() => useMemberCenter(USER, [A, B]));
    await waitFor(() => expect(wallet.result.current.selected?.center_id).toBe(CENTER_A));

    const opened = Date.now();
    await render(<CheckInSlug />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Continue' }));

    // Continue → Order for E2E Center B with Confirm's prefetched menu (no second menu read).
    expect(await screen.findByRole('header', { name: H1 })).toBeOnTheScreen();
    expect(screen.getByText(EYEBROW('E2E Center B'))).toBeOnTheScreen();
    expect(mockFetchMenu).toHaveBeenCalledTimes(1);
    expect(mockFetchMenu).toHaveBeenCalledWith(CENTER_B);

    // Order's Back → Confirm again.
    await press('Back');
    expect(await screen.findByText('CHECK IN AT')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: H1 })).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('header', { name: H1 })).toBeOnTheScreen();

    // Place order from the route: slug of the scanned center, scanToSubmitMs measured from when the route opened.
    await chooseAll();
    const answer = answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    const elapsed = Date.now() - opened;
    const body = sent(0);
    expect(body.centerSlug).toBe('e2e-center-b');
    expect(Number.isInteger(body.scanToSubmitMs)).toBe(true);
    expect(body.scanToSubmitMs!).toBeGreaterThanOrEqual(0);
    expect(body.scanToSubmitMs!).toBeLessThanOrEqual(elapsed);

    // Accepted → status screen, and the wallet instance already mounted shows E2E Center B (UX-AC-8: Back from
    // status lands on the scanned center's wallet).
    answer.resolve(ok(accepted({ centerId: CENTER_B, centerName: 'E2E Center B', balance: 4 })));
    await waitFor(() =>
      expect(nav.replace).toHaveBeenCalledWith(
        expect.objectContaining({ pathname: '/visit', params: expect.objectContaining({ centerId: CENTER_B }) }),
      ),
    );
    expect(mockSetItem).toHaveBeenCalledWith(KEY, CENTER_B);
    await waitFor(() => expect(wallet.result.current.selected?.center_id).toBe(CENTER_B));
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B7/B8 — `app/checkin/[slug].tsx` wires Confirm's `onActiveVisit` to the status screen (B5 verifier finding 1,
// B6 verifier carry-forward (1)/(4); UX §4 States "Active visit at this center", §7d). Additions only.
// Contract (tester, W2): `onActiveVisit({ visit, notice })` →
// `router.replace({ pathname: '/visit', params: { centerId: visit.center_id, notice } })` (replace: Back from the
// status screen goes to the wallet, never into the flow; B6 `/visit` contract).
// ---------------------------------------------------------------------------------------------
const W2_NOTICE = "You're already checked in at E2E Center, token 012.";
const W2_VISIT_A = {
  visit_id: VISIT_ID,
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
} as Awaited<ReturnType<typeof fetchActiveVisit>> & object;
const w2ToVisit = () =>
  nav.replace.mock.calls
    .map(([to]) => to as { pathname?: string; params?: Record<string, string> })
    .filter((t) => t?.pathname === '/visit');

describe('app/checkin/[slug] route: active visit → status (W2, B5 finding 1)', () => {
  it('Confirm finds an active visit at the scanned center → replace to /visit with centerId + notice', async () => {
    mockParams.current = { slug: 'e2e-center' };
    mockFetchActiveVisit.mockImplementation(async (centerId?: string) => (centerId === CENTER_A ? W2_VISIT_A : null));
    await render(<CheckInSlug />);
    await waitFor(() => expect(w2ToVisit()).toHaveLength(1));
    expect(w2ToVisit()[0]).toEqual({ pathname: '/visit', params: expect.objectContaining({ centerId: CENTER_A, notice: W2_NOTICE }) });
    // No Order, no request, no push into the flow.
    expect(screen.queryByRole('header', { name: H1 })).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('no answer → Back during the alert → Confirm re-reads → active visit → status with notice (B6 carry-forward 1)', async () => {
    mockParams.current = { slug: 'e2e-center' };
    await render(<CheckInSlug />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('header', { name: H1 })).toBeOnTheScreen();
    await chooseAll();
    answerNext(noAnswer());
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();

    // The lost request went through: the visit now exists. The member goes Back instead of Try again.
    mockFetchActiveVisit.mockImplementation(async (centerId?: string) => (centerId === CENTER_A ? W2_VISIT_A : null));
    await press('Back');
    await waitFor(() => expect(w2ToVisit()).toHaveLength(1));
    expect(w2ToVisit()[0]).toEqual({ pathname: '/visit', params: expect.objectContaining({ centerId: CENTER_A, notice: W2_NOTICE }) });
    expect(mockFetchActiveVisit).toHaveBeenLastCalledWith(CENTER_A);
    // Exactly the one request that got no answer: nothing was sent again.
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B8b — designer rulings 7 Dec (spec UX rulings note items 1, 5, 8; §5 Validation, §6 Accepted + Network failure,
// §12 `order.*`, `order.errors`; P-8). Additions only: no case, helper or mock line above is changed.
// Contract (tester, B8b):
//   - Item 1: on `ok:true` Order calls `select(centerId)` first (unchanged), then
//     `router.replace({ pathname: '/visit', params: { centerId, placed: String(tokenNo) } })` — `placed` and `notice`
//     never together. Order itself neither announces (`announceForAccessibility[WithOptions]`) nor vibrates
//     (`Vibration.vibrate`) on acceptance: the status screen confirms it from `placed`.
//   - Item 5: Place order with groups empty shows, each under its own group with the "!" glyph, "Choose a tea flavor."
//     / "Choose a tea temperature." (only when the temperature group has 2+ options) / "Choose a shake."; focus to the
//     first incomplete group in screen order (Tea → Temperature → Shake); 0 requests. Summary: "Choose a tea and a
//     shake to see the total." while tea or shake is missing; "Choose a tea temperature to see the total." when only
//     the temperature is missing. Each error clears when its group gets a choice.
//   - Item 8: while the §6 no-answer alert shows, "Cancel" is NOT rendered; header "Back" and hardware back stay
//     enabled and call `onBack` (nothing re-sent); choices stay locked. After "Change order" "Cancel" is back. While
//     submitting: Back and Cancel disabled, hardware back ignored (consumed, `onBack` not called).
//   - Hardware back = a `BackHandler.addEventListener('hardwareBackPress', …)` listener (captured below).
// ---------------------------------------------------------------------------------------------
const B8B_NEED_TEMP = 'Choose a tea temperature.';
const B8B_NEED_TEMP_TOTAL = 'Choose a tea temperature to see the total.';

describe('OrderScreen — designer rulings 7 Dec (B8b)', () => {
  let backHandlers: Array<() => boolean | null | undefined> = [];
  let vibrate: jest.SpyInstance;
  let announceAny: () => unknown[];

  beforeEach(() => {
    backHandlers = [];
    jest.spyOn(ReactNative.BackHandler, 'addEventListener').mockImplementation(((
      type: string,
      h: () => boolean | null | undefined,
    ) => {
      if (type === 'hardwareBackPress') backHandlers.push(h);
      return {
        remove: () => {
          backHandlers = backHandlers.filter((x) => x !== h);
        },
      };
    }) as unknown as typeof ReactNative.BackHandler.addEventListener);
    vibrate = jest.spyOn(ReactNative.Vibration, 'vibrate').mockImplementation(() => undefined);
    const opts = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
    announceAny = () => [...jest.mocked(AccessibilityInfo.announceForAccessibility).mock.calls, ...opts.mock.calls].map((c) => c[0]);
  });

  /** Android hardware back: the newest listener first, until one consumes it. Returns whether it was consumed. */
  const hardwareBack = async (): Promise<boolean> => {
    let handled = false;
    await act(async () => {
      for (const h of [...backHandlers].reverse()) {
        if (h()) {
          handled = true;
          break;
        }
      }
    });
    return handled;
  };

  /** A focus move landed on the Tea temperature group (its radiogroup or its error line). */
  const focusedOnTemperature = () =>
    [...sendEvent.mock.calls.filter(([, type]) => type === 'focus').map(([node]) => node), ...setFocus.mock.calls.map(([n]) => n)]
      .map((node) => {
        const p = (node as { props?: Record<string, unknown> } | null)?.props ?? {};
        return [typeof p.accessibilityLabel === 'string' ? p.accessibilityLabel : '', typeof p.children === 'string' ? p.children : ''];
      })
      .some((pair) => pair.some((s) => /^(Tea temperature|Choose a tea temperature\.)$/.test(s)));

  it('accept → replace /visit with centerId + placed "12", no notice; Order neither announces nor vibrates (item 1)', async () => {
    await renderOrder();
    await chooseAll();
    answerNext(ok(accepted({ tokenNo: 12 })));
    await press(PLACE);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));

    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledWith(CENTER_A);
    expect(mockSelect.mock.invocationCallOrder[0]!).toBeLessThan(nav.replace.mock.invocationCallOrder[0]!);
    const [to] = nav.replace.mock.calls[0] as [{ pathname: string; params: Record<string, unknown> }];
    expect(to.pathname).toBe('/visit');
    expect(to.params.centerId).toBe(CENTER_A);
    expect(to.params.placed).toBe('12');
    // `placed` and `notice` never together.
    expect(to.params.notice).toBeUndefined();
    expect(nav.push).not.toHaveBeenCalled();

    // No announcement and no vibration from Order (the status screen confirms the order).
    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
    });
    expect(announceAny()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('all groups empty → "Choose a tea flavor.", "Choose a tea temperature.", "Choose a shake." under their groups in screen order, focus Tea, 0 requests (item 5)', async () => {
    await renderOrder();
    sendEvent.mockClear();
    setFocus.mockClear();
    await press(PLACE);

    expect(await screen.findByText(NEED_TEA)).toBeOnTheScreen();
    expect(screen.getByText(B8B_NEED_TEMP)).toBeOnTheScreen();
    expect(screen.getByText(NEED_SHAKE)).toBeOnTheScreen();
    // One "!" glyph per error line (hidden from TalkBack).
    expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(3);
    // Screen order: Tea group → its error → Temperature group → its error → Shake group → its error.
    const text = renderedText();
    const iTea = text.indexOf('Tea flavor');
    const iNeedTea = text.indexOf(NEED_TEA);
    const iTemp = text.indexOf('Tea temperature');
    const iNeedTemp = text.indexOf(B8B_NEED_TEMP);
    const iShake = text.indexOf(SHAKE_HEADING);
    const iNeedShake = text.indexOf(NEED_SHAKE);
    expect(iTea).toBeGreaterThanOrEqual(0);
    expect(iNeedTea).toBeGreaterThan(iTea);
    expect(iTemp).toBeGreaterThan(iNeedTea);
    expect(iNeedTemp).toBeGreaterThan(iTemp);
    expect(iShake).toBeGreaterThan(iNeedTemp);
    expect(iNeedShake).toBeGreaterThan(iShake);
    // Tea or shake missing → the tea-and-shake summary line, not the temperature one.
    expect(shows(NEED_BOTH)).toBe(true);
    expect(shows(B8B_NEED_TEMP_TOTAL)).toBe(false);
    // Focus to the first incomplete group in screen order: Tea.
    await waitFor(() => expect(focusedOnTea()).toBe(true));
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('only the temperature missing → "! Choose a tea temperature." under Tea temperature, summary "Choose a tea temperature to see the total.", focus to the temperature group, 0 requests; picking Hot clears it (item 5)', async () => {
    await renderOrder();
    await pick(teaGroup, 'Ginger');
    await pick(shakeGroup, 'Vanilla');
    sendEvent.mockClear();
    setFocus.mockClear();
    await press(PLACE);

    expect(await screen.findByText(B8B_NEED_TEMP)).toBeOnTheScreen();
    expect(screen.queryByText(NEED_TEA)).toBeNull();
    expect(screen.queryByText(NEED_SHAKE)).toBeNull();
    // Exactly the one error line, with its "!" glyph.
    expect(screen.getAllByText('!', { includeHiddenElements: true })).toHaveLength(1);
    // Under Tea temperature (after the temperature group, before the shake group).
    const text = renderedText();
    expect(text.indexOf(B8B_NEED_TEMP)).toBeGreaterThan(text.indexOf('Tea temperature'));
    expect(text.indexOf(B8B_NEED_TEMP)).toBeLessThan(text.indexOf(SHAKE_HEADING));
    // Summary: only the temperature is missing.
    expect(shows(B8B_NEED_TEMP_TOTAL)).toBe(true);
    expect(screen.queryByTestId('order-price-line', { includeHiddenElements: true })).toBeNull();
    expect(shows(NEED_BOTH)).toBe(false);
    await waitFor(() => expect(focusedOnTemperature()).toBe(true));
    expect(focusedOnTea()).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();

    // Picking Hot clears the error and completes the summary.
    await pick(tempGroup, 'Hot');
    await waitFor(() => expect(screen.queryByText(B8B_NEED_TEMP)).toBeNull());
    expect(shows(B8B_NEED_TEMP_TOTAL)).toBe(false);
    expect(summaryTea()).toHaveTextContent('Ginger · Hot', { exact: true });
    expectPriceLine();
    expect(screen.queryAllByText('!', { includeHiddenElements: true })).toHaveLength(0);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('one-option temperature group → preselected, no temperature error (item 5)', async () => {
    await renderOrder({ menu: [ITEM.ginger!, ITEM.mint!, ITEM.hot!, ITEM.vanilla!, ITEM.mango!] });
    expect(within(tempGroup()).getByRole('radio', { name: 'Hot' })).toBeChecked();
    await press(PLACE);
    expect(await screen.findByText(NEED_TEA)).toBeOnTheScreen();
    expect(screen.getByText(NEED_SHAKE)).toBeOnTheScreen();
    expect(screen.queryByText(B8B_NEED_TEMP)).toBeNull();
    expect(renderedText()).not.toContain(B8B_NEED_TEMP);
    expect(shows(B8B_NEED_TEMP_TOTAL)).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();

    // Tea + shake complete the order: one request.
    await pick(teaGroup, 'Mint');
    await pick(shakeGroup, 'Mango');
    expect(screen.queryByText(B8B_NEED_TEMP)).toBeNull();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(sent(0).temperatureId).toBe(HOT);
  });

  it('no-answer alert → no Cancel; header Back and hardware back → onBack once, nothing re-sent; Change order → Cancel shown again (item 8)', async () => {
    const { props } = await renderOrder();
    await chooseAll();
    // Idle: Cancel is there.
    expect(screen.getByRole('button', { name: CANCEL })).toBeOnTheScreen();
    answerNext(noAnswer());
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();

    // While the alert shows: no Cancel at all; choices stay locked.
    expect(screen.queryByRole('button', { name: CANCEL })).toBeNull();
    expect(screen.queryByText(CANCEL)).toBeNull();
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled();

    // Header Back is enabled and goes to Confirm, once per press.
    const back = screen.getByRole('button', { name: 'Back' });
    expect(back).not.toBeDisabled();
    await fireEvent.press(back);
    expect(props.onBack).toHaveBeenCalledTimes(1);
    // Hardware back too: consumed, onBack once more.
    expect(await hardwareBack()).toBe(true);
    expect(props.onBack).toHaveBeenCalledTimes(2);
    expect(props.onClose).not.toHaveBeenCalled();
    // Leaving never re-sends anything.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Change order → the alert goes and Cancel is back (enabled, → wallet).
    await press(CHANGE_ORDER);
    await waitFor(() => expect(screen.queryByText(NETWORK)).toBeNull());
    const cancel = screen.getByRole('button', { name: CANCEL });
    expect(cancel).not.toBeDisabled();
    await fireEvent.press(cancel);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it('submitting → Cancel and Back disabled, hardware back ignored (item 8)', async () => {
    const { props } = await renderOrder();
    await chooseAll();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(screen.getByText(PLACING)).toBeOnTheScreen();

    const cancel = screen.getByRole('button', { name: CANCEL });
    const back = screen.getByRole('button', { name: 'Back' });
    expect(cancel).toBeDisabled();
    expect(back).toBeDisabled();
    await fireEvent.press(cancel);
    await fireEvent.press(back);
    // Hardware back is consumed and does nothing while the request is in flight.
    expect(await hardwareBack()).toBe(true);
    expect(props.onBack).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9 — accessibility pass (spec UX §0 "Accessibility mechanics for B9" items 1–7, §5, §6, ui-reference
// "Disabled" / "Spinner with text"; UX-AC-19, 22, 23, 24; W2 verifier carry-forward 4, B6 carry-forward 2).
// Additions only: no case, helper or mock line above is changed.
// Contract (tester, B9):
//   - Reading order: banner → Back → eyebrow → h1 → Tea radiogroup → Temperature → Shake → summary → Place order →
//     Cancel; every tile its own stop (`radio`, `checked`), the radiogroup may add one stop (accepted, §0 9.7).
//   - Targets: Place order and the §6 alert "Try again" minHeight 52; Change order, Cancel, Back ≥ 48; tiles ≥ 56;
//     temperature segments ≥ 48.
//   - Busy: the button's label is "Placing order…", `accessibilityState.disabled`, spinner hidden (or grouped in it).
//   - §6 alert: focus once to the message, nothing announced (no call, no live region); "!" hidden.
//   - Focus on open: h1 "Choose your tea and shake". Hardware back → Confirm; ignored while submitting.
//   - Disabled Place order (offline, busy): `line` fill, ink text, no opacity fade, `accessibilityState.disabled`;
//     offline reason directly under it in `muted`.
//   - 320 dp × 200 %: ScrollView, no fixed bottom bar, tiles one column, Place order in the scroll flow.
// ---------------------------------------------------------------------------------------------
import { colors as b9Colors } from '../../lib/theme';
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

describe('OrderScreen — accessibility (B9)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  let b9BackHandlers: Array<() => boolean | null | undefined> = [];
  beforeEach(() => {
    a11y = b9SpyA11y();
    b9BackHandlers = [];
    jest.spyOn(ReactNative.BackHandler, 'addEventListener').mockImplementation(((
      type: string,
      h: () => boolean | null | undefined,
    ) => {
      if (type === 'hardwareBackPress') b9BackHandlers.push(h);
      return {
        remove: () => {
          b9BackHandlers = b9BackHandlers.filter((x) => x !== h);
        },
      };
    }) as unknown as typeof ReactNative.BackHandler.addEventListener);
  });
  const b9Wait = async (ms: number) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  };
  const b9HardwareBack = async (): Promise<boolean> => {
    let handled = false;
    await act(async () => {
      for (const h of [...b9BackHandlers].reverse()) {
        if (h()) {
          handled = true;
          break;
        }
      }
    });
    return handled;
  };
  /** The button entry and the element right after it in its parent. */
  const b9ButtonAndNext = (label: string) => {
    const e = b9Walk().find((x) => x.node.props.accessibilityLabel === label && x.node.props.accessibilityRole === 'button');
    expect(e).toBeDefined();
    const parent = e!.ancestors[e!.ancestors.length - 1]!;
    const i = (parent.children ?? []).indexOf(e!.node);
    return { button: e!.node, next: (parent.children ?? [])[i + 1] };
  };
  const b9ExpectDisabledLook = (label: string, visible: string) => {
    const { button } = b9ButtonAndNext(label);
    const look = b9Flat(button);
    expect(look.backgroundColor).toBe(b9Colors.line);
    expect(look.opacity === undefined || look.opacity === 1).toBe(true);
    expect((button.props.accessibilityState as { disabled?: boolean } | undefined)?.disabled).toBe(true);
    const text = within(screen.getByRole('button', { name: label })).getByText(visible, { includeHiddenElements: true });
    expect(b9Flat(text).color).toBe(b9Colors.ink);
    expect(b9Flat(text).opacity === undefined || b9Flat(text).opacity === 1).toBe(true);
  };

  it('reading order / radiogroup + radio + checked; a group stop is allowed, each tile its own stop (UX-AC-19, §0 9.7)', async () => {
    mockOnline.current = false;
    await renderOrder();
    const text = renderedText();
    const order = ['No connection', 'Back', EYEBROW('E2E Center'), H1, 'Tea flavor', 'Tea temperature', SHAKE_HEADING, WILL_USE('E2E Center'), PLACE, CANCEL];
    const at = order.map((t) => text.indexOf(t));
    for (const i of at) expect(i).toBeGreaterThanOrEqual(0);
    for (let k = 1; k < at.length; k++) expect(at[k]!).toBeGreaterThan(at[k - 1]!);
    expect(screen.getByRole('header', { name: H1 })).toBeOnTheScreen();

    // Each tile is its own stop: role radio, accessible, labelled, checked false until chosen.
    for (const [group, names] of [
      [teaGroup, ['Ginger', 'Mint', SURPRISE_LABEL]],
      [tempGroup, ['Hot', 'Warm']],
      [shakeGroup, ['Vanilla', 'Mango']],
    ] as const) {
      for (const name of names) {
        const tile = within(group()).getByRole('radio', { name });
        expect(tile.props.accessible).not.toBe(false);
        expect(tile).not.toBeChecked();
      }
    }
    // Selecting sets checked; the selected tile carries "✓" (hidden) and a border, not colour alone.
    mockOnline.current = true;
    await pick(teaGroup, 'Ginger');
    const ginger = within(teaGroup()).getByRole('radio', { name: 'Ginger' });
    expect(ginger).toBeChecked();
    expect(within(ginger).getAllByText('✓', { includeHiddenElements: true }).length).toBe(1);
    expect(Number(b9Flat(ginger).borderWidth ?? 0)).toBeGreaterThanOrEqual(2);
    expect(b9Flat(ginger).borderColor).toBe(b9Colors.green);
    expect(within(teaGroup()).getByRole('radio', { name: 'Mint' })).not.toBeChecked();
    b9GlyphsHidden();
  });

  it('targets: Place order and §6 alert "Try again" minHeight 52; Change order, Cancel, Back ≥ 48; tiles ≥ 56, segments ≥ 48 (§0 9.1)', async () => {
    await renderOrder();
    expect(b9MinHeight(placeButton())).toBeGreaterThanOrEqual(52);
    for (const name of [CANCEL, 'Back']) expect(b9MinHeight(screen.getByRole('button', { name }))).toBeGreaterThanOrEqual(48);
    for (const r of within(teaGroup()).getAllByRole('radio')) expect(b9MinHeight(r)).toBeGreaterThanOrEqual(56);
    for (const r of within(shakeGroup()).getAllByRole('radio')) expect(b9MinHeight(r)).toBeGreaterThanOrEqual(56);
    for (const r of within(tempGroup()).getAllByRole('radio')) expect(b9MinHeight(r)).toBeGreaterThanOrEqual(48);
    await chooseAll();
    answerNext(noAnswer());
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    expect(b9MinHeight(screen.getByRole('button', { name: TRY_AGAIN }))).toBeGreaterThanOrEqual(52);
    expect(b9MinHeight(screen.getByRole('button', { name: CHANGE_ORDER }))).toBeGreaterThanOrEqual(48);
  });

  it('spinner with text: busy Place order reads "Placing order…", disabled, spinner hidden (§0 9.3)', async () => {
    await renderOrder();
    await chooseAll();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    const busy = screen.getByRole('button', { name: PLACING });
    expect(busy).toBeDisabled();
    expect((busy.props.accessibilityState as { disabled?: boolean }).disabled).toBe(true);
    expect(b9Exposures(PLACING)).toBe(1);
    expect(b9Exposures(PLACE)).toBe(0);
    b9SpinnersQuiet();
  });

  it('focus or announce, never both: §6 alert → focus once on the message, not announced; "!" hidden (§0 9.4)', async () => {
    await renderOrder();
    await chooseAll();
    await b9Wait(300);
    a11y.clear();
    answerNext(noAnswer());
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    await b9Wait(400);
    expect(a11y.focused().filter((t) => t.includes(NETWORK))).toHaveLength(1);
    const { calls, live } = b9AnnouncedOrLive(NETWORK, a11y.announced());
    expect(calls).toBe(0);
    expect(live).toBe(false);
    b9GlyphsHidden();
  });

  it('focus targets per screen: h1 "Choose your tea and shake" on open; hardware back → Confirm, ignored while submitting (UX-AC-24, §0 9.5)', async () => {
    const { props } = await renderOrder();
    await b9Wait(400);
    expect(a11y.focused().filter((t) => t === H1)).toHaveLength(1);
    // Choosing does not move focus.
    await chooseAll();
    await b9Wait(200);
    expect(a11y.focused()).toHaveLength(1);
    // Submitting: hardware back is consumed and ignored.
    const answer = answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(await b9HardwareBack()).toBe(true);
    expect(props.onBack).not.toHaveBeenCalled();
    // A definite refusal keeps Order: hardware back → Confirm.
    answer.resolve(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    expect(await b9HardwareBack()).toBe(true);
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('disabled Place order (offline/busy): `line` fill + ink text, no opacity, accessibilityState.disabled, reason visible under it in muted on cream (§0 9.6)', async () => {
    mockOnline.current = false;
    const { view } = await renderOrder();
    await chooseAll();
    b9ExpectDisabledLook(PLACE, PLACE);
    // The reason sits directly under the button, muted.
    const { next } = b9ButtonAndNext(PLACE);
    expect(next && typeof next !== 'string' && next.type === 'Text' && b9OwnText(next) === OFFLINE_REASON).toBe(true);
    expect(b9Flat(next as B9Json).color).toBe(b9Colors.muted);
    await view.unmount();

    // Busy: same disabled look, labelled "Placing order…".
    mockOnline.current = true;
    await renderOrder();
    await chooseAll();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    b9ExpectDisabledLook(PLACING, PLACING);
  });

  it('320 dp × 200 %: ScrollView, no fixed footer, one-column tiles, Place order in the scroll flow (UX-AC-23)', async () => {
    b9SmallLargeFont();
    await renderOrder();
    for (const r of screen.getAllByRole('radio')) {
      const look = b9Flat(r);
      expect(look.flexBasis === '100%' || look.width === '100%' || look.alignSelf === 'stretch').toBe(true);
      expect(look.flexBasis).not.toBe('47%');
    }
    for (const text of [H1, PLACE, CANCEL, WILL_USE('E2E Center')]) {
      const entry = b9TextEntries(text)[0];
      expect(entry).toBeDefined();
      expect(b9InScroll(entry!)).toBe(true);
    }
    b9NoFixedBar();
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B9b — designer follow-up rulings F1–F4 (6151c7a; spec UX §0 9.4 "Errors after a Place order press are
// focus-only", §0 9.6 "Locked choice tiles", §5 Validation / Menu states / States; ui-reference "Disabled" / "Error";
// UX-AC-6, 19, 22, 24; P-9). Additions only (owner, 7 Dec): no case, helper or mock line above is changed.
// Contract (tester, B9b):
//   - F1a: the inline refusal line under the summary (`menu_item_unavailable`, …) is outside any live region, focused
//     once, never announced.
//   - F1b: every group error line ("Choose a tea flavor." / "…temperature." / "…shake.", server `shake_required`) is
//     outside any live region; focus moves once to the first incomplete radiogroup; while a group has an error its
//     radiogroup carries the error text as `accessibilityHint` (label unchanged); the hint goes when the error clears.
//   - F3: locked tiles (submitting, §6 alert): unselected = `line` fill + `line` border, ink label and sub-text, no
//     opacity, `accessibilityState.disabled`; selected = mint fill + green border + "✓" + ink label, disabled.
//   - F4: a temperature cleared by the `menu_item_unavailable` re-read is not re-preselected; the next Place order shows
//     "! Choose a tea temperature." whatever the number of options, focus to that group, nothing sent.
// ---------------------------------------------------------------------------------------------
describe('OrderScreen — follow-up rulings F1–F4 (B9b)', () => {
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
  });
  const wait = async (ms: number) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  };
  /** The line's Text is not inside a polite/assertive live region (it may be absent → vacuous guard below). */
  const lineLive = (text: string) => {
    const entries = b9TextEntries(text);
    expect(entries.length).toBeGreaterThan(0);
    return entries.some(b9InLiveRegion);
  };
  const hintOf = (group: () => ReturnType<typeof teaGroup>) => group().props.accessibilityHint as unknown;

  it('F1a: menu_item_unavailable → "! That choice isn\'t available now. Choose another." not in a live region, focused once, not announced', async () => {
    await renderOrder();
    await chooseAll();
    await wait(300);
    a11y.clear();
    answerNext(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    await press(PLACE);
    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    await wait(400);
    expect(lineLive(UNAVAILABLE)).toBe(false);
    expect(a11y.focused().filter((t) => t.includes(UNAVAILABLE))).toHaveLength(1);
    expect(a11y.announced().filter((m) => m.includes(UNAVAILABLE))).toEqual([]);
    expect(a11y.announced()).toEqual([]);
    b9GlyphsHidden();
  });

  it('F1b: all groups empty → every group error line outside any live region; focus once on the Tea flavor radiogroup, whose accessibilityHint is "Choose a tea flavor." and accessibilityLabel stays "Tea flavor"; picking a flavor removes the hint; nothing announced', async () => {
    await renderOrder();
    // No error yet → no hint.
    expect(hintOf(teaGroup)).toBeUndefined();
    await wait(300);
    a11y.clear();
    await press(PLACE);
    expect(await screen.findByText(NEED_TEA)).toBeOnTheScreen();
    await wait(400);
    for (const line of [NEED_TEA, B8B_NEED_TEMP, NEED_SHAKE]) expect(lineLive(line)).toBe(false);
    // Focus once on the Tea flavor radiogroup (label unchanged), which carries the error as its hint.
    expect(a11y.focused().filter((t) => t === 'Tea flavor')).toHaveLength(1);
    expect(a11y.focused().filter((t) => t === NEED_TEA)).toHaveLength(0);
    expect(teaGroup().props.accessibilityLabel).toBe('Tea flavor');
    expect(hintOf(teaGroup)).toBe(NEED_TEA);
    expect(hintOf(tempGroup)).toBe(B8B_NEED_TEMP);
    expect(hintOf(shakeGroup)).toBe(NEED_SHAKE);
    expect(a11y.announced()).toEqual([]);
    expect(mockInvoke).not.toHaveBeenCalled();

    // Picking a flavor clears the tea error and its hint; the other groups keep theirs.
    await pick(teaGroup, 'Ginger');
    await waitFor(() => expect(screen.queryByText(NEED_TEA)).toBeNull());
    expect(hintOf(teaGroup)).toBeUndefined();
    expect(teaGroup().props.accessibilityLabel).toBe('Tea flavor');
    expect(hintOf(tempGroup)).toBe(B8B_NEED_TEMP);
    expect(a11y.announced()).toEqual([]);
  });

  it('F1b: only the temperature missing → Tea temperature radiogroup hint "Choose a tea temperature.", line not live', async () => {
    await renderOrder();
    await pick(teaGroup, 'Ginger');
    await pick(shakeGroup, 'Vanilla');
    await wait(300);
    a11y.clear();
    await press(PLACE);
    expect(await screen.findByText(B8B_NEED_TEMP)).toBeOnTheScreen();
    await wait(400);
    expect(lineLive(B8B_NEED_TEMP)).toBe(false);
    expect(tempGroup().props.accessibilityLabel).toBe('Tea temperature');
    expect(hintOf(tempGroup)).toBe(B8B_NEED_TEMP);
    expect(hintOf(teaGroup)).toBeUndefined();
    expect(hintOf(shakeGroup)).toBeUndefined();
    expect(a11y.focused().filter((t) => t === 'Tea temperature')).toHaveLength(1);
    expect(a11y.announced()).toEqual([]);
    expect(mockInvoke).not.toHaveBeenCalled();
    // Picking Hot clears the hint.
    await pick(tempGroup, 'Hot');
    await waitFor(() => expect(screen.queryByText(B8B_NEED_TEMP)).toBeNull());
    expect(hintOf(tempGroup)).toBeUndefined();
  });

  it('F1b: server shake_required → Shake radiogroup hint = the shake error copy, line not live, focus once on the Shake group', async () => {
    const SHAKE_COPY = errorCopy('shake_required', { surface: 'checkin' });
    await renderOrder();
    await chooseAll();
    await wait(300);
    a11y.clear();
    answerNext(refuse(400, { ok: false, code: 'shake_required' }));
    await press(PLACE);
    expect(await screen.findByText(SHAKE_COPY)).toBeOnTheScreen();
    await wait(400);
    expect(lineLive(SHAKE_COPY)).toBe(false);
    expect(shakeGroup().props.accessibilityLabel).toBe('Shake');
    expect(hintOf(shakeGroup)).toBe(SHAKE_COPY);
    expect(hintOf(teaGroup)).toBeUndefined();
    expect(hintOf(tempGroup)).toBeUndefined();
    expect(a11y.focused().filter((t) => t === 'Shake')).toHaveLength(1);
    expect(a11y.focused().filter((t) => t === SHAKE_COPY)).toHaveLength(0);
    expect(a11y.announced()).toEqual([]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it('F3: while submitting and during the §6 alert, unselected tiles and segments: backgroundColor line, borderColor line, label and sub-text ink, no opacity (undefined or 1), accessibilityState.disabled; the selected tile keeps mint fill + green border + "✓" + ink label, accessibilityState.disabled', async () => {
    await renderOrder();
    await chooseAll('Ginger', 'Hot', 'Vanilla');
    const SELECTED = { tea: 'Ginger', temp: 'Hot', shake: 'Vanilla' };
    const expectLocked = () => {
      const groups: Array<[() => ReturnType<typeof teaGroup>, string]> = [
        [teaGroup, SELECTED.tea],
        [tempGroup, SELECTED.temp],
        [shakeGroup, SELECTED.shake],
      ];
      let unselected = 0;
      for (const [group, chosen] of groups) {
        for (const r of within(group()).getAllByRole('radio')) {
          const look = b9Flat(r);
          expect((r.props.accessibilityState as { disabled?: boolean } | undefined)?.disabled).toBe(true);
          expect(look.opacity === undefined || look.opacity === 1).toBe(true);
          const name = String(r.props.accessibilityLabel);
          const visible = name === SURPRISE_LABEL ? 'Surprise me' : name;
          const label = within(r).getByText(visible, { includeHiddenElements: true });
          expect(b9Flat(label).color).toBe(b9Colors.ink);
          expect(b9Flat(label).opacity === undefined || b9Flat(label).opacity === 1).toBe(true);
          if (name === chosen) {
            expect(r).toBeChecked();
            expect(look.backgroundColor).toBe(b9Colors.mint);
            expect(look.borderColor).toBe(b9Colors.green);
            expect(within(r).getAllByText('✓', { includeHiddenElements: true })).toHaveLength(1);
          } else {
            unselected++;
            expect(r).not.toBeChecked();
            expect(look.backgroundColor).toBe(b9Colors.line);
            expect(look.borderColor).toBe(b9Colors.line);
            expect(within(r).queryAllByText('✓', { includeHiddenElements: true })).toHaveLength(0);
            if (name === SURPRISE_LABEL) {
              const sub = within(r).getByText(SURPRISE_SUB, { includeHiddenElements: true });
              expect(b9Flat(sub).color).toBe(b9Colors.ink);
              expect(b9Flat(sub).opacity === undefined || b9Flat(sub).opacity === 1).toBe(true);
            }
          }
        }
      }
      // Mint, Surprise me, Warm, Mango.
      expect(unselected).toBe(4);
    };

    // Submitting.
    const answer = answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(screen.getByText(PLACING)).toBeOnTheScreen();
    expectLocked();

    // §6 no-answer alert: still locked, same look.
    answer.resolve(noAnswer());
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    expectLocked();
  });

  it('F4: one-option temperature cleared by the menu_item_unavailable re-read (Hot → menu with Warm only) → not re-preselected; Place order → "! Choose a tea temperature." under Tea temperature, focus to that group, 0 requests', async () => {
    // One temperature (Hot) → preselected when Order opens.
    await renderOrder({ menu: [ITEM.ginger!, ITEM.mint!, ITEM.hot!, ITEM.vanilla!, ITEM.mango!] });
    expect(within(tempGroup()).getByRole('radio', { name: 'Hot' })).toBeChecked();
    await pick(teaGroup, 'Ginger');
    await pick(shakeGroup, 'Vanilla');

    // Hot was deactivated meanwhile; the re-read menu has Warm only.
    mockFetchMenu.mockImplementation(async () => [ITEM.ginger!, ITEM.mint!, ITEM.warm!, ITEM.vanilla!, ITEM.mango!]);
    answerNext(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    await press(PLACE);
    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    await waitFor(() => expect(within(tempGroup()).queryByRole('radio', { name: 'Hot' })).toBeNull());
    // The single remaining option is not re-preselected; the other choices stay.
    expect(within(tempGroup()).getByRole('radio', { name: 'Warm' })).not.toBeChecked();
    expect(within(teaGroup()).getByRole('radio', { name: 'Ginger' })).toBeChecked();
    expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
    // No group error until the next press.
    expect(screen.queryByText(B8B_NEED_TEMP)).toBeNull();
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    await wait(300);
    a11y.clear();
    await press(PLACE);
    expect(await screen.findByText(B8B_NEED_TEMP)).toBeOnTheScreen();
    const text = renderedText();
    expect(text.indexOf(B8B_NEED_TEMP)).toBeGreaterThan(text.indexOf('Tea temperature'));
    expect(text.indexOf(B8B_NEED_TEMP)).toBeLessThan(text.indexOf(SHAKE_HEADING));
    expect(screen.queryByText(NEED_TEA)).toBeNull();
    expect(screen.queryByText(NEED_SHAKE)).toBeNull();
    await wait(400);
    expect(a11y.focused().filter((t) => t === 'Tea temperature')).toHaveLength(1);
    // Nothing more was sent: still only the refused request.
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Picking Warm clears the error.
    await pick(tempGroup, 'Warm');
    await waitFor(() => expect(screen.queryByText(B8B_NEED_TEMP)).toBeNull());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — navigation never waits on storage (B11 reviewer M-3; plan B10b, P-10). Additions only: no case, helper or
// mock line above is changed. Contract: `goToVisit` starts `select(centerId)` (its synchronous part, `setPicked` +
// listeners, runs first) but does not await it; `router.replace({ pathname: '/visit', params })` follows in the same
// tick, so a device-storage write that never settles cannot keep the member on Order after the server answered.
// Two memberships, so the real `select()` writes `wp_member_center:<user>`; that write never settles here.
// ---------------------------------------------------------------------------------------------
describe('OrderScreen — navigation never waits on storage (B10b, M-3)', () => {
  let originalSetItem: ReturnType<typeof mockSetItem.getMockImplementation>;
  beforeEach(() => {
    originalSetItem = mockSetItem.getMockImplementation();
    mockSetItem.mockImplementation(() => new Promise<void>(() => undefined));
  });
  afterEach(() => {
    if (originalSetItem) mockSetItem.mockImplementation(originalSetItem);
  });

  it('a hanging select() still navigates: accept → select once, then replace /visit with placed', async () => {
    mockStore.set(KEY, CENTER_A);
    await renderOrder({ membership: B, memberships: [A, B] });
    await chooseAll();
    answerNext(ok(accepted({ centerId: CENTER_B, centerName: 'E2E Center B', balance: 4, tokenNo: 12 })));
    await press(PLACE);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledWith(CENTER_B);
    expect(mockSelect.mock.invocationCallOrder[0]!).toBeLessThan(nav.replace.mock.invocationCallOrder[0]!);
    // The write was started (and is still pending) when the status screen opened.
    expect(mockSetItem).toHaveBeenCalledWith(KEY, CENTER_B);
    expect(nav.replace).toHaveBeenCalledWith({ pathname: '/visit', params: { centerId: CENTER_B, placed: '12' } });
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });

  it('active_visit_exists with a hanging select() → replace /visit with the notice flag', async () => {
    mockStore.set(KEY, CENTER_A);
    await renderOrder({ membership: B, memberships: [A, B] });
    await chooseAll();
    answerNext(refuse(409, { ok: false, code: 'active_visit_exists', visitId: VISIT_ID, tokenNo: 12, centerName: 'E2E Center B' }));
    await press(PLACE);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledTimes(1));
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledWith(CENTER_B);
    expect(mockSelect.mock.invocationCallOrder[0]!).toBeLessThan(nav.replace.mock.invocationCallOrder[0]!);
    const [to] = nav.replace.mock.calls[0] as [{ pathname: string; params: Record<string, unknown> }];
    expect(to.pathname).toBe('/visit');
    expect(to.params.centerId).toBe(CENTER_B);
    // `notice` is a flag for the status screen (D-51): present and non-empty; never `placed` with it.
    expect(typeof to.params.notice).toBe('string');
    expect(String(to.params.notice).length).toBeGreaterThan(0);
    expect(to.params.placed).toBeUndefined();
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.navigate).not.toHaveBeenCalled();
  });
});

// fix/05-bottom-inset (owner B9(g) find on Android 3-button navigation; #68 class): "Place order" is the last control
// of the member's order screen; scrolled to the end in an edge-to-edge window it sat under the system navigation bar.
// Contract (test-utils/bottomInset `bottomClearance`, dynamic `useSafeAreaInsets().bottom`): "Place order" keeps the
// clearance it has today (PLACE_BASE: content and wrapper bottom padding) plus insets.bottom: inset 48 → ≥ base + 48;
// inset 0 → ≤ base.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../../test-utils/bottomInset';
describe('OrderScreen — "Place order" above the Android navigation bar (owner B9(g), #68)', () => {
  const PLACE_BASE = 24; // the content paddingBottom before the fix
  const renderInset = async (bottom: number) => {
    const props = {
      userId: USER,
      membership: A,
      memberships: [A, B],
      menu: FULL_MENU,
      scannedAt: Date.now() - 4321,
      onBack: jest.fn(),
      onClose: jest.fn(),
      onScanAgain: jest.fn(),
    } as unknown as Props;
    await render(b9gWithInsets(<OrderScreen {...props} />, bottom));
    await screen.findByRole('header', { name: H1 });
    return screen.getByRole('button', { name: PLACE });
  };

  it('3-button navigation (insets.bottom = 48): "Place order" sits ≥ base + 48 above the bottom edge', async () => {
    const place = await renderInset(B9G_NAV);
    expect(b9gClearance(place, B9G_NAV)).toBeGreaterThanOrEqual(PLACE_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design (≤ base)', async () => {
    const place = await renderInset(0);
    expect(b9gClearance(place, 0)).toBeLessThanOrEqual(PLACE_BASE);
  });
});

// ---------------------------------------------------------------------------------------------
// 10 S9 (W-ORDER) — Shake ice on the Order screen (10 ux.md §1, §6 I1–I4; spec AC-21; UX-AC-1..10, 22, 23, 26; D-68).
// Additions only (the approved edits above are l.26 contract comment, `SentBody.iceId`, and `iceId: null` in the two
// exact bodies). Contract (tester, S9):
//   - "Offered" = the menu (Confirm's prefetch, or the re-read after `menu_item_unavailable`) holds ≥ 1 `shake_ice`
//     item. Offered → `ChoiceGroup label="Shake ice" layout="row"` directly after the Shake group, options = the ice
//     items in menu order, label as stored, no "Surprise me"; testID `order-ice-group` on the group (radiogroup or the
//     element holding its radios); not offered → no group and no "Shake ice" text anywhere.
//   - Preselect: exactly one ice item when the screen opens → selected; never after a re-read.
//   - Summary: complete = tea, temperature, shake and (if offered) ice; `order-summary-shake` = "{shake} · {ice}" (I2)
//     or "{shake}" with no ice offered; incomplete lines in order: tea/shake missing → temperature missing → ice
//     missing "Choose ice for your shake to see the total." (I3); the price line only when complete.
//   - Place order with ice missing (offered) → "! Choose ice for your shake." (I4) under the group, Text with testID
//     `order-ice-error`, not a live region; the ice radiogroup's hint carries it; focus to the first incomplete group in
//     visual order tea → temperature → shake → ice; nothing sent.
//   - Body always carries `iceId` (chosen id, or null when not offered); "Try again" resends the same body.
//   - Ice tiles lock with the others while submitting and during the no-answer alert.
// Red before S9's code: no "Shake ice" radiogroup / `order-ice-group`; bodies lack `iceId`.
// ---------------------------------------------------------------------------------------------
describe('OrderScreen — 10 S9 shake ice (UX-AC-1..10, 22, 23, 26; AC-21)', () => {
  const ICE_W_ID = id(7);
  const ICE_WO_ID = id(8);
  const ICE_W = { id: ICE_W_ID, kind: 'shake_ice', code: 'with-ice', label: 'With ice' } as unknown as MenuItem;
  const ICE_WO = { id: ICE_WO_ID, kind: 'shake_ice', code: 'without-ice', label: 'Without ice' } as unknown as MenuItem;
  const ICE2: MenuItem[] = [...FULL_MENU, ICE_W, ICE_WO];
  const ICE1: MenuItem[] = [...FULL_MENU, ICE_WO];
  const I1 = 'Shake ice';
  const I3 = 'Choose ice for your shake to see the total.';
  const I4 = 'Choose ice for your shake.';
  const NEED_TEMP_TOTAL = 'Choose a tea temperature to see the total.';
  const iceGroup = () => screen.getByRole('radiogroup', { name: I1 });
  const iceRadios = () => within(iceGroup()).getAllByRole('radio');
  const labelsOf = (els: Array<{ props: Record<string, unknown> }>) => els.map((r) => r.props.accessibilityLabel);
  let a11y: ReturnType<typeof b9SpyA11y>;
  beforeEach(() => {
    a11y = b9SpyA11y();
  });
  const wait = async (ms: number) => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  };
  /** Accessible radiogroups in tree (= TalkBack) order, by name. */
  const groupOrder = () =>
    b9Walk()
      .filter((e) => e.node.props.accessibilityRole === 'radiogroup')
      .map((e) => e.node.props.accessibilityLabel as string);

  it('UX-AC-1: two ice items → "Shake ice" group (heading + radiogroup, testID order-ice-group) directly after Shake, tiles in menu order, nothing selected', async () => {
    await renderOrder({ menu: ICE2 });
    expect(iceGroup()).toBeOnTheScreen();
    expect(screen.getByText(I1)).toBeOnTheScreen(); // the visible heading
    expect(labelsOf(iceRadios())).toEqual(['With ice', 'Without ice']);
    for (const r of iceRadios()) expect(r).not.toBeChecked();
    expect(within(iceGroup()).queryByRole('radio', { name: /Surprise/ })).toBeNull();
    // testID on the group (Maestro): it holds exactly the ice radios.
    const byId = screen.getByTestId('order-ice-group');
    expect(labelsOf(within(byId).getAllByRole('radio'))).toEqual(['With ice', 'Without ice']);
    // Directly after Shake, before the summary (visual = TalkBack order).
    expect(groupOrder()).toEqual(['Tea flavor', 'Tea temperature', 'Shake', I1]);
    const text = renderedText();
    expect(text.indexOf(I1)).toBeGreaterThan(text.indexOf('Mango'));
    expect(text.indexOf(I1)).toBeLessThan(text.indexOf(NEED_BOTH));
    expect(text.indexOf('With ice')).toBeLessThan(text.indexOf('Without ice'));
  });

  it('UX-AC-2: one ice item at open → it is preselected (checked, ✓); the group is still shown', async () => {
    await renderOrder({ menu: ICE1 });
    expect(labelsOf(iceRadios())).toEqual(['Without ice']);
    expect(within(iceGroup()).getByRole('radio', { name: 'Without ice' })).toBeChecked();
    expect(within(iceGroup()).getAllByText('✓', { includeHiddenElements: true })).toHaveLength(1);
    // Complete after tea, temperature and shake only.
    await chooseAll();
    expect(summaryShake()).toHaveTextContent('Vanilla · Without ice', { exact: true });
    expectPriceLine();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(sent(0).iceId).toBe(ICE_WO_ID);
  });

  it('UX-AC-3 / AC-21: no ice item → no "Shake ice" text or group anywhere; summary "Vanilla"; body carries iceId: null (present)', async () => {
    await renderOrder({ menu: FULL_MENU });
    expect(screen.queryByRole('radiogroup', { name: I1 })).toBeNull();
    expect(screen.queryByTestId('order-ice-group', { includeHiddenElements: true })).toBeNull();
    expect(renderedText()).not.toMatch(/ice/i);
    expect(groupOrder()).toEqual(['Tea flavor', 'Tea temperature', 'Shake']);
    await chooseAll();
    expect(summaryShake()).toHaveTextContent('Vanilla', { exact: true });
    expectPriceLine();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    const body = sent(0);
    expect(Object.prototype.hasOwnProperty.call(body, 'iceId')).toBe(true);
    expect(body.iceId).toBeNull();
  });

  it('UX-AC-4: ice offered, everything but ice chosen → summary "Choose ice for your shake to see the total.", no price line; the earlier lines win when they apply', async () => {
    await renderOrder({ menu: ICE2 });
    await pick(teaGroup, 'Ginger');
    await pick(shakeGroup, 'Vanilla');
    // Temperature and ice missing → the temperature line (second rule) first.
    expect(shows(NEED_TEMP_TOTAL)).toBe(true);
    expect(shows(I3)).toBe(false);
    await pick(tempGroup, 'Hot');
    expect(shows(I3)).toBe(true);
    expect(shows(NEED_BOTH)).toBe(false);
    expect(shows(NEED_TEMP_TOTAL)).toBe(false);
    expect(screen.queryByTestId('order-price-line', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByTestId('order-summary-shake')).toBeNull();
    // Tea missing but ice chosen → the first rule.
    await screen.unmount();
    await renderOrder({ menu: ICE2 });
    await pick(iceGroup, 'With ice');
    await pick(shakeGroup, 'Vanilla');
    expect(shows(NEED_BOTH)).toBe(true);
    expect(shows(I3)).toBe(false);
  });

  it('UX-AC-5: Place order with ice missing → "! Choose ice for your shake." (order-ice-error) under the ice group, not live; hint on the group; focus once on "Shake ice"; nothing sent; picking clears it', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await wait(300);
    a11y.clear();
    await press(PLACE);
    const err = await screen.findByTestId('order-ice-error');
    expect(err).toHaveTextContent(I4, { exact: true });
    expect(screen.getAllByText('!', { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
    await wait(400);
    expect(mockInvoke).not.toHaveBeenCalled();
    const entries = b9TextEntries(I4);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some(b9InLiveRegion)).toBe(false); // focus-only, not a live region
    expect(iceGroup().props.accessibilityLabel).toBe(I1);
    expect(iceGroup().props.accessibilityHint).toBe(I4);
    expect(a11y.focused().filter((t) => t === I1)).toHaveLength(1);
    expect(a11y.announced()).toEqual([]);
    // Under the ice group: after the group's tiles, before the summary card.
    const text = renderedText();
    // (the first occurrence of I4 is the group's hint; the line is the last one)
    expect(text.lastIndexOf(I4)).toBeGreaterThan(text.indexOf('Without ice'));
    expect(text.lastIndexOf(I4)).toBeLessThan(text.indexOf(WILL_USE('E2E Center')));
    // No other group error.
    for (const other of [NEED_TEA, NEED_SHAKE, B8B_NEED_TEMP]) expect(screen.queryByText(other)).toBeNull();
    await pick(iceGroup, 'With ice');
    expect(screen.queryByTestId('order-ice-error')).toBeNull();
    expect(screen.queryByText(I4)).toBeNull();
    expect(iceGroup().props.accessibilityHint).toBeUndefined();
  });

  it('UX-AC-6: nothing chosen at Ice-2 → four errors under their groups in visual order, focus on Tea; shake + ice missing → focus on Shake', async () => {
    await renderOrder({ menu: ICE2 });
    await wait(300);
    a11y.clear();
    await press(PLACE);
    expect(await screen.findByText(NEED_TEA)).toBeOnTheScreen();
    expect(screen.getByText(B8B_NEED_TEMP)).toBeOnTheScreen();
    expect(screen.getByText(NEED_SHAKE)).toBeOnTheScreen();
    expect(screen.getByTestId('order-ice-error')).toHaveTextContent(I4, { exact: true });
    const text = renderedText();
    expect(text.indexOf(NEED_SHAKE)).toBeLessThan(text.lastIndexOf(I1));
    expect(text.lastIndexOf(I1)).toBeLessThan(text.lastIndexOf(I4));
    await wait(400);
    expect(a11y.focused().filter((t) => t === 'Tea flavor')).toHaveLength(1);
    expect(a11y.focused().filter((t) => t === I1)).toHaveLength(0);
    expect(mockInvoke).not.toHaveBeenCalled();
    await screen.unmount();

    await renderOrder({ menu: ICE2 });
    await pick(teaGroup, 'Ginger');
    await pick(tempGroup, 'Hot');
    await wait(300);
    a11y.clear();
    await press(PLACE);
    expect(await screen.findByText(NEED_SHAKE)).toBeOnTheScreen();
    expect(screen.getByTestId('order-ice-error')).toBeOnTheScreen();
    await wait(400);
    expect(a11y.focused().filter((t) => t === SHAKE_HEADING)).toHaveLength(1);
    expect(a11y.focused().filter((t) => t === I1)).toHaveLength(0);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('UX-AC-7 / AC-21: all chosen → order-summary-shake exactly "Vanilla · With ice", price line unchanged; the body carries the chosen iceId', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'With ice');
    expect(within(iceGroup()).getByRole('radio', { name: 'With ice' })).toBeChecked();
    expect(within(iceGroup()).getByRole('radio', { name: 'Without ice' })).not.toBeChecked();
    expect(summaryTea()).toHaveTextContent('Ginger · Hot', { exact: true });
    expect(summaryShake()).toHaveTextContent('Vanilla · With ice', { exact: true });
    expectPriceLine();
    expect(shows(I3)).toBe(false);
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    expect(sent(0)).toEqual({
      idempotencyKey: expect.stringMatching(UUID_V4),
      centerSlug: 'e2e-center',
      teaFlavorId: GINGER,
      surprise: false,
      temperatureId: HOT,
      shakeId: VANILLA,
      iceId: ICE_W_ID,
      scanToSubmitMs: expect.any(Number),
    });
  });

  it('AC-21: no answer → "Try again" resends the same key and body, iceId included; ice tiles locked meanwhile (UX-AC-10)', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'Without ice');
    answerNext(noAnswer());
    await press(PLACE);
    expect(await screen.findByText(NETWORK)).toBeOnTheScreen();
    const first = sent(0);
    expect(first.iceId).toBe(ICE_WO_ID);
    for (const r of iceRadios()) expect(r).toBeDisabled();
    await pick(iceGroup, 'With ice');
    expect(within(iceGroup()).getByRole('radio', { name: 'Without ice' })).toBeChecked();
    expect(within(iceGroup()).getByRole('radio', { name: 'With ice' })).not.toBeChecked();
    answerNext(ok(accepted()));
    await press(TRY_AGAIN);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(first);
  });

  it('UX-AC-10: while submitting, the ice tiles are disabled with the locked look (line fill, ink label, no opacity); the selected one keeps ✓', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'With ice');
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    for (const r of iceRadios()) expect(r).toBeDisabled();
    const unselected = within(iceGroup()).getByRole('radio', { name: 'Without ice' });
    const look = b9Flat(unselected as never);
    expect(look.backgroundColor).toBe(b9Colors.line);
    expect(look.opacity === undefined || look.opacity === 1).toBe(true);
    expect(b9Flat(within(unselected).getByText('Without ice') as never).color).toBe(b9Colors.ink);
    await pick(iceGroup, 'Without ice');
    expect(within(iceGroup()).getByRole('radio', { name: 'With ice' })).toBeChecked();
  });

  it('UX-AC-8: menu_item_unavailable with ice → the existing line, one re-read; the chosen ice item gone → nothing selected (no preselect after a re-read, even with one item left); ice still required', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'With ice');
    mockFetchMenu.mockImplementation(async () => [...FULL_MENU, ICE_WO]);
    answerNext(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    await press(PLACE);
    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    await waitFor(() => expect(mockFetchMenu).toHaveBeenCalledWith(CENTER_A));
    expect(mockFetchMenu).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(within(iceGroup()).queryByRole('radio', { name: 'With ice' })).toBeNull());
    expect(labelsOf(iceRadios())).toEqual(['Without ice']);
    expect(within(iceGroup()).getByRole('radio', { name: 'Without ice' })).not.toBeChecked();
    expect(within(shakeGroup()).getByRole('radio', { name: 'Vanilla' })).toBeChecked();
    expect(shows(I3)).toBe(true);
    await press(PLACE);
    expect(await screen.findByTestId('order-ice-error')).toHaveTextContent(I4, { exact: true });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    await pick(iceGroup, 'Without ice');
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    expect(sent(1).iceId).toBe(ICE_WO_ID);
    expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
  });

  it('UX-AC-9: a re-read with no ice item → the group disappears, ice no longer required; the order goes out with iceId: null', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'With ice');
    mockFetchMenu.mockImplementation(async () => FULL_MENU);
    answerNext(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    await press(PLACE);
    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByRole('radiogroup', { name: I1 })).toBeNull());
    expect(screen.queryByTestId('order-ice-group', { includeHiddenElements: true })).toBeNull();
    expect(summaryShake()).toHaveTextContent('Vanilla', { exact: true });
    expectPriceLine();
    answerLater();
    await press(PLACE);
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    expect(sent(1).iceId).toBeNull();
    expect(screen.queryByTestId('order-ice-error')).toBeNull();
  });

  it('ux §1.3: a re-read that adds ice where there was none → the group appears with nothing selected (one item, no preselect) and ice becomes required', async () => {
    await renderOrder({ menu: FULL_MENU });
    await chooseAll();
    mockFetchMenu.mockImplementation(async () => ICE1);
    answerNext(refuse(409, { ok: false, code: 'menu_item_unavailable' }));
    await press(PLACE);
    expect(await screen.findByText(UNAVAILABLE)).toBeOnTheScreen();
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: I1 })).toBeOnTheScreen());
    expect(within(iceGroup()).getByRole('radio', { name: 'Without ice' })).not.toBeChecked();
    expect(shows(I3)).toBe(true);
    await press(PLACE);
    expect(await screen.findByTestId('order-ice-error')).toHaveTextContent(I4, { exact: true });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it('UX-AC-22: TalkBack order Tea flavor → Tea temperature → Shake → Shake ice (each tile its own radio) → summary → Place order', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'With ice');
    const walk = b9Walk();
    const at = (pred: (e: B9Entry) => boolean) => walk.findIndex(pred);
    const iShakeGroup = at((e) => e.node.props.accessibilityRole === 'radiogroup' && e.node.props.accessibilityLabel === 'Shake');
    const iIceGroup = at((e) => e.node.props.accessibilityRole === 'radiogroup' && e.node.props.accessibilityLabel === I1);
    const iWith = at((e) => e.node.props.accessibilityRole === 'radio' && e.node.props.accessibilityLabel === 'With ice');
    const iWithout = at((e) => e.node.props.accessibilityRole === 'radio' && e.node.props.accessibilityLabel === 'Without ice');
    const iSummary = at((e) => e.node.props.testID === 'order-summary-shake');
    const iPlace = at((e) => e.node.props.accessibilityRole === 'button' && e.node.props.accessibilityLabel === PLACE);
    expect(iShakeGroup).toBeGreaterThanOrEqual(0);
    expect(iIceGroup).toBeGreaterThan(iShakeGroup);
    expect(iWith).toBeGreaterThan(iIceGroup);
    expect(iWithout).toBeGreaterThan(iWith);
    expect(iSummary).toBeGreaterThan(iWithout);
    expect(iPlace).toBeGreaterThan(iSummary);
    expect(within(iceGroup()).getByRole('radio', { name: 'With ice' }).props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
  });

  it('UX-AC-23: 320 dp × 200 % → each ice tile full width, ≥ 48 dp, label never truncated; in the scroll flow', async () => {
    b9SmallLargeFont();
    await renderOrder({ menu: ICE2 });
    for (const r of iceRadios()) {
      const look = b9Flat(r as never);
      expect(look.flexBasis === '100%' || look.width === '100%' || look.alignSelf === 'stretch').toBe(true);
      expect(b9MinHeight(r as never)).toBeGreaterThanOrEqual(48);
    }
    for (const label of ['With ice', 'Without ice', I1]) {
      const entry = b9TextEntries(label)[0];
      expect(entry).toBeDefined();
      expect(entry!.node.props.numberOfLines).toBeUndefined();
      expect(b9InScroll(entry!)).toBe(true);
    }
  });

  it('UX-AC-26: ice text is plain ink, never coloured or iconised (tile label, summary line); no ice glyph anywhere', async () => {
    await renderOrder({ menu: ICE2 });
    await chooseAll();
    await pick(iceGroup, 'With ice');
    expect(b9Flat(within(iceGroup()).getByText('Without ice') as never).color).toBe(b9Colors.ink);
    expect(b9Flat(summaryShake() as never).color).toBe(b9Colors.ink);
    expect(renderedText()).not.toMatch(/[❄❅❆🧊]/u);
    // The only glyph in the ice group is the hidden ✓ of the selected tile.
    const walk = b9Walk(); // one walk: ancestor identity holds within one toJSON()
    const group = walk.find((e) => e.node.props.accessibilityRole === 'radiogroup' && e.node.props.accessibilityLabel === I1);
    expect(group).toBeDefined();
    const glyphs = walk.filter((e) => e.node.type === 'Text' && ['✓', '❄'].includes(b9OwnText(e.node)) && e.ancestors.includes(group!.node));
    expect(glyphs.map((e) => b9OwnText(e.node))).toEqual(['✓']);
    for (const g of glyphs) expect(b9Hidden(g)).toBe(true);
  });
});

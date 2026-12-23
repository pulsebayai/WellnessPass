// 07-B B9 — `GuestVisitSheet` (spec-07b UX §B0, §B2, §B3, §B4; UX-AC-B2, B3, B5 (sheet half), B6, B7, B8, B9, B15
// (jest order), B20/B21 (sheet part); FR-B6; API "Mobile client contract (staff app)"; D-29 amended, D-48, D-51, D-53;
// Q-B1 (a), Q-B2 (a); plan-07b B9).
// Contract (tester, B9; the plan names the props, these details are pinned here):
//   - `GuestVisitSheet({ centerId, centerName, online, onAdded, onClose, onAccess })`, named export of
//     components/queue/GuestVisitSheet.tsx, built on the shared `BottomSheet` (mounted to open, unmounted to close; the
//     host mounts it). It reads the menu through the REAL `lib/menu` `fetchMenu(centerId)` (here: the `menu_items`
//     double of `lib/supabase`) and sends through the REAL `useQueueAction` → `lib/queue` `invokeQueueAction` (here:
//     `supabase.functions.invoke` double), key from `expo` `uuid.v4()` made on the press.
//   - Request body keys exactly `action, idempotencyKey, centerId, teaFlavorId, surprise, temperatureId, shakeId, iceId`
//     (10 O-2 (a): `iceId` always sent, null when the centre offers no ice),
//     `action:'guest'`, `centerId` = the prop (never a param: the sheet reads no route params, D-51), `teaFlavorId`
//     sent as null (never omitted) with "Surprise me".
//   - Keys (D-48, Q-B2 (a)): no answer → "Try again" re-sends the SAME key and body; "Change drinks", any definite
//     answer and closing drop the key; a re-mounted sheet always starts with a new key.
//   - Callbacks: choose-phase close → `onClose({ unconfirmed: false })`; close while the no-answer alert shows →
//     `onClose({ unconfirmed: true })`; leaving the result (Done, Close, hardware back, scrim) →
//     `onAdded({ visitId, tokenNo })` from the 200 body, once (never while the result is still showing); at the 200
//     itself `onCreated({ visitId, tokenNo })` once, before the result (designer ruling 15 Dec, §B2.5); access codes →
//     `onAccess(code)` once.
//   - Copy (UX §B2–§B4) verbatim; refusal lines focused, never in a live region; result values from the 200 body only.
// Loading: the module is new in B9, so every test loads it itself through a non-literal specifier (06 W1 rule):
// before the builder's pass each test fails alone with "Cannot find module './GuestVisitSheet'", never the suite,
// and `typecheck` stays green.
// Lessons applied: jest.clearAllMocks in beforeEach; host-tree order walks; includeHiddenElements for glyphs; await
// unmount; no JSON.stringify of the tree; netinfo mocked.
type Answer = { data: unknown; error: unknown };
type ReadResult = { data: unknown; error: unknown };

const mockDb = {
  menu: [] as Record<string, unknown>[],
  /** One-shot answers for the next `menu_items` reads (FIFO); default = the current menu. */
  menuNext: [] as Array<() => Promise<ReadResult>>,
  menuReads: 0,
  menuEq: [] as unknown[][],
  otherTables: [] as string[],
};
const mockInvoke = jest.fn<Promise<Answer>, [string, { body?: Record<string, unknown> } | undefined]>();

jest.mock('../../lib/supabase', () => {
  const builder = (table: string) => {
    const run = (): Promise<ReadResult> => {
      if (table === 'menu_items') {
        mockDb.menuReads += 1;
        const once = mockDb.menuNext.shift();
        if (once) return once();
        return Promise.resolve({ data: mockDb.menu.map((r) => ({ ...r })), error: null });
      }
      mockDb.otherTables.push(table);
      return Promise.resolve({ data: null, error: { message: `unexpected table ${table}` } });
    };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte']) {
      b[m] = () => b;
    }
    b.eq = (...a: unknown[]) => {
      if (table === 'menu_items') mockDb.menuEq.push(a);
      return b;
    };
    b.maybeSingle = () => run();
    b.single = () => run();
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => run().then(res, rej);
    return b;
  };
  return {
    supabase: {
      from: (table: string) => builder(table),
      rpc: jest.fn(() => {
        throw new Error('no rpc expected');
      }),
      functions: { invoke: (name: string, opts?: { body?: Record<string, unknown> }) => mockInvoke(name, opts) },
      auth: { signOut: jest.fn(async () => ({ error: null })) },
    },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
  };
});

jest.mock('expo-router', () => {
  const nav = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    useIsFocused: jest.fn(() => true),
    useFocusEffect: jest.fn(),
    useLocalSearchParams: jest.fn(() => ({ centerId: 'ffffffff-0000-4000-8000-00000000000f', token: '099' })),
    useGlobalSearchParams: jest.fn(() => ({ centerId: 'ffffffff-0000-4000-8000-00000000000f', token: '099' })),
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

let mockUuidN = 0;
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  uuid: {
    v4: () => {
      mockUuidN += 1;
      return `99999999-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
    },
  },
}));

import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import * as ExpoRouter from 'expo-router';
import type { ComponentType, ReactElement } from 'react';
import { AccessibilityInfo, StyleSheet, Vibration } from 'react-native';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

type AccessCode = 'forbidden' | 'center_inactive' | 'unauthorized' | 'pin_change_required';
type SheetProps = {
  centerId: string;
  centerName: string;
  online: boolean;
  /** Designer ruling 15 Dec (B9 gap, §B2.5): once, synchronously at the 200, before the result shows. */
  onCreated?(r: { visitId: string; tokenNo: number }): void;
  onAdded(r: { visitId: string; tokenNo: number }): void;
  onClose(r: { unconfirmed: boolean }): void;
  onAccess(code: AccessCode): void;
};
/** Non-literal specifier: a missing module fails the calling test only (06 W1 rule). */
const SHEET_MODULE = ['.', 'GuestVisitSheet'].join('/');
const loadSheet = (): ComponentType<SheetProps> =>
  jest.requireActual<{ GuestVisitSheet: ComponentType<SheetProps> }>(SHEET_MODULE).GuestVisitSheet;

const T0 = new Date('2026-12-15T06:30:00.000Z').getTime(); // 12:00 IST
const CENTER = '11111111-0000-4000-8000-000000000001';
const pad = (n: number) => String(n).padStart(12, '0');
const itemId = (n: number) => `66666666-0000-4000-8000-${pad(n)}`;
const GUEST_VISIT = '22222222-0000-4000-8000-000000000015';
const item = (n: number, kind: 'tea_flavor' | 'tea_temperature' | 'shake', label: string) => ({
  id: itemId(n),
  kind,
  code: label.toLowerCase(),
  label,
});
const GINGER = item(1, 'tea_flavor', 'Ginger');
const LEMON = item(2, 'tea_flavor', 'Lemon');
const HOT = item(11, 'tea_temperature', 'Hot');
const COLD = item(12, 'tea_temperature', 'Cold');
const WARM = item(13, 'tea_temperature', 'Warm');
const VANILLA = item(21, 'shake', 'Vanilla');
const MANGO = item(22, 'shake', 'Mango');
/** As the fixture menu: two temperatures (T-B3), so nothing is preselected. */
const MENU2 = [GINGER, LEMON, HOT, COLD, VANILLA, MANGO];
/** One temperature: it is preselected when the menu first loads. */
const MENU1 = [GINGER, LEMON, WARM, VANILLA, MANGO];

const SURPRISE_LABEL = 'Surprise me, we pick a tea flavor for you';
const INTRO = 'For a walk-in without a membership. Collect cash first; no credit is used.';
const NEED_BOTH = 'Choose a tea and a shake to see the order.';
const NEED_TEMP_SUMMARY = 'Choose a tea temperature to see the order.';
const PAYS = 'Guest pays in cash at the counter.';
const READ_OUT = 'Read this out to the guest. Their tea joins the tea queue now; the token shows on the TV.';
const NO_ANSWER = "We couldn't confirm the guest visit. Try again to check.";
const UNREADABLE = "We couldn't read the answer. The guest may already be in the queue. Check the Tea queue before adding them again.";
const OFFLINE_LINE = 'Connect to the internet to add a guest.';
const UNAVAILABLE = "That choice isn't available now. Choose another.";
const RATE = 'Too many changes in a short time. Wait a minute and try again.';
const GENERIC = "We couldn't add the guest visit. Try again.";
const NO_MENU = "E2E Center hasn't set up its drink menu yet. Ask your center admin.";
const MENU_FAILED = "We couldn't load the menu.";
const BODY_KEYS = ['action', 'idempotencyKey', 'centerId', 'teaFlavorId', 'surprise', 'temperatureId', 'shakeId', 'iceId'];

// ---------- answers (supabase-js shapes) ----------
const okGuest = (
  over: Partial<{ tokenNo: number; flavorId: string; label: string; temperatureLabel: string; surprise: boolean; shakeId: string; shakeLabel: string }> = {},
): Answer => ({
  data: {
    ok: true,
    visitId: GUEST_VISIT,
    centerId: CENTER,
    tokenNo: over.tokenNo ?? 15,
    serviceDay: '2026-12-15',
    acceptedAt: new Date(T0).toISOString(),
    tea: {
      orderId: '33333333-0000-4000-8000-000000000015',
      state: 'queued',
      flavorId: over.flavorId ?? GINGER.id,
      label: over.label ?? 'Ginger',
      temperatureLabel: over.temperatureLabel ?? 'Hot',
      surprise: over.surprise ?? false,
    },
    shake: {
      orderId: '44444444-0000-4000-8000-000000000015',
      state: 'locked',
      shakeId: over.shakeId ?? VANILLA.id,
      label: over.shakeLabel ?? 'Vanilla',
    },
  },
  error: null,
});
const refusal = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({
  data: null,
  error: new FunctionsHttpError(
    new Response(JSON.stringify({ ok: false, code, ...extra }), { status, headers: { 'Content-Type': 'application/json' } }),
  ),
});
const serverError = (): Answer => ({
  data: null,
  error: new FunctionsHttpError(
    new Response(JSON.stringify({ ok: false, code: 'error' }), { status: 500, headers: { 'Content-Type': 'application/json' } }),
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
const bodyOf = (n: number) => mockInvoke.mock.calls[n]![1]?.body as Record<string, unknown>;
const holdNextMenu = () => {
  const d = deferred<ReadResult>();
  mockDb.menuNext.push(() => d.promise);
  return d;
};
const failNextMenu = () => mockDb.menuNext.push(() => Promise.resolve({ data: null, error: { message: 'read failed' } }));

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
const settle = async <T,>(d: Deferred<T>, v: T) => {
  await act(async () => {
    d.resolve(v);
  });
  await flush();
};

// ---------- tree helpers ----------
const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const minH = (el: unknown) => {
  const st = flat(el);
  return Number(st.minHeight ?? st.height ?? 0);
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
/** Readable text of a focused ref from its `props.children` only (as CancelSheet.test.tsx), never its other props. */
const childrenText = (t: unknown): string => {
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
/**
 * Text a focused container shows: its `props.children`, plus the `text` prop of nested elements (e.g. an `ErrorLine
 * text=…` child). The focused node's own props (role, hint, label) never count.
 */
const nodeText = (t: unknown): string => {
  const n = t as { props?: Record<string, unknown> } | null;
  if (!n || !n.props) return '';
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
    else if (c && typeof c === 'object' && 'props' in c) {
      const p = (c as { props: Record<string, unknown> }).props;
      if (typeof p.text === 'string') out.push(p.text);
      walk(p.children);
    }
  };
  walk(n.props.children);
  return out.join(' ').replace(/\s+/g, ' ').trim();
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
const modalOf = (el: unknown): HostNode | null => ancestors(el).find((n) => n.type === 'Modal') ?? null;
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
const ascending = (root: unknown, els: unknown[]) => {
  const ord = orderOf(root);
  const idx = els.map((e) => ord(e));
  expect(idx.every((i) => i >= 0)).toBe(true);
  expect([...idx].sort((a, b) => a - b)).toEqual(idx);
};
const disabledOf = (el: unknown) =>
  Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean } | undefined)?.disabled) ||
  Boolean((el as HostNode).props.disabled);
const checkedOf = (el: unknown) => Boolean(((el as HostNode).props.accessibilityState as { checked?: boolean } | undefined)?.checked);
const HIDDEN_OK = { includeHiddenElements: true } as const;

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
const focusedOn = (copy: string) => focusNodes().some((n) => nodeText(n).includes(copy) || nodeLabel(n).includes(copy));
const announced = (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m));

// ---------- sheet ----------
const onCreated = jest.fn();
const onAdded = jest.fn();
const onClose = jest.fn();
const onAccess = jest.fn();
let Sheet: ComponentType<SheetProps>;
const sheet = (over: Partial<SheetProps> = {}): ReactElement => (
  <Sheet centerId={CENTER} centerName="E2E Center" online onCreated={onCreated} onAdded={onAdded} onClose={onClose} onAccess={onAccess} {...over} />
);
const openSheet = async (over: Partial<SheetProps> = {}) => {
  Sheet = loadSheet();
  await render(sheet(over));
  await flush();
};
const setOnline = async (online: boolean) => {
  await screen.rerender(sheet({ online }));
  await flush();
};

const radio = (name: string) => screen.getByRole('radio', { name });
const group = (name: string) => screen.getByRole('radiogroup', { name });
const submitButton = () => screen.getByTestId('guest-submit');
const choose = async (...names: string[]) => {
  for (const n of names) await press(radio(n));
};
const submit = async () => press(submitButton());
const sheetModal = () => modalOf(screen.getByTestId('guest-sheet'));
const inSheet = (els: unknown[]) => {
  const m = sheetModal();
  return els.find((e) => modalOf(e) === m);
};
const closeButton = () => inSheet(screen.getAllByRole('button', { name: 'Close' }));
const cancelButton = () => screen.getByRole('button', { name: 'Cancel' });
const scrim = () => inSheet(screen.getAllByTestId('bottom-sheet-scrim'));
const hardwareBack = async () => {
  const m = sheetModal();
  expect(m).not.toBeNull();
  await act(async () => {
    (m!.props.onRequestClose as () => void)();
  });
  await flush();
};
type CloseWay = 'Cancel' | 'Close' | 'back' | 'scrim';
const closeBy = async (how: CloseWay | 'Done') => {
  if (how === 'Done') await press(screen.getByTestId('guest-done'));
  else if (how === 'Cancel') await press(cancelButton());
  else if (how === 'Close') await press(closeButton());
  else if (how === 'scrim') await press(scrim());
  else await hardwareBack();
};

/** The alert/refusal line shows inside the sheet, before the primary in tree order, focused, not a live region. */
const expectAlertLine = (copy: string) => {
  const line = screen.getByText(copy);
  expect(modalOf(line)).toBe(sheetModal());
  expect(inLiveRegion(line)).toBe(false);
  expect(focusedOn(copy)).toBe(true);
  return line;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockDb.menu = MENU2;
  mockDb.menuNext = [];
  mockDb.menuReads = 0;
  mockDb.menuEq = [];
  mockDb.otherTables = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async () => {
    throw new Error('unexpected queue-action call');
  });
  mockUuidN = 0;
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

describe('GuestVisitSheet — UX-AC-B2 content and TalkBack order', () => {
  it('title, Close, intro, three groups (Surprise me last, heading "Shake", no credit text), summary, primary, Cancel; one menu read of the prop center', async () => {
    await openSheet();
    expect(screen.getByTestId('guest-sheet')).toBeOnTheScreen();
    const title = screen.getByRole('header', { name: 'Add a guest' });
    const close = closeButton();
    const intro = screen.getByText(INTRO);
    const tea = group('Tea flavor');
    const temp = group('Tea temperature');
    const shake = group('Shake');
    const summary = screen.getByText(NEED_BOTH);
    const primary = submitButton();
    const cancel = cancelButton();

    expect(within(tea).getAllByRole('radio').map((r) => r.props.accessibilityLabel)).toEqual(['Ginger', 'Lemon', SURPRISE_LABEL]);
    expect(textOf(radio(SURPRISE_LABEL))).toContain('Surprise me');
    expect(textOf(radio(SURPRISE_LABEL))).toContain('We pick a flavor for you');
    expect(within(temp).getAllByRole('radio').map((r) => r.props.accessibilityLabel)).toEqual(['Hot', 'Cold']);
    expect(within(shake).getAllByRole('radio').map((r) => r.props.accessibilityLabel)).toEqual(['Vanilla', 'Mango']);
    expect(screen.getByText('Shake')).toBeOnTheScreen(); // the visible heading is plain 'Shake'
    expect(screen.queryByText(/uses 1 credit/, HIDDEN_OK)).toBeNull();
    // 09 vacuity guard: the guest sheet never shows the member price line.
    expect(screen.queryByText(/Tea \+ Shake Combo|1 Credit/, HIDDEN_OK)).toBeNull();
    expect(screen.queryByTestId('order-price-line', HIDDEN_OK)).toBeNull();
    expect(screen.queryByText(/credit will be used|Shakes left/, HIDDEN_OK)).toBeNull();
    expect(primary.props.accessibilityRole).toBe('button');
    expect(textOf(primary)).toBe('Add guest visit');

    // Everything sits in the sheet's Modal, in TalkBack (= tree) order.
    const modal = modalOf(title);
    expect(modal).not.toBeNull();
    for (const el of [close, intro, tea, temp, shake, summary, primary, cancel]) expect(modalOf(el)).toBe(modal);
    ascending(modal, [title, close, intro, tea, temp, shake, summary, primary, cancel]);

    // One menu read, scoped by the prop center (never a param: no route params are read, D-51).
    expect(mockDb.menuReads).toBe(1);
    expect(mockDb.menuEq).toContainEqual(['center_id', CENTER]);
    expect(ExpoRouter.useLocalSearchParams).not.toHaveBeenCalled();
    expect(ExpoRouter.useGlobalSearchParams).not.toHaveBeenCalled();
    expect(requests()).toBe(0);

    // Focus starts on the title (BottomSheet).
    await advance(300);
    expect(focusNodes().some((n) => childrenText(n) === 'Add a guest')).toBe(true);
    await screen.unmount();
  });
});

describe('GuestVisitSheet — UX-AC-B2 preselection (one temperature / two)', () => {
  it('two temperatures (fixture menu): nothing preselected; no flavor ever preselected', async () => {
    await openSheet();
    for (const name of ['Ginger', 'Lemon', SURPRISE_LABEL, 'Hot', 'Cold', 'Vanilla', 'Mango']) expect(checkedOf(radio(name))).toBe(false);
  });

  it('one temperature: it is preselected; flavor and shakes are not', async () => {
    mockDb.menu = MENU1;
    await openSheet();
    expect(checkedOf(radio('Warm'))).toBe(true);
    for (const name of ['Ginger', 'Lemon', SURPRISE_LABEL, 'Vanilla', 'Mango']) expect(checkedOf(radio(name))).toBe(false);
  });

  it('summary: temperature missing → its line; all three → "{tea} · {temp} — tea", "{shake} — shake", "Guest pays in cash at the counter."', async () => {
    await openSheet();
    await choose('Ginger', 'Vanilla');
    expect(screen.getByText(NEED_TEMP_SUMMARY)).toBeOnTheScreen();
    await choose('Hot');
    expect(screen.queryByText(NEED_TEMP_SUMMARY)).toBeNull();
    expect(screen.queryByText(NEED_BOTH)).toBeNull();
    const l1 = screen.getByText('Ginger · Hot — tea');
    const l2 = screen.getByText('Vanilla — shake');
    const l3 = screen.getByText(PAYS);
    ascending(sheetModal(), [group('Shake'), l1, l2, l3, submitButton()]);
    expect(requests()).toBe(0);
  });
});

describe('GuestVisitSheet — UX-AC-B3 validation', () => {
  it('nothing chosen → no request; errors under their groups, not live regions; focus to the Tea flavor group', async () => {
    await openSheet();
    await advance(300);
    sendEvent.mockClear();
    setFocus.mockClear();
    await submit();
    await advance(300);
    expect(requests()).toBe(0);
    const teaErr = screen.getByText('Choose a tea flavor.');
    const tempErr = screen.getByText('Choose a tea temperature.');
    const shakeErr = screen.getByText('Choose a shake.');
    for (const e of [teaErr, tempErr, shakeErr]) expect(inLiveRegion(e)).toBe(false);
    ascending(sheetModal(), [group('Tea flavor'), teaErr, group('Tea temperature'), tempErr, group('Shake'), shakeErr, submitButton()]);
    const nodes = focusNodes();
    expect(nodes.length).toBeGreaterThanOrEqual(1);
    expect(nodeLabel(nodes[0])).toBe('Tea flavor');
    expect(announced()).toEqual([]);
  });
});

describe('GuestVisitSheet — UX-AC-B5 result', () => {
  it('200 (surprise, labels from the body) → "Guest visit added", token block "Guest token 0 1 5" focused once, no live region, lines, one 40 ms vibration', async () => {
    mockDb.menu = MENU1;
    await openSheet();
    await choose(SURPRISE_LABEL, 'Vanilla');
    answerNext(okGuest({ label: 'Ginger', temperatureLabel: 'Warm', surprise: true, shakeLabel: 'Vanilla' }));
    await submit();
    await advance(1000);

    expect(screen.getByRole('header', { name: 'Guest visit added' })).toBeOnTheScreen();
    expect(screen.queryByText('Add a guest')).toBeNull();
    const token = screen.getByTestId('guest-token');
    expect(token.props.accessible).toBe(true);
    expect(token.props.accessibilityLabel).toBe('Guest token 0 1 5');
    expect(textOf(token)).toContain('GUEST TOKEN');
    const digits = within(token).getByText('015');
    expect(digits.props.maxFontSizeMultiplier).toBe(1.5);
    expect(inLiveRegion(token)).toBe(false);
    expect(focusNodes().filter((n) => nodeLabel(n) === 'Guest token 0 1 5')).toHaveLength(1);
    expect(screen.getByText(READ_OUT)).toBeOnTheScreen();
    expect(screen.getByText('Ginger (surprise) · Warm · Vanilla')).toBeOnTheScreen();
    expect(announced()).toEqual([]);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(40);
    // The choices are gone (content replaced in place). The host got only `onCreated` (suppression from the 200,
    // §B2.5 ruling), exactly once; `onAdded` waits for leaving the result.
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith({ visitId: GUEST_VISIT, tokenNo: 15 });
    expect(onAdded).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(requests()).toBe(1);
  });

  it('result order (UX-AC-B15 second half): title → token → read-out line → order line → Done', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(okGuest());
    await submit();
    const title = screen.getByRole('header', { name: 'Guest visit added' });
    ascending(modalOf(title), [
      title,
      screen.getByTestId('guest-token'),
      screen.getByText(READ_OUT),
      screen.getByText('Ginger · Hot · Vanilla'),
      screen.getByTestId('guest-done'),
    ]);
    expect(textOf(screen.getByTestId('guest-done'))).toBe('Done');
  });

  it.each<CloseWay | 'Done'>(['Done', 'Close', 'back', 'scrim'])('%s on the result → onAdded({visitId, tokenNo}) once, never an unconfirmed close', async (how) => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(okGuest({ tokenNo: 15 }));
    await submit();
    expect(screen.getByTestId('guest-token')).toBeOnTheScreen();
    await closeBy(how);
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onAdded).toHaveBeenCalledWith({ visitId: GUEST_VISIT, tokenNo: 15 });
    expect(onClose).not.toHaveBeenCalledWith({ unconfirmed: true });
    expect(onAccess).not.toHaveBeenCalled();
    expect(requests()).toBe(1);
  });
});

describe('GuestVisitSheet — UX-AC-B6 single request and busy', () => {
  it('double press → exactly one call, the 7 keys, action guest, centerId = prop; while out: "Adding…" busy, tiles locked, Cancel/Close/back/scrim do nothing', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    const held = holdNext();
    await submit();
    await press(submitButton());
    expect(requests()).toBe(1);
    expect(mockInvoke.mock.calls[0]![0]).toBe('queue-action');
    const body = bodyOf(0);
    expect(Object.keys(body).sort()).toEqual([...BODY_KEYS].sort());
    expect(body).toEqual({
      action: 'guest',
      idempotencyKey: '99999999-0000-4000-8000-000000000001',
      centerId: CENTER,
      teaFlavorId: GINGER.id,
      surprise: false,
      temperatureId: HOT.id,
      shakeId: VANILLA.id,
      iceId: null,
    });

    const busy = submitButton();
    expect(textOf(busy)).toContain('Adding…');
    expect((busy.props.accessibilityState as { busy?: boolean }).busy).toBe(true);
    expect(disabledOf(busy)).toBe(true);
    for (const r of screen.getAllByRole('radio')) expect(disabledOf(r)).toBe(true);
    await press(radio('Lemon'));
    expect(checkedOf(radio('Ginger'))).toBe(true);
    expect(checkedOf(radio('Lemon'))).toBe(false);
    await press(cancelButton());
    await press(closeButton());
    await press(scrim());
    await hardwareBack();
    expect(screen.getByTestId('guest-sheet')).toBeOnTheScreen();
    expect(onClose).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(requests()).toBe(1);

    await settle(held, okGuest());
    expect(screen.getByTestId('guest-token')).toBeOnTheScreen();
    expect(requests()).toBe(1);
  });

  it('"Surprise me" → teaFlavorId sent as null (present, never omitted), surprise true', async () => {
    await openSheet({ centerId: '11111111-0000-4000-8000-0000000000aa' });
    await choose(SURPRISE_LABEL, 'Cold', 'Mango');
    answerNext(okGuest({ surprise: true, temperatureLabel: 'Cold', shakeId: MANGO.id, shakeLabel: 'Mango' }));
    await submit();
    const body = bodyOf(0);
    expect(Object.keys(body).sort()).toEqual([...BODY_KEYS].sort());
    expect('teaFlavorId' in body).toBe(true);
    expect(body.teaFlavorId).toBeNull();
    expect(body.surprise).toBe(true);
    expect(body.centerId).toBe('11111111-0000-4000-8000-0000000000aa');
    expect(mockDb.menuEq).toContainEqual(['center_id', '11111111-0000-4000-8000-0000000000aa']);
  });
});

describe('GuestVisitSheet — UX-AC-B7 no answer: same key on Try again, new key after Change drinks, nothing on close', () => {
  it('timeout → alert focused, Try again (same key + body) and Change drinks (new key); choices locked until one is pressed', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    holdNext(); // never answers: the client's 10 s limit is "no answer"
    await submit();
    await advance(10_000);
    await advance(300);
    expectAlertLine(NO_ANSWER);
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    const change = screen.getByTestId('guest-change-drinks');
    expect(textOf(change)).toBe('Change drinks');
    expect(change.props.accessibilityRole).toBe('button');
    expect(minH(tryAgain)).toBeGreaterThanOrEqual(56);
    expect(minH(change)).toBeGreaterThanOrEqual(48);
    for (const r of screen.getAllByRole('radio')) expect(disabledOf(r)).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    answerNext(network());
    await press(tryAgain);
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));
    expect(screen.getByText(NO_ANSWER)).toBeOnTheScreen();

    await press(screen.getByTestId('guest-change-drinks'));
    for (const r of screen.getAllByRole('radio')) expect(disabledOf(r)).toBe(false);
    expect(checkedOf(radio('Ginger'))).toBe(true);
    expect(requests()).toBe(2);
    answerNext(okGuest());
    await submit();
    expect(requests()).toBe(3);
    const third = bodyOf(2);
    expect(third.idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
    const withoutKey = (b: Record<string, unknown>) => Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'idempotencyKey'));
    expect(withoutKey(third)).toEqual(withoutKey(bodyOf(0)));
    expect(screen.getByTestId('guest-token')).toBeOnTheScreen();
  });

  it('5xx (e.g. the daily token cap, Q-B1 (a)) is no answer too: same alert, Try again re-sends the same key', async () => {
    await openSheet();
    await choose('Lemon', 'Cold', 'Mango');
    answerNext(serverError());
    await submit();
    await advance(300);
    expectAlertLine(NO_ANSWER);
    answerNext(serverError());
    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));
    expect(screen.getByText(NO_ANSWER)).toBeOnTheScreen();
    expect(screen.queryByText(GENERIC)).toBeNull();
  });

  it('offline while the alert shows: Try again disabled with the offline line, pressing sends nothing', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(network());
    await submit();
    await setOnline(false);
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    expect(disabledOf(tryAgain)).toBe(true);
    expect(screen.getByText(OFFLINE_LINE)).toBeOnTheScreen();
    await press(tryAgain);
    expect(requests()).toBe(1);
    await setOnline(true);
    expect(disabledOf(screen.getByRole('button', { name: 'Try again' }))).toBe(false);
  });

  it.each<CloseWay>(['Cancel', 'Close', 'back', 'scrim'])('%s while the no-answer alert shows → onClose({unconfirmed:true}), no request', async (how) => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(network());
    await submit();
    expect(screen.getByText(NO_ANSWER)).toBeOnTheScreen();
    await closeBy(how);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith({ unconfirmed: true });
    expect(onAdded).not.toHaveBeenCalled();
    expect(requests()).toBe(1);
  });

  it('a re-mounted sheet (reopened) never reuses the dropped key', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(network());
    await submit();
    await closeBy('Cancel');
    await screen.unmount();
    await render(sheet());
    await flush();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(okGuest());
    await submit();
    expect(requests()).toBe(2);
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
  });

  // B14 review N-1 (owner 16 Dec: fix now; designer §B4 row "Answer unreadable", commit 7172d19). A 2xx whose body
  // the app cannot read (no `visitId`/`tokenNo`) is a definite answer for `useQueueAction` (key dropped), so any resend
  // would carry a NEW key: if the server committed, a duplicate guest. In that one state the sheet shows its own alert
  // (focused once, not a live region), no footer button at all (no "Try again", "Change drinks", "Add guest visit",
  // "Cancel"), the choices stay locked, and the header "Close", hardware back or the scrim give
  // `onClose({unconfirmed:true})` (the Queue's existing notice).
  it.each<[string, CloseWay, Answer]>([
    ['body {ok:true}', 'Close', { data: { ok: true }, error: null }],
    ['body without tokenNo', 'back', { data: { ok: true, visitId: GUEST_VISIT }, error: null }],
    ['body without visitId', 'scrim', { data: { ok: true, tokenNo: 15 }, error: null }],
  ])('UX-AC-B7 unreadable 200 (%s): answer-unreadable alert, no footer button, header Close only → onClose({unconfirmed:true}) via %s, no second request', async (_name, how, answer) => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    await advance(300);
    sendEvent.mockClear();
    setFocus.mockClear();
    answerNext(answer);
    await submit();
    await advance(300);
    expect(requests()).toBe(1);

    // Its own alert: in the sheet, not a live region, focused exactly once; the no-answer line is not shown.
    expectAlertLine(UNREADABLE);
    expect(focusNodes().filter((n) => nodeText(n).includes(UNREADABLE) || nodeLabel(n).includes(UNREADABLE))).toHaveLength(1);
    expect(screen.queryByText(NO_ANSWER)).toBeNull();
    expect(screen.getByRole('header', { name: 'Add a guest' })).toBeOnTheScreen();
    expect(screen.queryByTestId('guest-token')).toBeNull();
    expect(onCreated).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    expect(announced()).toEqual([]);

    // No footer button at all: no "Try again", "Change drinks", "Add guest visit" or "Cancel".
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText('Try again', { exact: true })).toBeNull();
    expect(screen.queryByTestId('guest-change-drinks')).toBeNull();
    expect(screen.queryByText('Change drinks')).toBeNull();
    expect(screen.queryByTestId('guest-submit')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add guest visit' })).toBeNull();
    expect(screen.queryByText('Add guest visit')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByText('Cancel')).toBeNull();
    // The only button in the sheet is the header "Close" (one, never a second footer "Close").
    const m = sheetModal();
    const sheetButtons = screen.queryAllByRole('button').filter((b) => modalOf(b) === m);
    expect(sheetButtons.map((b) => nodeLabel(b))).toEqual(['Close']);
    // Choices stay locked: nothing returns the sheet to the choose phase.
    for (const r of screen.queryAllByRole('radio')) expect(disabledOf(r)).toBe(true);
    await advance(10_000);
    expect(requests()).toBe(1);

    // Closing gives the Queue its unconfirmed notice; nothing was added.
    await closeBy(how);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith({ unconfirmed: true });
    expect(onCreated).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(onAccess).not.toHaveBeenCalled();
    expect(requests()).toBe(1);
  });

  it.each<CloseWay>(['Cancel', 'Close', 'back', 'scrim'])('%s in the choose phase → onClose({unconfirmed:false}), nothing sent', async (how) => {
    await openSheet();
    await choose('Ginger');
    await closeBy(how);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith({ unconfirmed: false });
    expect(requests()).toBe(0);
  });
});

describe('GuestVisitSheet — UX-AC-B8 refusals', () => {
  const answerTo = async (a: Answer) => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(a);
    await submit();
    await advance(300);
  };

  it.each<[string, Answer, string]>([
    ['rate_limited', refusal(429, 'rate_limited'), RATE],
    ['invalid_request', refusal(400, 'invalid_request'), GENERIC],
    ['idempotency_conflict', refusal(409, 'idempotency_conflict'), GENERIC],
    ['an unknown code', refusal(409, 'something_new'), GENERIC],
    ['invalid_order', refusal(400, 'invalid_order'), 'Choose a tea and a shake.'],
  ])('%s → its line above the primary, focused; choices unlocked; the next press sends a new key', async (_name, answer, copy) => {
    await answerTo(answer);
    const line = expectAlertLine(copy);
    ascending(sheetModal(), [line, submitButton()]);
    for (const r of screen.getAllByRole('radio')) expect(disabledOf(r)).toBe(false);
    expect(onAccess).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    answerNext(okGuest());
    await submit();
    expect(requests()).toBe(2);
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
  });

  it('shake_required → "Choose a shake." under Shake and focus on the Shake group', async () => {
    await answerTo(refusal(400, 'shake_required'));
    const err = screen.getByText('Choose a shake.');
    expect(inLiveRegion(err)).toBe(false);
    ascending(sheetModal(), [group('Shake'), err, submitButton()]);
    expect(focusNodes().some((n) => nodeLabel(n) === 'Shake')).toBe(true);
    expect(onAccess).not.toHaveBeenCalled();
  });

  it('menu_item_unavailable → its line focused, exactly one menu re-read, choices still on the menu kept, the others cleared; next press = new key', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    expect(mockDb.menuReads).toBe(1);
    mockDb.menu = [GINGER, LEMON, HOT, COLD, MANGO]; // Vanilla turned off meanwhile
    answerNext(refusal(409, 'menu_item_unavailable'));
    await submit();
    await advance(300);
    expectAlertLine(UNAVAILABLE);
    expect(mockDb.menuReads).toBe(2);
    expect(screen.queryByRole('radio', { name: 'Vanilla' })).toBeNull();
    expect(checkedOf(radio('Ginger'))).toBe(true);
    expect(checkedOf(radio('Hot'))).toBe(true);
    expect(checkedOf(radio('Mango'))).toBe(false);
    await choose('Mango');
    answerNext(okGuest({ shakeId: MANGO.id, shakeLabel: 'Mango' }));
    await submit();
    expect(requests()).toBe(2);
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
    expect(bodyOf(1).shakeId).toBe(MANGO.id);
    expect(mockDb.menuReads).toBe(2);
  });

  it.each<[AccessCode, number]>([
    ['forbidden', 403],
    ['center_inactive', 409],
    ['unauthorized', 401],
    ['pin_change_required', 403],
  ])('%s → onAccess(code) once, no copy line, nothing else', async (code, status) => {
    await answerTo(refusal(status, code));
    expect(onAccess).toHaveBeenCalledTimes(1);
    expect(onAccess).toHaveBeenCalledWith(code);
    expect(onAdded).not.toHaveBeenCalled();
    expect(screen.queryByText(GENERIC)).toBeNull();
    expect(screen.queryByText(NO_ANSWER)).toBeNull();
    expect(requests()).toBe(1);
  });
});

describe('GuestVisitSheet — UX-AC-B9 menu pending|failed|no shake|offline', () => {
  it('pending → "Loading the menu…", no primary, Cancel shown', async () => {
    const held = holdNextMenu();
    await openSheet();
    expect(screen.getByText('Loading the menu…')).toBeOnTheScreen();
    expect(screen.queryByTestId('guest-submit')).toBeNull();
    expect(screen.queryByText('Add guest visit')).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(cancelButton()).toBeOnTheScreen();
    await settle(held, { data: MENU2, error: null });
    expect(submitButton()).toBeOnTheScreen();
    expect(screen.queryByText('Loading the menu…')).toBeNull();
  });

  it('failed → "We couldn\'t load the menu." focused + Try again (≥ 48) that re-reads once', async () => {
    failNextMenu();
    await openSheet();
    await advance(300);
    expect(screen.getByText(MENU_FAILED)).toBeOnTheScreen();
    expect(focusedOn(MENU_FAILED)).toBe(true);
    expect(screen.queryByTestId('guest-submit')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(minH(retry)).toBeGreaterThanOrEqual(48);
    expect(mockDb.menuReads).toBe(1);
    await press(retry);
    expect(mockDb.menuReads).toBe(2);
    expect(screen.queryByText(MENU_FAILED)).toBeNull();
    expect(group('Tea flavor')).toBeOnTheScreen();
    expect(requests()).toBe(0);
  });

  it('a menu with no shake → the dashed "hasn\'t set up its drink menu" card, no primary', async () => {
    mockDb.menu = [GINGER, LEMON, HOT, COLD];
    await openSheet();
    expect(screen.getByText(NO_MENU)).toBeOnTheScreen();
    expect(screen.queryByTestId('guest-submit')).toBeNull();
    expect(screen.queryByText('Add guest visit')).toBeNull();
    expect(cancelButton()).toBeOnTheScreen();
  });

  it('offline with the menu loaded → primary disabled with the offline line under it, banner, press sends nothing; back online → enabled', async () => {
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    await setOnline(false);
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    const primary = submitButton();
    expect(disabledOf(primary)).toBe(true);
    const line = screen.getByText(OFFLINE_LINE);
    ascending(sheetModal(), [primary, line]);
    await press(primary);
    expect(requests()).toBe(0);
    // Choices stay editable while offline.
    await press(radio('Lemon'));
    expect(checkedOf(radio('Lemon'))).toBe(true);
    await setOnline(true);
    expect(disabledOf(submitButton())).toBe(false);
    expect(screen.queryByText(OFFLINE_LINE)).toBeNull();
    answerNext(okGuest({ flavorId: LEMON.id, label: 'Lemon' }));
    await submit();
    expect(requests()).toBe(1);
  });

  it('offline at open → banner + offline line; the menu shows once the connection returns', async () => {
    await openSheet({ online: false });
    expect(screen.getByText('No connection')).toBeOnTheScreen();
    expect(screen.getByText(OFFLINE_LINE)).toBeOnTheScreen();
    await setOnline(true);
    await flush();
    expect(group('Tea flavor')).toBeOnTheScreen();
    expect(disabledOf(submitButton())).toBe(false);
    expect(requests()).toBe(0);
  });
});

describe('GuestVisitSheet — UX-AC-B15 order (choose phase, every control with its role)', () => {
  it('Add a guest → Close → intro → tea tiles → temperature tiles → shake tiles → summary → Add guest visit → Cancel; selected tiles announced as selected', async () => {
    await openSheet();
    const seq: unknown[] = [
      screen.getByRole('header', { name: 'Add a guest' }),
      closeButton(),
      screen.getByText(INTRO),
      radio('Ginger'),
      radio('Lemon'),
      radio(SURPRISE_LABEL),
      radio('Hot'),
      radio('Cold'),
      radio('Vanilla'),
      radio('Mango'),
      screen.getByText(NEED_BOTH),
      submitButton(),
      cancelButton(),
    ];
    ascending(sheetModal(), seq);
    for (const b of [closeButton(), submitButton(), cancelButton()]) expect((b as unknown as HostNode).props.accessibilityRole).toBe('button');
    await choose('Lemon');
    expect(radio('Lemon').props.accessibilityState).toEqual(expect.objectContaining({ checked: true }));
  });
});

describe('GuestVisitSheet — UX-AC-B20/B21 styles', () => {
  it('targets: primary, Done, Try again (no answer) ≥ 56; Close, Cancel, Change drinks ≥ 48; content in a ScrollView; token capped at 1.5, no numberOfLines', async () => {
    await openSheet();
    expect(minH(submitButton())).toBeGreaterThanOrEqual(56);
    expect(minH(cancelButton())).toBeGreaterThanOrEqual(48);
    expect(minH(closeButton())).toBeGreaterThanOrEqual(48);
    expect(ancestors(screen.getByText(INTRO)).some((n) => n.type === 'RCTScrollView')).toBe(true);
    expect(ancestors(cancelButton()).some((n) => n.type === 'RCTScrollView')).toBe(true);
    for (const t of screen.getAllByText(/.+/)) expect(t.props.numberOfLines).toBeUndefined();

    await choose('Ginger', 'Hot', 'Vanilla');
    answerNext(network());
    await submit();
    expect(minH(screen.getByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(56);
    expect(minH(screen.getByTestId('guest-change-drinks'))).toBeGreaterThanOrEqual(48);

    answerNext(okGuest());
    await press(screen.getByRole('button', { name: 'Try again' }));
    const done = screen.getByTestId('guest-done');
    expect(minH(done)).toBeGreaterThanOrEqual(56);
    const digits = within(screen.getByTestId('guest-token')).getByText('015');
    expect(digits.props.maxFontSizeMultiplier).toBe(1.5);
    expect(digits.props.numberOfLines).toBeUndefined();
    expect(ancestors(screen.getByTestId('guest-token')).some((n) => n.type === 'RCTScrollView')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// 10 S9 (W-ORDER) — Shake ice in "Add a guest" (10 ux.md §2, §6 I1, I5–I8; spec AC-21, O-2 (a); UX-AC-11, 12, 13;
// D-68). Additions only (approved edits above: l.10 comment, BODY_KEYS + 'iceId', the exact body + `iceId: null`).
// Contract (tester, S9):
//   - Offered = the sheet's own menu read holds ≥ 1 `shake_ice` item → `ChoiceGroup label="Shake ice"` directly under
//     Shake (testID `guest-ice-group` on the group); one item → preselected when the menu first loads only.
//   - Summary: "{shake} · {ice} — shake" (I5); incomplete: tea/shake → temperature → "Choose ice for the shake to see
//     the order." (I6); "Add guest visit" with ice missing → "! Choose ice for the shake." (I7, Text with testID
//     `guest-ice-error`, not live), focus to the ice group (order tea → temperature → shake → ice), nothing sent.
//   - Body always carries `iceId` (the chosen id, or null); "Try again" resends the same body.
//   - Result order line (I8) adds " · {ice}" from the 200's `shake.iceLabel` only; no `iceLabel` → unchanged.
// Red before S9's code: no "Shake ice" radiogroup / `guest-ice-group`; the body lacks `iceId`.
// ---------------------------------------------------------------------------------------------
import * as IceRN from 'react-native';

describe('GuestVisitSheet — 10 S9 shake ice (UX-AC-11, 12, 13; AC-21)', () => {
  const ICE_W = { id: itemId(31), kind: 'shake_ice', code: 'with-ice', label: 'With ice' };
  const ICE_WO = { id: itemId(32), kind: 'shake_ice', code: 'without-ice', label: 'Without ice' };
  const ICE2 = [...MENU2, ICE_W, ICE_WO];
  const ICE1 = [...MENU2, ICE_WO];
  const I1 = 'Shake ice';
  const I6 = 'Choose ice for the shake to see the order.';
  const I7 = 'Choose ice for the shake.';
  const okWithIce = (iceId: string | null, iceLabel: string | null, over: Parameters<typeof okGuest>[0] = {}): Answer => {
    const a = okGuest(over);
    const data = a.data as { shake: Record<string, unknown> };
    if (iceId !== null) data.shake = { ...data.shake, iceId, iceLabel };
    return a;
  };
  const iceRadioLabels = () => within(group(I1)).getAllByRole('radio').map((r) => r.props.accessibilityLabel);

  it('UX-AC-11: two ice items → "Shake ice" group (testID guest-ice-group) right under Shake, tiles in menu order, nothing selected', async () => {
    mockDb.menu = ICE2;
    await openSheet();
    expect(group(I1)).toBeOnTheScreen();
    expect(screen.getByText(I1)).toBeOnTheScreen();
    expect(iceRadioLabels()).toEqual(['With ice', 'Without ice']);
    for (const name of ['With ice', 'Without ice']) expect(checkedOf(radio(name))).toBe(false);
    const byId = screen.getByTestId('guest-ice-group');
    expect(within(byId).getAllByRole('radio').map((r) => r.props.accessibilityLabel)).toEqual(['With ice', 'Without ice']);
    ascending(sheetModal(), [group('Shake'), group(I1), screen.getByText(NEED_BOTH), submitButton()]);
    expect(mockDb.menuReads).toBe(1);
  });

  it('UX-AC-11: one ice item → preselected when the menu first loads', async () => {
    mockDb.menu = ICE1;
    await openSheet();
    expect(iceRadioLabels()).toEqual(['Without ice']);
    expect(checkedOf(radio('Without ice'))).toBe(true);
    await choose('Ginger', 'Hot', 'Vanilla');
    expect(screen.getByText('Vanilla · Without ice — shake')).toBeOnTheScreen();
  });

  it('UX-AC-11: no ice item → no "Shake ice" group or text; the sheet is unchanged ("Vanilla — shake"); body iceId: null', async () => {
    mockDb.menu = MENU2;
    await openSheet();
    expect(screen.queryByRole('radiogroup', { name: I1 })).toBeNull();
    expect(screen.queryByTestId('guest-ice-group', HIDDEN_OK)).toBeNull();
    expect(screen.queryByText(/ice/i, HIDDEN_OK)).toBeNull();
    await choose('Ginger', 'Hot', 'Vanilla');
    expect(screen.getByText('Vanilla — shake')).toBeOnTheScreen();
    answerNext(okGuest());
    await submit();
    expect(requests()).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(bodyOf(0), 'iceId')).toBe(true);
    expect(bodyOf(0).iceId).toBeNull();
  });

  it('UX-AC-12: ice missing → summary I6; "Add guest visit" → "! Choose ice for the shake." (guest-ice-error) under the group, not live; focus on "Shake ice"; nothing sent; picking clears it', async () => {
    mockDb.menu = ICE2;
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla');
    expect(screen.getByText(I6)).toBeOnTheScreen();
    expect(screen.queryByText(NEED_TEMP_SUMMARY)).toBeNull();
    expect(screen.queryByText('Vanilla — shake')).toBeNull();
    await advance(300);
    sendEvent.mockClear();
    setFocus.mockClear();
    await submit();
    await advance(300);
    expect(requests()).toBe(0);
    const err = screen.getByTestId('guest-ice-error');
    expect(textOf(err)).toBe(I7);
    expect(inLiveRegion(err)).toBe(false);
    ascending(sheetModal(), [group(I1), err, submitButton()]);
    expect(group(I1).props.accessibilityHint).toBe(I7);
    const nodes = focusNodes();
    expect(nodes.length).toBeGreaterThanOrEqual(1);
    expect(nodeLabel(nodes[0])).toBe(I1);
    expect(announced()).toEqual([]);
    for (const other of ['Choose a tea flavor.', 'Choose a tea temperature.', 'Choose a shake.']) expect(screen.queryByText(other)).toBeNull();
    await choose('With ice');
    expect(screen.queryByTestId('guest-ice-error')).toBeNull();
    expect(screen.getByText('Vanilla · With ice — shake')).toBeOnTheScreen();
  });

  it('UX-AC-12: nothing chosen at Ice-2 → four errors in visual order, focus on Tea flavor first', async () => {
    mockDb.menu = ICE2;
    await openSheet();
    await advance(300);
    sendEvent.mockClear();
    setFocus.mockClear();
    await submit();
    await advance(300);
    expect(requests()).toBe(0);
    ascending(sheetModal(), [
      group('Tea flavor'),
      screen.getByText('Choose a tea flavor.'),
      group('Tea temperature'),
      screen.getByText('Choose a tea temperature.'),
      group('Shake'),
      screen.getByText('Choose a shake.'),
      group(I1),
      screen.getByTestId('guest-ice-error'),
      submitButton(),
    ]);
    expect(nodeLabel(focusNodes()[0])).toBe('Tea flavor');
  });

  it('UX-AC-13 / AC-21: "With ice" → summary "Vanilla · With ice — shake"; exact body with iceId; 200 → result line "Ginger · Hot · Vanilla · With ice"', async () => {
    mockDb.menu = ICE2;
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla', 'With ice');
    expect(screen.getByText('Ginger · Hot — tea')).toBeOnTheScreen();
    expect(screen.getByText('Vanilla · With ice — shake')).toBeOnTheScreen();
    expect(screen.getByText(PAYS)).toBeOnTheScreen();
    answerNext(okWithIce(ICE_W.id, 'With ice'));
    await submit();
    expect(requests()).toBe(1);
    expect(Object.keys(bodyOf(0)).sort()).toEqual([...BODY_KEYS].sort());
    expect(bodyOf(0)).toEqual({
      action: 'guest',
      idempotencyKey: '99999999-0000-4000-8000-000000000001',
      centerId: CENTER,
      teaFlavorId: GINGER.id,
      surprise: false,
      temperatureId: HOT.id,
      shakeId: VANILLA.id,
      iceId: ICE_W.id,
    });
    expect(screen.getByTestId('guest-token')).toBeOnTheScreen();
    expect(screen.getByText('Ginger · Hot · Vanilla · With ice')).toBeOnTheScreen();
  });

  it('I8 from the 200 only: surprise + ice → "Ginger (surprise) · Warm · Vanilla · Without ice"; a 200 without iceLabel adds nothing', async () => {
    mockDb.menu = [GINGER, LEMON, WARM, VANILLA, MANGO, ICE_WO];
    await openSheet();
    await choose(SURPRISE_LABEL, 'Vanilla');
    answerNext(okWithIce(ICE_WO.id, 'Without ice', { label: 'Ginger', temperatureLabel: 'Warm', surprise: true }));
    await submit();
    expect(screen.getByText('Ginger (surprise) · Warm · Vanilla · Without ice')).toBeOnTheScreen();
    await screen.unmount();

    jest.clearAllMocks();
    mockInvoke.mockReset();
    mockUuidN = 0;
    mockDb.menu = ICE2;
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla', 'With ice');
    answerNext(okGuest()); // e.g. an old function: no shake.iceLabel
    await submit();
    expect(screen.getByText('Ginger · Hot · Vanilla')).toBeOnTheScreen();
    expect(screen.queryByText(/With ice/, HIDDEN_OK)).toBeNull();
  });

  it('AC-21: no answer → "Try again" resends the same key and body (iceId included); ice tiles locked until Change drinks', async () => {
    mockDb.menu = ICE2;
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla', 'Without ice');
    answerNext(network());
    await submit();
    await advance(300);
    expectAlertLine(NO_ANSWER);
    expect(bodyOf(0).iceId).toBe(ICE_WO.id);
    for (const name of ['With ice', 'Without ice']) expect(disabledOf(radio(name))).toBe(true);
    await press(radio('With ice'));
    expect(checkedOf(radio('Without ice'))).toBe(true);
    answerNext(network());
    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));
    await press(screen.getByTestId('guest-change-drinks'));
    for (const name of ['With ice', 'Without ice']) expect(disabledOf(radio(name))).toBe(false);
  });

  it('ux §2: menu_item_unavailable → one re-read; the chosen ice item gone → nothing selected (no preselect after a re-read); ice still required', async () => {
    mockDb.menu = ICE2;
    await openSheet();
    await choose('Ginger', 'Hot', 'Vanilla', 'With ice');
    mockDb.menu = ICE1; // With ice turned off meanwhile
    answerNext(refusal(409, 'menu_item_unavailable'));
    await submit();
    await advance(300);
    expectAlertLine(UNAVAILABLE);
    expect(mockDb.menuReads).toBe(2);
    expect(screen.queryByRole('radio', { name: 'With ice' })).toBeNull();
    expect(checkedOf(radio('Without ice'))).toBe(false);
    expect(checkedOf(radio('Vanilla'))).toBe(true);
    await submit();
    await advance(300);
    expect(textOf(screen.getByTestId('guest-ice-error'))).toBe(I7);
    expect(requests()).toBe(1);
  });

  it('UX-AC-23 (guest half): 320 dp × 200 % → ice tiles full width, no numberOfLines', async () => {
    jest
      .spyOn(IceRN as unknown as Record<string, unknown>, 'useWindowDimensions', 'get')
      .mockReturnValue((() => ({ width: 320, height: 640, scale: 2, fontScale: 2 })) as never);
    mockDb.menu = ICE2;
    await openSheet();
    for (const name of ['With ice', 'Without ice']) {
      const st = flat(radio(name));
      expect(st.flexBasis === '100%' || st.width === '100%' || st.alignSelf === 'stretch').toBe(true);
      expect(minH(radio(name))).toBeGreaterThanOrEqual(48);
      expect(within(radio(name)).getByText(name).props.numberOfLines).toBeUndefined();
    }
  });
});

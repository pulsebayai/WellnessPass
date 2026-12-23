// 05 B7 — Cancel visit / refund sheet (spec AC-30; UX §4, §5 Action, §7, §8 `cancel.*` / `refund.*`; UX-AC-11, 12 (jx
// part), 13, 19 (sheet renders), 23, 25, 26; owner Q-3, Q-5, R-3, R-4, R-6; D-41, D-48, D-55; plan B7).
// Contract (tester, B7; the plan names the props, these details are pinned here):
//   - `CancelSheet({ mode: 'cancel' | 'refund', row: StaffQueueRow, centerName, onDone, onClose })`, named export of
//     components/queue/CancelSheet.tsx, built on the shared `BottomSheet` (visible while mounted; the host mounts it
//     to open it). It sends through the REAL `lib/queue` `invokeQueueAction` (here: `supabase.functions.invoke`
//     double), with a key from `expo` `uuid.v4()` made on the press (D-48).
//   - Exactly ONE call per submit (AC-30): cancel mode `{action:'cancel', idempotencyKey, visitId, reason, refund}`,
//     refund mode `{action:'refund', idempotencyKey, visitId, reason}` — exactly these keys. The reason is the chip
//     text or the trimmed "Other" text (shared `ReasonPicker`).
//   - Cancel mode layout, tree (= TalkBack) order: title (header) "Cancel token 012?" → line "{name} · {tea} · {temp}
//     · {shake}" → consequence → radiogroup "Reason" (4 chips) → Refund checkbox (`accessibilityRole="checkbox"`,
//     unchecked by default, ≥ 56 dp, text "Refund 1 credit to {name}" + "Adds 1 credit back at {center}.") →
//     primary (button named exactly "Cancel visit" / "Cancel visit and refund 1 credit", ≥ 56 dp, fill
//     `colors.dangerSoft`) → "Keep visit" (≥ 48 dp). The BottomSheet "Close" sits in the sheet header (B3); its place
//     in the order is NOT asserted here (UX-AC-25 lists it last; recorded for the designer / B9 TalkBack check).
//   - Refund hidden (no checkbox) with a muted line when `is_own` ("You can't refund your own visit. Ask another staff
//     member.") or `refunded` ("This visit's credit was already refunded."); then `refund:false` is sent.
//   - Refund mode (designer B7): title "Refund token 012?", line "{name} · {Today|Yesterday|Mon 7 Dec} · {Cancelled|
//     Ended, not served}", consequence "Adds 1 credit back at {center}.", chips, primary "Refund 1 credit",
//     secondary "Keep as is", busy "Refunding…"; no checkbox.
//   - Busy: primary "Cancelling…" / "Refunding…"; chips, checkbox, Keep and Close disabled (`accessibilityState`);
//     a second press sends nothing. No answer (network / 5xx / timeout): error line "We couldn't confirm this change.
//     Try again to check." + "Try again" (same key AND same body); inputs stay locked; "Keep visit" is enabled again
//     and closes (`onClose`) without sending. Any definite answer drops the key (the next submit has a new key).
//   - Refusals render in the sheet as an error line ABOVE the primary, focused (`sendAccessibilityEvent(node,'focus')`
//     or `setAccessibilityFocus`), not in a live region: §7 queue copy for `visit_not_active`, `already_refunded`
//     (+ the Refund checkbox disappears with its line; cancel can be sent again, `refund:false`), `not_refundable`,
//     `reason_required` ("Choose a reason."), `rate_limited` (02 copy), `idempotency_conflict` / `invalid_request`
//     (generic queue copy). `forbidden` (not own) and `center_inactive` → the host's §2g screen; `unauthorized` →
//     the host's `onAccessChanged` (asserted through `QueueScreen` below).
//   - Success (2xx): `Vibration.vibrate` exactly once in total for the action, `onDone` once, `onClose` not called;
//     the host closes the sheet. In the Queue: the card shows "✓ Cancelled" ("✓" hidden from TalkBack) for 800 ms in
//     place, then collapses; focus goes to the next card summary, else the tab heading; toast "Token 012 cancelled." /
//     "Token 012 cancelled. 1 credit refunded." (polite: in a polite live region or announced), gone after 4 s.
//   - Entry (UX §4): a card's "⋯" (`queue-more-<kind>-<token>`) or the Post-serve card's "⋯" (11 B3: `postserve-more-<token>`, was `waiting-more-<token>`,
//     which calls `onMore(row, 'shake')` — B4a; the context names the VISIT, so the sheet and the body are the same
//     as from the tea card) opens a one-row sheet titled "Token 012" with the button "Cancel visit…" (≥ 56 dp) and
//     "Close"; pressing "Cancel visit…" opens the cancel sheet. Opening sends nothing.
// Lessons applied: jest.clearAllMocks in beforeEach; text via props.children walk; includeHiddenElements for glyphs;
// await unmount; no JSON.stringify of the tree.
type Answer = { data: unknown; error: unknown };
type ReadResult = { data: unknown; error: unknown };

const mockDb = {
  rows: [] as Record<string, unknown>[],
  queueReads: 0,
  otherTables: [] as string[],
};
const mockInvoke = jest.fn<Promise<Answer>, [string, { body?: Record<string, unknown> } | undefined]>();

jest.mock('../../lib/supabase', () => {
  const builder = (table: string) => {
    const run = (): Promise<ReadResult> => {
      if (table === 'staff_queue') {
        mockDb.queueReads += 1;
        return Promise.resolve({ data: mockDb.rows.map((r) => ({ ...r })), error: null });
      }
      if (table === 'platform_settings') return Promise.resolve({ data: { staff_poll_interval_ms: 2000 }, error: null });
      mockDb.otherTables.push(table);
      return Promise.resolve({ data: null, error: { message: `unexpected table ${table}` } });
    };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'order', 'range', 'limit', 'filter', 'match', 'gte', 'lte']) {
      b[m] = () => b;
    }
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

let mockUuidN = 0;
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  uuid: {
    v4: () => {
      mockUuidN += 1;
      return `77777777-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
    },
  },
}));

import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { AccessibilityInfo, AppState, StyleSheet, Vibration } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors } from '../../lib/theme';
import { CancelSheet } from './CancelSheet';
import { QueueScreen } from './QueueScreen';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const T0 = new Date('2026-12-10T06:30:00.000Z').getTime(); // 12:00 IST, 10 Dec in UTC and IST
const MIN = 60_000;
const ago = (ms: number) => new Date(T0 - ms).toISOString();
const CENTER = '11111111-0000-4000-8000-000000000001';
const pad = (n: number) => String(n).padStart(12, '0');
const visitId = (t: number) => `22222222-0000-4000-8000-${pad(t)}`;
const teaId = (t: number) => `33333333-0000-4000-8000-${pad(t)}`;
const shakeId = (t: number) => `44444444-0000-4000-8000-${pad(t)}`;

const row = (token: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  visit_id: visitId(token),
  center_id: CENTER,
  service_day: '2026-12-10',
  token_no: token,
  visit_status: 'active',
  end_reason: null,
  member_name: `E2E Member ${token}`,
  is_own: false,
  tea_order_id: teaId(token),
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Warm',
  surprise: false,
  tea_queued_at: ago(MIN),
  tea_state_changed_at: ago(MIN),
  shake_order_id: shakeId(token),
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: ago(MIN),
  refunded: false,
  ...over,
});
const asRow = (r: Record<string, unknown>) => r as unknown as StaffQueueRow;
/** The sheet's own fixture: display name "E2E Member", token 012. */
const R12 = row(12, { member_name: 'E2E Member' });

// ---------- answers (supabase-js shapes) ----------
const okCancel = (token: number, refund: boolean): Answer => ({
  data: {
    ok: true,
    visitId: visitId(token),
    tokenNo: token,
    visitStatus: 'cancelled',
    endReason: 'staff_cancelled',
    teaState: 'cancelled',
    shakeState: 'cancelled',
    refundEntryId: refund ? '88888888-0000-4000-8000-000000000001' : null,
  },
  error: null,
});
const okRefund = (token: number): Answer => ({
  data: { ok: true, entryId: '88888888-0000-4000-8000-000000000002', visitId: visitId(token), tokenNo: token },
  error: null,
});
const refusal = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({
  data: null,
  error: new FunctionsHttpError(
    new Response(JSON.stringify({ ok: false, code, ...extra }), { status, headers: { 'Content-Type': 'application/json' } }),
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
const reads = () => mockDb.queueReads;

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
const settle = async (d: Deferred<Answer>, a: Answer) => {
  await act(async () => {
    d.resolve(a);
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
const rootOf = (el: unknown): HostNode => ancestors(el).at(-1) ?? (el as HostNode);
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
const hiddenFromTalkBack = (el: unknown): boolean =>
  [el as HostNode, ...ancestors(el)].some(
    (x) =>
      x.props.importantForAccessibility === 'no' ||
      x.props.importantForAccessibility === 'no-hide-descendants' ||
      x.props.accessibilityElementsHidden === true ||
      x.props['aria-hidden'] === true,
  );
const disabledOf = (el: unknown) =>
  (el as HostNode).props.accessibilityState
    ? Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean }).disabled)
    : Boolean((el as HostNode).props.disabled);
const HIDDEN_OK = { includeHiddenElements: true } as const;

const ERROR_RETRY = "We couldn't confirm this change. Try again to check.";
const RATE = 'Too many changes in a short time. Wait a minute and try again.';
const CONSEQUENCE = 'Both drinks leave the queue. The credit stays used unless you refund it.';
const OWN = "You can't refund your own visit. Ask another staff member.";
const ALREADY = "This visit's credit was already refunded.";
const CHIPS = ['Member left', 'Ordered by mistake', "Couldn't make the drink", 'Other'];

const radio = (name: string) => screen.getByRole('radio', { name });
const reasonField = () => screen.queryAllByLabelText('Reason').find((el) => el.type === 'TextInput') ?? null;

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
const announced = (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m));
/** The copy is on screen inside the sheet, above the primary, focused and not in a live region. */
const expectSheetError = (copy: string, primaryName: string | RegExp) => {
  const lines = screen.getAllByText(copy);
  const pr = screen.getByRole('button', { name: primaryName });
  const ord = orderOf(rootOf(pr));
  const line = lines.find((l) => ord(l) < ord(pr) && modalOf(l) === modalOf(pr));
  expect(line).toBeDefined();
  expect(inLiveRegion(line)).toBe(false);
  expect(focusNodes().some((n) => nodeText(n).includes(copy) || nodeLabel(n).includes(copy))).toBe(true);
};

const onDone = jest.fn();
const onClose = jest.fn();
const sheet = (r: Record<string, unknown>, mode: 'cancel' | 'refund' = 'cancel', centerName = 'E2E Center'): ReactElement => (
  <CancelSheet mode={mode} row={asRow(r)} centerName={centerName} onDone={onDone} onClose={onClose} />
);
const openSheet = async (r: Record<string, unknown>, mode: 'cancel' | 'refund' = 'cancel') => {
  const view = await render(sheet(r, mode));
  await flush();
  return view;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockDb.rows = [];
  mockDb.queueReads = 0;
  mockDb.otherTables = [];
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(async () => {
    throw new Error('unexpected queue-action call');
  });
  mockUuidN = 0;
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener);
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

describe('CancelSheet — cancel mode layout (UX §4; UX-AC-11, UX-AC-23, UX-AC-25)', () => {
  it('layout and TalkBack order; refund unchecked', async () => {
    await openSheet(R12);
    const title = screen.getByRole('header', { name: 'Cancel token 012?' });
    const line = screen.getByText('E2E Member · Ginger · Warm · Vanilla');
    const consequence = screen.getByText(CONSEQUENCE);
    const group = screen.getByRole('radiogroup');
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => String(r.props.accessibilityLabel ?? textOf(r)))).toEqual(CHIPS);
    for (const r of radios) expect(r.props.accessibilityState?.checked).toBe(false);
    const box = screen.getByRole('checkbox');
    expect(box.props.accessibilityState?.checked).toBe(false);
    expect(textOf(box)).toContain('Refund 1 credit to E2E Member');
    expect(textOf(box)).toContain('Adds 1 credit back at E2E Center.');
    expect(minH(box)).toBeGreaterThanOrEqual(56);
    const primary = screen.getByRole('button', { name: 'Cancel visit' });
    expect(minH(primary)).toBeGreaterThanOrEqual(56);
    expect(flat(primary).backgroundColor).toBe(colors.dangerSoft);
    const keep = screen.getByRole('button', { name: 'Keep visit' });
    expect(minH(keep)).toBeGreaterThanOrEqual(48);
    expect(screen.getByRole('button', { name: 'Close' })).toBeOnTheScreen();

    // Everything sits inside the sheet's Modal, under the focus trap (accessibilityViewIsModal).
    const modal = modalOf(title);
    expect(modal).not.toBeNull();
    const trap = ancestors(title).find((n) => n.props.accessibilityViewIsModal === true);
    expect(trap).toBeDefined();
    for (const el of [line, consequence, group, box, primary, keep]) {
      expect(modalOf(el)).toBe(modal);
      expect(ancestors(el)).toContain(trap);
    }
    // Order: title → line → consequence → chips → Refund → primary → Keep visit.
    const ord = orderOf(modal);
    const seq = [title, line, consequence, group, box, primary, keep].map(ord);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);

    // Focus starts on the title.
    await advance(300);
    expect(focusNodes().some((n) => nodeText(n) === 'Cancel token 012?')).toBe(true);
    // Hardware back closes; nothing was sent.
    (modal!.props.onRequestClose as () => void)();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(requests()).toBe(0);
  });

  it('no reason → nothing sent + "! Choose a reason."; Other < 3 chars → error', async () => {
    await openSheet(R12);
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(0);
    expect(screen.getAllByText('Choose a reason.').length).toBeGreaterThanOrEqual(1);
    const bang = screen.getAllByText('!', HIDDEN_OK);
    expect(bang.length).toBeGreaterThanOrEqual(1);
    for (const b of bang) expect(hiddenFromTalkBack(b)).toBe(true);

    await press(radio('Other'));
    await fireEvent.changeText(reasonField()!, ' ab ');
    await flush();
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(0);
    expect(screen.getByText('Enter a reason (at least 3 characters).')).toBeOnTheScreen();
  });

  it('refund label switch', async () => {
    await openSheet(R12);
    const box = screen.getByRole('checkbox');
    await press(box);
    expect(screen.getByRole('checkbox').props.accessibilityState?.checked).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel visit and refund 1 credit' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Cancel visit' })).toBeNull();
    await press(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox').props.accessibilityState?.checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Cancel visit' })).toBeOnTheScreen();
    expect(requests()).toBe(0);
  });

  it('own / refunded → no checkbox + line; the cancel is sent with refund:false', async () => {
    const own = await openSheet({ ...R12, is_own: true });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/Refund 1 credit to/)).toBeNull();
    expect(screen.getByText(OWN)).toBeOnTheScreen();
    answerNext(okCancel(12, false));
    await press(radio('Member left'));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(1);
    expect(bodyOf(0).refund).toBe(false);
    await own.unmount();

    await openSheet({ ...R12, refunded: true });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(ALREADY)).toBeOnTheScreen();
    expect(screen.queryByText(OWN)).toBeNull();
  });
});

describe('CancelSheet — one call per submit (AC-30; D-48)', () => {
  it('one invoke per submit with the exact body; key frozen; no answer → same key', async () => {
    await openSheet(R12);
    await press(radio('Member left'));
    await press(screen.getByRole('checkbox'));
    const held = holdNext();
    await press(screen.getByRole('button', { name: 'Cancel visit and refund 1 credit' }));
    expect(requests()).toBe(1);
    expect(mockInvoke.mock.calls[0]![0]).toBe('queue-action');
    const first = bodyOf(0);
    expect(Object.keys(first).sort()).toEqual(['action', 'idempotencyKey', 'reason', 'refund', 'visitId']);
    expect(first).toEqual({
      action: 'cancel',
      idempotencyKey: '77777777-0000-4000-8000-000000000001',
      visitId: visitId(12),
      reason: 'Member left',
      refund: true,
    });

    // Busy: "Cancelling…", everything locked, a second press sends nothing.
    const busy = screen.getByRole('button', { name: 'Cancelling…' });
    for (const r of screen.getAllByRole('radio')) expect(disabledOf(r)).toBe(true);
    expect(disabledOf(screen.getByRole('checkbox'))).toBe(true);
    expect(disabledOf(screen.getByRole('button', { name: 'Keep visit' }))).toBe(true);
    expect(disabledOf(screen.getByRole('button', { name: 'Close' }))).toBe(true);
    await press(busy);
    await press(screen.getByRole('radio', { name: 'Other' }));
    expect(requests()).toBe(1);

    // No answer → error line + Try again; inputs stay locked (key and payload frozen).
    await settle(held, network());
    expectSheetError(ERROR_RETRY, 'Cancel visit and refund 1 credit');
    for (const r of screen.getAllByRole('radio')) expect(disabledOf(r)).toBe(true);
    expect(disabledOf(screen.getByRole('checkbox'))).toBe(true);
    expect(onDone).not.toHaveBeenCalled();
    answerNext(okCancel(12, true));
    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(first);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('"Other" sends the trimmed text; refund unchecked → refund:false', async () => {
    await openSheet(R12);
    await press(radio('Other'));
    await fireEvent.changeText(reasonField()!, '  Spilled the shake  ');
    await flush();
    answerNext(okCancel(12, false));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({
      action: 'cancel',
      idempotencyKey: expect.any(String),
      visitId: visitId(12),
      reason: 'Spilled the shake',
      refund: false,
    });
  });

  it('cancel mode: after no answer "Keep visit" enabled, closes without sending', async () => {
    await openSheet(R12);
    await press(radio('Ordered by mistake'));
    const held = holdNext();
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    const keepBusy = screen.getByRole('button', { name: 'Keep visit' });
    expect(disabledOf(keepBusy)).toBe(true);
    await press(keepBusy);
    expect(onClose).not.toHaveBeenCalled();
    await settle(held, network());
    expect(screen.getByText(ERROR_RETRY)).toBeOnTheScreen();
    const keep = screen.getByRole('button', { name: 'Keep visit' });
    expect(disabledOf(keep)).toBe(false);
    await press(keep);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(requests()).toBe(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('a definite refusal drops the key: the next submit sends a new key', async () => {
    await openSheet(R12);
    await press(radio('Member left'));
    answerNext(refusal(429, 'rate_limited'));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expectSheetError(RATE, 'Cancel visit');
    answerNext(okCancel(12, false));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
    expect({ ...bodyOf(1), idempotencyKey: 'x' }).toEqual({ ...bodyOf(0), idempotencyKey: 'x' });
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('CancelSheet — refusals (UX §4, §7; UX-AC-13, UX-AC-19)', () => {
  const cases: Array<[string, number, string, Record<string, unknown>]> = [
    ['visit_not_active', 409, 'This visit has already ended. Nothing was changed.', { visitStatus: 'cancelled', endReason: 'staff_cancelled' }],
    ['not_refundable', 409, "The shake was served, so this visit can't be refunded here.", { visitStatus: 'completed' }],
    ['reason_required', 400, 'Choose a reason.', {}],
    ['rate_limited', 429, RATE, {}],
    ['idempotency_conflict', 409, ERROR_RETRY, {}],
    ['invalid_request', 400, ERROR_RETRY, {}],
  ];
  it.each(cases)('%s → its copy in the sheet, above the primary, focused, not live; nothing else done', async (code, status, copy, extra) => {
    const view = await openSheet(R12);
    await press(radio('Member left'));
    answerNext(refusal(status, code, extra));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(1);
    expectSheetError(copy, 'Cancel visit');
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    // The sheet stays open; no "Try again" for a definite answer.
    expect(screen.getByRole('header', { name: 'Cancel token 012?' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await view.unmount();
  });

  it('already_refunded → copy; Refund checkbox gone with its line; cancel can be sent again (refund:false, new key)', async () => {
    await openSheet(R12);
    await press(radio('Member left'));
    await press(screen.getByRole('checkbox'));
    answerNext(refusal(409, 'already_refunded', { entryId: '88888888-0000-4000-8000-000000000009' }));
    await press(screen.getByRole('button', { name: 'Cancel visit and refund 1 credit' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expectSheetError(ALREADY, 'Cancel visit');
    answerNext(okCancel(12, false));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual({
      action: 'cancel',
      idempotencyKey: expect.any(String),
      visitId: visitId(12),
      reason: 'Member left',
      refund: false,
    });
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('CancelSheet — refund-only mode (UX §5 Action; designer B7)', () => {
  const ENDED = row(12, {
    member_name: 'E2E Member',
    service_day: '2026-12-09',
    visit_status: 'cancelled',
    end_reason: 'staff_cancelled',
    tea_state: 'cancelled',
    shake_state: 'cancelled',
  });

  it('refund-only mode copy exact', async () => {
    const view = await openSheet(ENDED, 'refund');
    const title = screen.getByRole('header', { name: 'Refund token 012?' });
    const line = screen.getByText('E2E Member · Yesterday · Cancelled');
    const consequence = screen.getByText('Adds 1 credit back at E2E Center.');
    const group = screen.getByRole('radiogroup');
    expect(screen.getAllByRole('radio').map((r) => String(r.props.accessibilityLabel ?? textOf(r)))).toEqual(CHIPS);
    expect(screen.queryByRole('checkbox')).toBeNull();
    const primary = screen.getByRole('button', { name: 'Refund 1 credit' });
    expect(minH(primary)).toBeGreaterThanOrEqual(56);
    const keep = screen.getByRole('button', { name: 'Keep as is' });
    expect(minH(keep)).toBeGreaterThanOrEqual(48);
    expect(screen.queryByRole('button', { name: 'Keep visit' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Cancel visit/ })).toBeNull();
    expect(screen.queryByText(CONSEQUENCE)).toBeNull();
    const ord = orderOf(modalOf(title));
    const seq = [title, line, consequence, group, primary, keep].map(ord);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);

    // Keep as is → closes, nothing sent.
    await press(keep);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(requests()).toBe(0);

    // Submit: "Refunding…" busy, exact refund body, success → onDone once, one vibration.
    await press(radio('Member left'));
    const held = holdNext();
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expect(screen.getByRole('button', { name: 'Refunding…' })).toBeOnTheScreen();
    expect(disabledOf(screen.getByRole('button', { name: 'Keep as is' }))).toBe(true);
    await press(screen.getByRole('button', { name: 'Refunding…' }));
    expect(requests()).toBe(1);
    expect(Object.keys(bodyOf(0)).sort()).toEqual(['action', 'idempotencyKey', 'reason', 'visitId']);
    expect(bodyOf(0)).toEqual({ action: 'refund', idempotencyKey: expect.any(String), visitId: visitId(12), reason: 'Member left' });
    await settle(held, okRefund(12));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledTimes(1);
    await view.unmount();

    // A day-closed visit from Mon 7 Dec reads "Ended, not served".
    await openSheet({ ...ENDED, service_day: '2026-12-07', end_reason: 'day_closed' }, 'refund');
    expect(screen.getByText('E2E Member · Mon 7 Dec · Ended, not served')).toBeOnTheScreen();
  });

  it('refund mode: no answer → same key on Try again; not_refundable / already_refunded copy', async () => {
    const view = await openSheet(ENDED, 'refund');
    await press(radio("Couldn't make the drink"));
    answerNext(network());
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expectSheetError(ERROR_RETRY, 'Refund 1 credit');
    answerNext(refusal(409, 'already_refunded', { entryId: '88888888-0000-4000-8000-000000000009' }));
    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));
    expectSheetError(ALREADY, 'Refund 1 credit');
    expect(onDone).not.toHaveBeenCalled();
    await view.unmount();

    await openSheet(ENDED, 'refund');
    await press(radio('Member left'));
    answerNext(refusal(409, 'not_refundable', { visitStatus: 'completed' }));
    await press(screen.getByRole('button', { name: 'Refund 1 credit' }));
    expectSheetError("The shake was served, so this visit can't be refunded here.", 'Refund 1 credit');
  });
});

describe('CancelSheet — 320 dp × 200 % (UX-AC-26)', () => {
  it('the sheet content scrolls; title and lines wrap (no numberOfLines); primary inside the scroll content', async () => {
    await openSheet(R12);
    const primary = screen.getByRole('button', { name: 'Cancel visit' });
    expect(ancestors(primary).some((n) => n.type === 'RCTScrollView')).toBe(true);
    for (const t of [
      screen.getByRole('header', { name: 'Cancel token 012?' }),
      screen.getByText('E2E Member · Ginger · Warm · Vanilla'),
      screen.getByText(CONSEQUENCE),
    ]) {
      expect(t.props.numberOfLines).toBeUndefined();
    }
  });
});

// ---------------- In the Queue (QueueScreen hosts the "⋯" sheet and the CancelSheet) ----------------
const onAccessChanged = jest.fn();
const queue = (over: Partial<{ canChange: boolean }> = {}): ReactElement => (
  <QueueScreen
    centerId={CENTER}
    centerName="E2E Center"
    canChange={over.canChange ?? false}
    onChange={jest.fn()}
    onMore={jest.fn()}
    online
    onAccessChanged={onAccessChanged}
  />
);
const mountQueue = async () => {
  await render(queue());
  await flush();
  await advance(100);
};
/** "⋯" → one-row sheet "Token {t}" → "Cancel visit…" → the cancel sheet. */
const openCancelFrom = async (moreTestId: string, token: string) => {
  const sent = requests();
  await press(screen.getByTestId(moreTestId));
  const title = screen.getByRole('header', { name: `Token ${token}` });
  const rowBtn = screen.getByRole('button', { name: 'Cancel visit…' });
  expect(minH(rowBtn)).toBeGreaterThanOrEqual(56);
  expect(modalOf(rowBtn)).toBe(modalOf(title));
  expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(1);
  expect(requests()).toBe(sent);
  await press(rowBtn);
  await advance(200);
  expect(screen.getByRole('header', { name: `Cancel token ${token}?` })).toBeOnTheScreen();
  expect(screen.queryByRole('header', { name: `Token ${token}` })).toBeNull();
};
const toastShown = (copy: string) => {
  const el = screen.queryByText(copy);
  return el !== null && (inLiveRegion(el) || announced().includes(copy));
};

describe('CancelSheet in the Queue — entry, success, refusals (UX §4 Entry/Success; UX-AC-11, 12 jx, 13, 24, 25)', () => {
  // 11 B3 (E-16; ux §2f, §2j): the 05 Waiting card is replaced by the Post-serve card; its "⋯" opens the same sheet.
  it('card "⋯" → one-row sheet "Cancel visit…" → cancel sheet; Post-serve card "⋯" → the same sheet for that visit', async () => {
    const A = row(12, { tea_queued_at: ago(4 * MIN) });
    const B = row(13, { tea_state: 'served', tea_queued_at: ago(2 * MIN) });
    mockDb.rows = [A, B];
    await mountQueue();
    await openCancelFrom('queue-more-tea-012', '012');
    expect(screen.getByText('E2E Member 12 · Ginger · Warm · Vanilla')).toBeOnTheScreen();
    await press(screen.getByRole('button', { name: 'Keep visit' }));
    await advance(200);
    expect(screen.queryByRole('header', { name: 'Cancel token 012?' })).toBeNull();
    expect(requests()).toBe(0);

    // The Post-serve card (11 B3; was the Waiting card on the Shake tab): same visit-level sheet and body.
    await press(screen.getByTestId('queue-tab-postserve'));
    await openCancelFrom('postserve-more-013', '013');
    expect(screen.getByText('E2E Member 13 · Ginger · Warm · Vanilla')).toBeOnTheScreen();
    expect(screen.getByRole('checkbox').props.accessibilityState?.checked).toBe(false);
    await press(radio('Member left'));
    answerNext(okCancel(13, false));
    mockDb.rows = [A];
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({
      action: 'cancel',
      idempotencyKey: expect.any(String),
      visitId: visitId(13),
      reason: 'Member left',
      refund: false,
    });
    expect(mockDb.otherTables).toEqual([]);
  });

  it('success → "✓ Cancelled" 800 ms then collapse; focus back to "⋯" or the next card summary; toast; vibration ×1', async () => {
    const A = row(12, { tea_queued_at: ago(4 * MIN) });
    const B = row(13, { tea_queued_at: ago(2 * MIN) });
    mockDb.rows = [A, B];
    await mountQueue();
    await openCancelFrom('queue-more-tea-012', '012');
    await press(radio('Member left'));
    await press(screen.getByRole('checkbox'));
    const r = reads();
    answerNext(okCancel(12, true));
    mockDb.rows = [B]; // the read after the answer already drops the visit
    await press(screen.getByRole('button', { name: 'Cancel visit and refund 1 credit' }));
    expect(requests()).toBe(1);
    expect(reads()).toBeGreaterThanOrEqual(r + 1);
    // Sheet closed; the card holds its place with "✓ Cancelled" (glyph hidden) for the beat.
    expect(screen.queryByRole('header', { name: 'Cancel token 012?' })).toBeNull();
    const c = screen.getByTestId('queue-card-tea-012');
    expect(within(c).getByText('Cancelled')).toBeOnTheScreen();
    const tick = within(c).getAllByText('✓', HIDDEN_OK);
    expect(tick.length).toBeGreaterThanOrEqual(1);
    for (const t of tick) expect(hiddenFromTalkBack(t)).toBe(true);
    expect(toastShown('Token 012 cancelled. 1 credit refunded.')).toBe(true);
    await advance(600);
    expect(screen.getByTestId('queue-card-tea-012')).toBeOnTheScreen();
    await advance(300);
    expect(screen.queryByTestId('queue-card-tea-012')).toBeNull();
    const last = focusNodes().at(-1);
    expect(last).toBeDefined();
    expect(nodeLabel(last).startsWith('Token 0 1 3,') || nodeText(last).startsWith('013')).toBe(true);
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(4000);
    expect(screen.queryByText('Token 012 cancelled. 1 credit refunded.')).toBeNull();

    // The last card, no refund → "Token 013 cancelled."; focus to the tab heading.
    sendEvent.mockClear();
    setFocus.mockClear();
    await openCancelFrom('queue-more-tea-013', '013');
    await press(radio('Ordered by mistake'));
    answerNext(okCancel(13, false));
    mockDb.rows = [];
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(toastShown('Token 013 cancelled.')).toBe(true);
    expect(screen.queryByText('Token 013 cancelled. 1 credit refunded.')).toBeNull();
    await advance(900);
    expect(screen.queryByTestId('queue-card-tea-013')).toBeNull();
    const head = focusNodes().at(-1);
    expect(head).toBeDefined();
    expect(`${nodeLabel(head)} ${nodeText(head)}`).toMatch(/Tea queue/);
    expect(vibrate).toHaveBeenCalledTimes(2);
  });

  it('forbidden (not own) → access-changed screen; center_inactive → turned-off screen; unauthorized → onAccessChanged', async () => {
    const A = row(12);
    mockDb.rows = [A];
    const v1 = await render(queue());
    await flush();
    await advance(100);
    await openCancelFrom('queue-more-tea-012', '012');
    await press(radio('Member left'));
    answerNext(refusal(403, 'forbidden'));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(screen.getByText('You no longer have access to the queue at E2E Center')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Cancel token 012?' })).toBeNull();
    expect(onAccessChanged).toHaveBeenCalledWith('forbidden');
    await v1.unmount();

    onAccessChanged.mockClear();
    const v2 = await render(queue());
    await flush();
    await advance(100);
    await openCancelFrom('queue-more-tea-012', '012');
    await press(radio('Member left'));
    answerNext(refusal(409, 'center_inactive'));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(screen.getByText('E2E Center is turned off')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Cancel token 012?' })).toBeNull();
    await v2.unmount();

    onAccessChanged.mockClear();
    await render(queue());
    await flush();
    await advance(100);
    await openCancelFrom('queue-more-tea-012', '012');
    await press(radio('Member left'));
    answerNext(refusal(401, 'unauthorized'));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(onAccessChanged).toHaveBeenCalledTimes(1);
    expect(onAccessChanged).toHaveBeenCalledWith('unauthorized');
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('visit_not_active → sheet copy + one queue re-read; own visit (is_own) → no Refund checkbox + line', async () => {
    mockDb.rows = [row(12), row(13, { is_own: true, tea_queued_at: ago(30_000) })];
    await mountQueue();
    await openCancelFrom('queue-more-tea-012', '012');
    await press(radio('Member left'));
    const r = reads();
    answerNext(refusal(409, 'visit_not_active', { visitStatus: 'cancelled', endReason: 'day_closed' }));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expectSheetError('This visit has already ended. Nothing was changed.', 'Cancel visit');
    expect(reads()).toBe(r + 1);
    await press(screen.getByRole('button', { name: 'Keep visit' }));
    await advance(200);

    await openCancelFrom('queue-more-tea-013', '013');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(OWN)).toBeOnTheScreen();
  });
});

// 05 B9 (a) — designer ruling, 10 Dec (spec UX §4 Validation): primary pressed with no reason → nothing sent, the hint
// "Choose a reason." shown, and focus moves to the "Reason" radiogroup on EVERY such press (one
// `sendAccessibilityEvent(group, 'focus')` or `setAccessibilityFocus`, allowing ≤ 150 ms delay); nothing announced.
describe('CancelSheet — B9 (a) no reason moves focus to the Reason group (UX §4 Validation)', () => {
  const isReasonGroup = (n: unknown) => {
    const p = (n as { props?: Record<string, unknown> } | null)?.props;
    return !!p && p.accessibilityRole === 'radiogroup' && p.accessibilityLabel === 'Reason';
  };
  const groupFocusCount = () => focusNodes().filter(isReasonGroup).length;

  it('each press with no reason → no request, "Choose a reason.", one focus on the radiogroup "Reason", no announcement', async () => {
    await openSheet(R12);
    await advance(300); // the sheet's own title focus is done
    expect(groupFocusCount()).toBe(0);

    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    await advance(150);
    expect(requests()).toBe(0);
    expect(screen.getAllByText('Choose a reason.').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('radiogroup', { name: 'Reason' })).toBeOnTheScreen();
    expect(groupFocusCount()).toBe(1);

    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    await advance(150);
    expect(requests()).toBe(0);
    expect(groupFocusCount()).toBe(2);
    expect(announced()).toEqual([]);
  });
});

// fix/05-bottom-inset (owner B9(g), Android 3-button navigation; #68 class): "Keep visit" is the sheet's last button
// and sat under the system navigation bar. Same contract as the BottomSheet case: bottom clearance of "Keep visit"
// (test-utils/bottomInset `bottomClearance`) ≥ KEEP_BASE + insets.bottom with insets.bottom = 48, and ≤ KEEP_BASE with
// 0 (KEEP_BASE = the clearance measured before the fix). Dynamic `useSafeAreaInsets().bottom`, not a fixed number.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../../test-utils/bottomInset';
describe('CancelSheet — "Keep visit" above the Android navigation bar (owner B9(g), #68)', () => {
  const KEEP_BASE = 32; // the BottomSheet content paddingBottom; "Keep visit" has no own marginBottom
  const keep = () => screen.getByRole('button', { name: 'Keep visit' });

  it('3-button navigation (insets.bottom = 48): "Keep visit" (cancel) and "Keep as is" (refund) sit ≥ base + 48 above the edge', async () => {
    const view = await render(b9gWithInsets(sheet(R12, 'cancel'), B9G_NAV));
    await flush();
    expect(b9gClearance(keep(), B9G_NAV)).toBeGreaterThanOrEqual(KEEP_BASE + B9G_NAV);
    await view.rerender(b9gWithInsets(sheet(R12, 'refund'), B9G_NAV));
    await flush();
    // Refund mode (Not served): the last button reads "Keep as is".
    expect(b9gClearance(screen.getByRole('button', { name: 'Keep as is' }), B9G_NAV)).toBeGreaterThanOrEqual(KEEP_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design (≤ base)', async () => {
    await render(b9gWithInsets(sheet(R12, 'cancel'), 0));
    await flush();
    expect(b9gClearance(keep(), 0)).toBeLessThanOrEqual(KEEP_BASE);
  });
});

// 07-B B10b — guest cancel (spec-07b UX §B6; UX-AC-B13; D-55 amended, D-65; C-2). Appended; the cases above are
// untouched. Contract pinned here (tester, B10b):
//   - The kind decides (UX §B0.2): a row with `visit_kind: 'guest'` (guest rows read `member_name` null, `is_own` false,
//     `refunded` false, spec M5) renders the guest branch of cancel mode: title "Cancel token 015?" (unchanged), line
//     "Guest · {tea} · {temp} · {shake}", consequence "Both drinks leave the queue. Settle any cash with the guest at the
//     counter; nothing is refunded in the app.", the same reason chips, NO checkbox and no text or label containing
//     "Refund" anywhere in the sheet, no muted own/refunded line, primary "Cancel visit" (danger fill), "Keep visit".
//   - Request: exactly `{action:'cancel', idempotencyKey, visitId, reason, refund:false}` (one call).
//   - In the Queue, success shows the toast "Guest token 015 cancelled." (and not the member toast "Token 015 cancelled.").
//   - `not_refundable` with `{visitKind:'guest'}` → the generic 05 queue copy (C-2: no guest-specific line).
const GUEST_CONSEQUENCE = 'Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app.';
const G15 = row(15, { visit_kind: 'guest', member_name: null, is_own: false, refunded: false });
const noRefundAnywhere = () => {
  expect(screen.queryAllByText(/Refund/, HIDDEN_OK)).toEqual([]);
  expect(screen.queryAllByLabelText(/Refund/, HIDDEN_OK)).toEqual([]);
};

describe('CancelSheet — UX-AC-B13 guest (spec-07b UX §B6)', () => {
  it('CancelSheet — UX-AC-B13 guest row: copy, no checkbox, no Refund text', async () => {
    await openSheet(G15);
    const title = screen.getByRole('header', { name: 'Cancel token 015?' });
    const line = screen.getByText('Guest · Ginger · Warm · Vanilla');
    const consequence = screen.getByText(GUEST_CONSEQUENCE);
    expect(screen.queryByText(CONSEQUENCE)).toBeNull();
    const group = screen.getByRole('radiogroup');
    expect(screen.getAllByRole('radio').map((r) => String(r.props.accessibilityLabel ?? textOf(r)))).toEqual(CHIPS);
    expect(screen.queryByRole('checkbox')).toBeNull();
    noRefundAnywhere();
    // No muted own / already-refunded line for a guest.
    expect(screen.queryByText(OWN)).toBeNull();
    expect(screen.queryByText(ALREADY)).toBeNull();
    const primary = screen.getByRole('button', { name: 'Cancel visit' });
    expect(minH(primary)).toBeGreaterThanOrEqual(56);
    expect(flat(primary).backgroundColor).toBe(colors.dangerSoft);
    const keep = screen.getByRole('button', { name: 'Keep visit' });
    const ord = orderOf(modalOf(title));
    const seq = [title, line, consequence, group, primary, keep].map(ord);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);

    // Busy keeps the guest primary wording ("Cancelling…") and still offers no refund.
    await press(radio('Member left'));
    const held = holdNext();
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeOnTheScreen();
    noRefundAnywhere();
    await settle(held, okCancel(15, false));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0]?.refunded ?? false).toBe(false);
  });

  it("CancelSheet — UX-AC-B13 guest request {action:'cancel', visitId, reason, refund:false} and toast", async () => {
    const M = row(14, { tea_queued_at: ago(4 * MIN) });
    const G = { ...G15, tea_queued_at: ago(2 * MIN) };
    mockDb.rows = [M, G];
    await mountQueue();
    await openCancelFrom('queue-more-tea-015', '015');
    expect(screen.getByText('Guest · Ginger · Warm · Vanilla')).toBeOnTheScreen();
    expect(screen.getByText(GUEST_CONSEQUENCE)).toBeOnTheScreen();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await press(radio('Member left'));
    answerNext(okCancel(15, false));
    mockDb.rows = [M];
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(1);
    expect(mockInvoke.mock.calls[0]![0]).toBe('queue-action');
    expect(Object.keys(bodyOf(0)).sort()).toEqual(['action', 'idempotencyKey', 'reason', 'refund', 'visitId']);
    expect(bodyOf(0)).toEqual({
      action: 'cancel',
      idempotencyKey: expect.any(String),
      visitId: visitId(15),
      reason: 'Member left',
      refund: false,
    });
    expect(screen.queryByRole('header', { name: 'Cancel token 015?' })).toBeNull();
    expect(toastShown('Guest token 015 cancelled.')).toBe(true);
    expect(screen.queryByText('Token 015 cancelled.')).toBeNull();
    expect(screen.queryByText(/1 credit refunded/)).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(900);
    expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
    // The member card next to it still opens the member sheet (the kind decides per row).
    await advance(4000);
    await openCancelFrom('queue-more-tea-014', '014');
    expect(screen.getByText('E2E Member 14 · Ginger · Warm · Vanilla')).toBeOnTheScreen();
    expect(screen.getByRole('checkbox')).toBeOnTheScreen();
    expect(screen.getByText(CONSEQUENCE)).toBeOnTheScreen();
  });

  it('CancelSheet — UX-AC-B13 not_refundable visitKind guest → generic 05 copy', async () => {
    await openSheet(G15);
    await press(radio('Member left'));
    answerNext(refusal(409, 'not_refundable', { visitKind: 'guest' }));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(requests()).toBe(1);
    expect(bodyOf(0).refund).toBe(false);
    expectSheetError("The shake was served, so this visit can't be refunded here.", 'Cancel visit');
    expect(screen.queryByText(/Guests pay in cash/)).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
  });
});

// 11 B4 (batch W-B-TAKEOVER; ux §2j, §7 cancel.consequence.ready; UX-AC-14; spec E-16 "CancelSheet.test.tsx (+ ready
// consequence)", additive). Appended; every case above is untouched. Contract (tester, B4):
//   - Cancel mode, member visit: when either drink is `ready`, the consequence reads exactly "Both drinks leave the queue,
//     including a drink that is ready. The credit stays used unless you refund it." (in the 05 line's place, same
//     order); otherwise the 05 line stays. The refund checkbox, chips and request are unchanged.
//   - In the Queue, "⋯" → "Cancel visit…" opens the same sheet from a colleague's card in All (no ownership check, O-4
//     (a)) and from this phone's own card; a Ready drink shows the Ready consequence there too.
//   [open→not pinned: a GUEST visit with a Ready drink; ux §2j names the member line only. The guest line stays as 07-B.]
const CONSEQUENCE_READY =
  'Both drinks leave the queue, including a drink that is ready. The credit stays used unless you refund it.';
const OTHER_STAFF = '88888888-0000-4000-8000-00000000000b';

describe('CancelSheet — 11 B4 Ready consequence (ux §2j; UX-AC-14)', () => {
  it.each([
    ['tea ready', { tea_state: 'ready', tea_owner_id: OTHER_STAFF, tea_owner_name: 'E2E Staff B', tea_is_mine: false }],
    [
      'shake ready',
      { tea_state: 'completed', shake_state: 'ready', shake_queued_at: ago(MIN), shake_owner_id: OTHER_STAFF, shake_owner_name: 'E2E Staff B', shake_is_mine: false },
    ],
  ] as const)('%s → the Ready consequence in the 05 place (title → line → consequence → chips → Refund → primary)', async (_l, over) => {
    await openSheet({ ...R12, ...over });
    const title = screen.getByRole('header', { name: 'Cancel token 012?' });
    const consequence = screen.getByText(CONSEQUENCE_READY);
    expect(screen.queryByText(CONSEQUENCE)).toBeNull();
    const group = screen.getByRole('radiogroup');
    const box = screen.getByRole('checkbox');
    const primary = screen.getByRole('button', { name: 'Cancel visit' });
    const ord = orderOf(modalOf(title));
    const seq = [title, consequence, group, box, primary].map(ord);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
    expect(consequence.props.numberOfLines).toBeUndefined();
    // Same request as 05.
    await press(radio('Member left'));
    answerNext(okCancel(12, false));
    await press(screen.getByRole('button', { name: 'Cancel visit' }));
    expect(bodyOf(0)).toEqual({ action: 'cancel', idempotencyKey: expect.any(String), visitId: visitId(12), reason: 'Member left', refund: false });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['tea queued', {}],
    ['tea preparing', { tea_state: 'preparing', tea_owner_id: OTHER_STAFF, tea_is_mine: false }],
    ['tea served, shake locked', { tea_state: 'served' }],
    ['shake preparing', { tea_state: 'completed', shake_state: 'preparing', shake_queued_at: ago(MIN), shake_owner_id: OTHER_STAFF }],
  ] as const)('%s (no drink ready) → the 05 consequence', async (_l, over) => {
    await openSheet({ ...R12, ...over });
    expect(screen.getByText(CONSEQUENCE)).toBeOnTheScreen();
    expect(screen.queryByText(CONSEQUENCE_READY)).toBeNull();
  });

  it("in the Queue: a colleague's Ready card in All and this phone's own card both open the cancel sheet; Ready → Ready line", async () => {
    // 015: E2E Staff B's ready tea; 016: this phone's preparing tea.
    const B15 = row(15, {
      tea_state: 'ready',
      tea_queued_at: ago(9 * MIN),
      tea_preparing_at: ago(8 * MIN),
      tea_ready_at: ago(5 * MIN),
      tea_owner_id: OTHER_STAFF,
      tea_owner_name: 'E2E Staff B',
      tea_is_mine: false,
    });
    const M16 = row(16, {
      tea_state: 'preparing',
      tea_queued_at: ago(7 * MIN),
      tea_preparing_at: ago(2 * MIN),
      tea_owner_id: '88888888-0000-4000-8000-00000000000a',
      tea_owner_name: 'E2E Staff',
      tea_is_mine: true,
    });
    mockDb.rows = [B15, M16];
    await mountQueue();
    // My queue lists only this phone's 016.
    expect(screen.queryByTestId('queue-card-tea-015')).toBeNull();
    await openCancelFrom('queue-more-tea-016', '016');
    expect(screen.getByText(CONSEQUENCE)).toBeOnTheScreen();
    await press(screen.getByRole('button', { name: 'Keep visit' }));
    await advance(300);

    await press(screen.getByTestId('queue-filter-all'));
    await openCancelFrom('queue-more-tea-015', '015');
    expect(screen.getByText('E2E Member 15 · Ginger · Warm · Vanilla')).toBeOnTheScreen();
    expect(screen.getByText(CONSEQUENCE_READY)).toBeOnTheScreen();
    expect(screen.getByRole('checkbox')).toBeOnTheScreen();
    expect(requests()).toBe(0);
  });
});

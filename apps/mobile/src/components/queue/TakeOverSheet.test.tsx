// 11 B4 (batch W-B-TAKEOVER) — `TakeOverSheet`: confirm a takeover of a colleague's open token (ux §2e, §0 3, §0 10, §7
// queue.takeover; UX-AC-8 sheet part, UX-AC-9 refusal part, UX-AC-21 sizes, UX-AC-22 sheet focus, UX-AC-23 wrap; spec
// AC-16 (codes), AC-22 (`takeover` body), D-48 (key); plan B4).
// Contract (tester, B4; [open→pinned] = a detail ux/plan left open):
//   - Named export of apps/mobile/src/components/queue/TakeOverSheet.tsx, built on the shared `BottomSheet` (visible
//     while mounted; the Queue mounts it to open it and unmounts it to close it, as `CancelSheet`/`GuestVisitSheet`).
//     Props [open→pinned: the plan names `{ row, ownerName, onDone }`; the order kind, the close and the refusal
//     callbacks are needed too]: `{ row: StaffQueueRow, kind: 'tea' | 'shake', ownerName: string | null,
//     onDone(body), onClose(), onRefused(code, body) }`. `ownerName` null → "another staff member".
//   - Layout, tree (= TalkBack) order: title (h2, role header, testID `takeover-title`) "Take over token 015 from E2E
//     Staff B?" → line "{member name | Guest} · {drinks} · {staff pill}" (tea "Ginger · Warm", shake "Vanilla" plus
//     10's ice "· With ice") → consequence "{name}'s phone will stop showing it. You will finish it: mark it ready."
//     (Preparing) / "…: mark it served." (Ready) → [error line] → primary "Take over" (testID `takeover-confirm`,
//     ≥ 56 dp, green fill) → secondary "Keep with {name}" (testID `takeover-keep`, ≥ 48 dp). Inside the sheet's modal
//     focus trap (`accessibilityViewIsModal`); focus starts on the title; hardware back closes. No reason field (owner
//     O-2 (a)): no TextInput, no radio. No `numberOfLines` on the sheet's texts (320 dp / 200 %).
//   - Confirm (tap 2): exactly ONE `queue-action` call, body keys exactly `action, idempotencyKey, orderId,
//     expectedOwnerId` = `{ action: 'takeover', orderId: <kind>_order_id, expectedOwnerId: <kind>_owner_id }`, key made
//     on the press (`expo` `uuid.v4()`). Busy: primary "Taking over…", primary/Keep/Close disabled, back does nothing,
//     a second press sends nothing.
//   - 200 `ok` (noop false, or noop true = already this phone's) → `onDone(body)` once; `onClose`/`onRefused` not called
//     (the host closes the sheet and runs the card's beat, toast, vibration and focus: QueueScreen tests).
//   - Definite refusal → error line ABOVE the primary, focused (`sendAccessibilityEvent(node,'focus')` or
//     `setAccessibilityFocus`), not in a live region, nothing announced, no vibration; `onRefused(code, body)` once (the
//     host re-reads once); "Keep with {name}" then closes (`onClose`). Copy (ux §2e, local to the sheet; `errorCopy`'s
//     `owner_changed` stays generic):
//       open_token_exists {tokenNo}            → "Finish token {tokenNo} first. Nothing was changed."
//       state_changed / visit_not_active      → "Token {token} has already moved on. Nothing was changed."
//       owner_changed                         → "Token {token} was already taken over by {name}. Nothing was changed."
//                                               {name} = the CURRENT `row` prop's `<kind>_owner_name` when its
//                                               `<kind>_owner_id` differs from the expectedOwnerId that was sent (the
//                                               host passes the re-read row), else "another staff member".
//   - Access codes (forbidden, center_inactive, unauthorized, pin_change_required) → `onRefused(code, body)` once (the
//     host shows its §2g screens); `onDone` not called.
//   - No answer (network / 5xx / timeout) → "We couldn't confirm this change. Try again to check." (the "!" glyph
//     hidden) + "Try again" (same key AND same body); Keep stays enabled and closes; `onRefused` not called. A new
//     mount sends a new key.
// Loading: new module in B4 → loaded through `jest.requireActual` (06 W1 rule), so `typecheck` stays green and every
// test fails alone with "Cannot find module './TakeOverSheet'" until the builder adds it.
// Lessons applied: jest.clearAllMocks in beforeEach; host-tree walks; includeHiddenElements for glyphs; await unmount;
// no JSON.stringify of the tree; netinfo mocked.
type Invoke = (body: Record<string, unknown>) => Promise<unknown>;
const mockInvoke = jest.fn<ReturnType<Invoke>, Parameters<Invoke>>();
jest.mock('../../lib/queue', () => ({
  invokeQueueAction: (body: Record<string, unknown>) => mockInvoke(body),
}));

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

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType, ReactElement } from 'react';
import { AccessibilityInfo, StyleSheet, Vibration } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors } from '../../lib/theme';

type TakeOverSheetProps = {
  row: StaffQueueRow;
  kind: 'tea' | 'shake';
  ownerName: string | null;
  onDone(body: unknown): void;
  onClose(): void;
  onRefused(code: string, body: unknown): void;
};
/** Non-literal specifier: a missing module fails the calling test only (06 W1 rule). */
const SHEET_MODULE = ['.', 'TakeOverSheet'].join('/');
const loadSheet = (): ComponentType<TakeOverSheetProps> =>
  jest.requireActual<{ TakeOverSheet: ComponentType<TakeOverSheetProps> }>(SHEET_MODULE).TakeOverSheet;

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const T0 = new Date('2026-12-23T05:00:00.000Z').getTime();
const MIN = 60_000;
const ago = (ms: number) => new Date(T0 - ms).toISOString();
const CENTER = '11111111-0000-4000-8000-000000000001';
const VISIT_15 = '22222222-0000-4000-8000-000000000015';
const TEA_15 = '33333333-0000-4000-8000-000000000015';
const SHAKE_15 = '44444444-0000-4000-8000-000000000015';
const STAFF_B = '88888888-0000-4000-8000-00000000000b';
const STAFF_C = '88888888-0000-4000-8000-00000000000c';
const ME = '88888888-0000-4000-8000-00000000000a';

const row = (over: Partial<StaffQueueRow> = {}): StaffQueueRow => ({
  visit_id: VISIT_15,
  center_id: CENTER,
  service_day: '2026-12-23',
  token_no: 15,
  visit_status: 'active',
  member_name: 'E2E Member 15',
  is_own: false,
  tea_order_id: TEA_15,
  tea_state: 'ready',
  tea_label: 'Ginger',
  temperature_label: 'Warm',
  surprise: false,
  tea_queued_at: ago(12 * MIN),
  tea_state_changed_at: ago(9 * MIN),
  tea_preparing_at: ago(11 * MIN),
  tea_ready_at: ago(9 * MIN),
  tea_owner_id: STAFF_B,
  tea_owner_name: 'E2E Staff B',
  tea_is_mine: false,
  tea_owner_since: ago(11 * MIN),
  shake_order_id: SHAKE_15,
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: ago(12 * MIN),
  refunded: false,
  ...over,
});
const READY_TEA = row();
const PREPARING_TEA = row({ tea_state: 'preparing', tea_ready_at: null, tea_state_changed_at: ago(11 * MIN) });
const PREPARING_SHAKE = row({
  tea_state: 'completed',
  tea_owner_id: null,
  tea_owner_name: null,
  tea_owner_since: null,
  shake_state: 'preparing',
  shake_queued_at: ago(6 * MIN),
  shake_preparing_at: ago(4 * MIN),
  shake_state_changed_at: ago(4 * MIN),
  shake_owner_id: STAFF_B,
  shake_owner_name: 'E2E Staff B',
  shake_is_mine: false,
  shake_owner_since: ago(4 * MIN),
  ice_label: 'With ice',
});
const GUEST_READY = row({ visit_kind: 'guest', member_name: null });

// ---------- answers (lib/queue QueueInvokeResult shapes) ----------
const okTakeover = (over: Record<string, unknown> = {}) => ({
  kind: 'ok',
  body: { ok: true, noop: false, orderId: TEA_15, kind: 'tea', state: 'ready', visitId: VISIT_15, tokenNo: 15, ownerId: ME, ...over },
});
const refused = (code: string, extra: Record<string, unknown> = {}, status = 409) => ({
  kind: 'refused',
  status,
  code,
  body: { ok: false, code, ...extra },
});
const NO_ANSWER = { kind: 'no_answer' };

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const answerNext = (a: unknown) => mockInvoke.mockImplementationOnce(async () => a);
const holdNext = () => {
  const d = deferred<unknown>();
  mockInvoke.mockImplementationOnce(() => d.promise);
  return d;
};
const requests = () => mockInvoke.mock.calls.length;
const bodyOf = (n: number) => mockInvoke.mock.calls[n]![0];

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
const settle = async (d: Deferred<unknown>, a: unknown) => {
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
const isDisabled = (el: unknown) =>
  Boolean(((el as HostNode).props.accessibilityState as { disabled?: boolean } | undefined)?.disabled) ||
  Boolean((el as HostNode).props.disabled);
const HIDDEN_OK = { includeHiddenElements: true } as const;

const NO_ANSWER_COPY = "We couldn't confirm this change. Try again to check.";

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

const onDone = jest.fn();
const onClose = jest.fn();
const onRefused = jest.fn();
const sheet = (r: StaffQueueRow, kind: 'tea' | 'shake' = 'tea', ownerName: string | null = 'E2E Staff B'): ReactElement => {
  const TakeOverSheet = loadSheet();
  return <TakeOverSheet row={r} kind={kind} ownerName={ownerName} onDone={onDone} onClose={onClose} onRefused={onRefused} />;
};
const openSheet = async (r: StaffQueueRow = READY_TEA, kind: 'tea' | 'shake' = 'tea', ownerName: string | null = 'E2E Staff B') => {
  const view = await render(sheet(r, kind, ownerName));
  await flush();
  return view;
};
const confirm = () => screen.getByTestId('takeover-confirm');
const keep = () => screen.getByTestId('takeover-keep');
/** The copy is in the sheet, above the primary, focused, not in a live region, nothing announced. */
const expectSheetLine = (copy: string) => {
  const line = screen.getByText(copy);
  expect(screen.getAllByText(copy)).toHaveLength(1);
  const pr = confirm();
  expect(modalOf(line)).toBe(modalOf(pr));
  const ord = orderOf(modalOf(pr));
  expect(ord(line)).toBeLessThan(ord(pr));
  expect(inLiveRegion(line)).toBe(false);
  expect(focusedOn(copy)).toBe(true);
  expect(announced()).toEqual([]);
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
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

describe('TakeOverSheet — layout (ux §2e; UX-AC-8 sheet part, UX-AC-21, UX-AC-22, UX-AC-23)', () => {
  it('Ready tea: title, line, consequence "mark it served", Take over / Keep with; order; trap; focus on the title; no reason field', async () => {
    await openSheet();
    const title = screen.getByTestId('takeover-title');
    expect(textOf(title)).toBe('Take over token 015 from E2E Staff B?');
    expect(title.props.accessibilityRole).toBe('header');
    expect(screen.getByRole('header', { name: 'Take over token 015 from E2E Staff B?' })).toBe(title);
    const line = screen.getByText('E2E Member 15 · Ginger · Warm · Ready');
    const consequence = screen.getByText("E2E Staff B's phone will stop showing it. You will finish it: mark it served.");
    const primary = confirm();
    expect(textOf(primary)).toBe('Take over');
    expect(primary.props.accessibilityRole).toBe('button');
    expect(isDisabled(primary)).toBe(false);
    expect(minH(primary)).toBeGreaterThanOrEqual(56);
    expect(flat(primary).backgroundColor).toBe(colors.green);
    const k = keep();
    expect(textOf(k)).toBe('Keep with E2E Staff B');
    expect(k.props.accessibilityRole).toBe('button');
    expect(minH(k)).toBeGreaterThanOrEqual(48);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(minH(close)).toBeGreaterThanOrEqual(48);
    // No reason field (owner O-2 (a)).
    const inputs: HostNode[] = [];
    const walkInputs = (n: HostNode | string) => {
      if (typeof n === 'string') return;
      if (n.type === 'TextInput') inputs.push(n);
      n.children.forEach(walkInputs);
    };
    walkInputs(modalOf(title)!);
    expect(inputs).toHaveLength(0);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByRole('radiogroup')).toBeNull();

    // Inside the modal focus trap; TalkBack order title → line → consequence → Take over → Keep.
    const modal = modalOf(title);
    expect(modal).not.toBeNull();
    const trap = ancestors(title).find((n) => n.props.accessibilityViewIsModal === true);
    expect(trap).toBeDefined();
    for (const el of [line, consequence, primary, k]) {
      expect(modalOf(el)).toBe(modal);
      expect(ancestors(el)).toContain(trap);
    }
    const ord = orderOf(modal);
    const seq = [title, line, consequence, primary, k].map(ord);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);

    // Focus starts on the title; opening sends nothing.
    await advance(300);
    expect(focusNodes().some((n) => nodeText(n) === 'Take over token 015 from E2E Staff B?')).toBe(true);
    expect(requests()).toBe(0);
    expect(announced()).toEqual([]);
  });

  it('Preparing → "…You will finish it: mark it ready."; shake with ice; guest line', async () => {
    let view = await openSheet(PREPARING_TEA);
    expect(screen.getByText('E2E Member 15 · Ginger · Warm · Preparing')).toBeOnTheScreen();
    expect(screen.getByText("E2E Staff B's phone will stop showing it. You will finish it: mark it ready.")).toBeOnTheScreen();
    await view.unmount();

    view = await openSheet(PREPARING_SHAKE, 'shake');
    expect(textOf(screen.getByTestId('takeover-title'))).toBe('Take over token 015 from E2E Staff B?');
    expect(screen.getByText('E2E Member 15 · Vanilla · With ice · Preparing')).toBeOnTheScreen();
    expect(screen.getByText("E2E Staff B's phone will stop showing it. You will finish it: mark it ready.")).toBeOnTheScreen();
    await view.unmount();

    await openSheet(GUEST_READY);
    expect(screen.getByText('Guest · Ginger · Warm · Ready')).toBeOnTheScreen();
    expect(screen.getByText("E2E Staff B's phone will stop showing it. You will finish it: mark it served.")).toBeOnTheScreen();
  });

  it('owner without a visible name → "another staff member" in the title and on Keep', async () => {
    await openSheet(row({ tea_owner_name: null }), 'tea', null);
    expect(textOf(screen.getByTestId('takeover-title'))).toBe('Take over token 015 from another staff member?');
    expect(textOf(keep())).toBe('Keep with another staff member');
  });

  it('320 dp / 200 %: no text of the sheet is cut (no numberOfLines)', async () => {
    await openSheet();
    for (const el of [
      screen.getByTestId('takeover-title'),
      screen.getByText('E2E Member 15 · Ginger · Warm · Ready'),
      screen.getByText("E2E Staff B's phone will stop showing it. You will finish it: mark it served."),
    ]) {
      expect(el.props.numberOfLines).toBeUndefined();
    }
    for (const t of screen.getAllByText(/^(Take over|Keep with E2E Staff B)$/, HIDDEN_OK)) expect(t.props.numberOfLines).toBeUndefined();
    // The content sits in a ScrollView (the shared sheet scrolls), so "Take over" stays reachable.
    let n: HostNode | null = (confirm() as unknown as HostNode).parent;
    while (n && n.type !== 'RCTScrollView') n = n.parent;
    expect(n).not.toBeNull();
  });
});

describe('TakeOverSheet — confirm (UX-AC-8: tap 2 sends one request; D-48)', () => {
  it("one request {action:'takeover', orderId, expectedOwnerId}; busy \"Taking over…\" locks the sheet; ok → onDone once", async () => {
    await openSheet();
    const held = holdNext();
    await press(confirm());
    expect(requests()).toBe(1);
    expect(Object.keys(bodyOf(0)).sort()).toEqual(['action', 'expectedOwnerId', 'idempotencyKey', 'orderId']);
    expect(bodyOf(0)).toEqual({ action: 'takeover', orderId: TEA_15, expectedOwnerId: STAFF_B, idempotencyKey: expect.any(String) });
    // Busy: label, every control locked; a second press and the hardware back do nothing.
    expect(textOf(confirm())).toBe('Taking over…');
    expect(isDisabled(confirm())).toBe(true);
    expect(isDisabled(keep())).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: 'Close' }))).toBe(true);
    await press(confirm());
    await press(keep());
    const modal = modalOf(confirm());
    (modal!.props.onRequestClose as () => void)();
    expect(requests()).toBe(1);
    expect(onClose).not.toHaveBeenCalled();

    await settle(held, okTakeover());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onRefused).not.toHaveBeenCalled();
    expect(announced()).toEqual([]);
  });

  it('shake: orderId and expectedOwnerId of the shake order', async () => {
    await openSheet(PREPARING_SHAKE, 'shake');
    answerNext(okTakeover({ orderId: SHAKE_15, kind: 'shake', state: 'preparing' }));
    await press(confirm());
    expect(bodyOf(0)).toEqual({ action: 'takeover', orderId: SHAKE_15, expectedOwnerId: STAFF_B, idempotencyKey: expect.any(String) });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('ok noop:true (already this phone\'s) → onDone once, no refusal line', async () => {
    await openSheet();
    answerNext(okTakeover({ noop: true }));
    await press(confirm());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onRefused).not.toHaveBeenCalled();
    expect(screen.queryByText(/Nothing was changed\./)).toBeNull();
  });

  it('Keep, Close and hardware back before sending → onClose, nothing sent', async () => {
    let view = await openSheet();
    await press(keep());
    expect(onClose).toHaveBeenCalledTimes(1);
    await view.unmount();
    view = await openSheet();
    await press(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    await view.unmount();
    await openSheet();
    (modalOf(confirm())!.props.onRequestClose as () => void)();
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(requests()).toBe(0);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('TakeOverSheet — refusals in the sheet (ux §2e Refusals; UX-AC-9, UX-AC-22)', () => {
  it.each([
    [
      'open_token_exists',
      { tokenNo: 11, kind: 'tea', orderId: '33333333-0000-4000-8000-000000000011', centerId: CENTER, centerName: 'E2E Center' },
      'Finish token 011 first. Nothing was changed.',
    ],
    ['state_changed', { tokenNo: 15, currentState: 'served', visitStatus: 'active' }, 'Token 015 has already moved on. Nothing was changed.'],
    ['visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' }, 'Token 015 has already moved on. Nothing was changed.'],
    ['owner_changed', { tokenNo: 15, currentState: 'ready' }, 'Token 015 was already taken over by another staff member. Nothing was changed.'],
  ] as const)('%s → "%s" above Take over, focused, not announced; onRefused once; Keep closes', async (code, extra, copy) => {
    await openSheet();
    answerNext(refused(code, extra));
    await press(confirm());
    expect(requests()).toBe(1);
    expectSheetLine(copy);
    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(onRefused.mock.calls[0]![0]).toBe(code);
    expect(onDone).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    expect(screen.queryByText(NO_ANSWER_COPY)).toBeNull();
    await press(keep());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('owner_changed names the new holder from the re-read row the host passes in', async () => {
    const view = await openSheet();
    answerNext(refused('owner_changed', { tokenNo: 15, currentState: 'ready' }));
    await press(confirm());
    expectSheetLine('Token 015 was already taken over by another staff member. Nothing was changed.');
    // The host re-reads once and passes the fresh row: 015 is now E2E Staff C's.
    const TakeOverSheet = loadSheet();
    await view.rerender(
      <TakeOverSheet
        row={row({ tea_owner_id: STAFF_C, tea_owner_name: 'E2E Staff C', tea_owner_since: ago(MIN) })}
        kind="tea"
        ownerName="E2E Staff B"
        onDone={onDone}
        onClose={onClose}
        onRefused={onRefused}
      />,
    );
    await flush();
    expect(screen.getByText('Token 015 was already taken over by E2E Staff C. Nothing was changed.')).toBeOnTheScreen();
    expect(screen.queryByText('Token 015 was already taken over by another staff member. Nothing was changed.')).toBeNull();
    expect(requests()).toBe(1);
  });

  it.each(['forbidden', 'center_inactive', 'unauthorized', 'pin_change_required'] as const)(
    'access code %s → onRefused(code) once, no onDone',
    async (code) => {
      await openSheet();
      answerNext(refused(code, {}, code === 'unauthorized' ? 401 : code === 'forbidden' ? 403 : 409));
      await press(confirm());
      expect(onRefused).toHaveBeenCalledTimes(1);
      expect(onRefused.mock.calls[0]![0]).toBe(code);
      expect(onDone).not.toHaveBeenCalled();
      expect(vibrate).not.toHaveBeenCalled();
    },
  );

  it('no answer → error line + "Try again" (same key and body); Keep stays enabled and closes; a new mount sends a new key', async () => {
    let view = await openSheet();
    answerNext(NO_ANSWER);
    await press(confirm());
    const line = screen.getByText(NO_ANSWER_COPY);
    expect(inLiveRegion(line)).toBe(false);
    expect(focusedOn(NO_ANSWER_COPY)).toBe(true);
    // The "!" glyph is hidden from TalkBack.
    const bang = screen.queryAllByText('!', HIDDEN_OK);
    for (const g of bang) {
      const n = g as unknown as HostNode;
      expect(n.props.importantForAccessibility === 'no' || ancestors(n).some((a) => a.props.importantForAccessibility === 'no-hide-descendants')).toBe(true);
    }
    expect(onRefused).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(isDisabled(keep())).toBe(false);

    answerNext(okTakeover());
    await press(screen.getByRole('button', { name: 'Try again' }));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(bodyOf(0));
    expect(bodyOf(1).idempotencyKey).toBe(bodyOf(0).idempotencyKey);
    expect(onDone).toHaveBeenCalledTimes(1);
    await view.unmount();

    // No answer, then Keep: closes without sending; a re-mounted sheet sends a new key.
    view = await openSheet();
    answerNext(NO_ANSWER);
    await press(confirm());
    const firstKey = bodyOf(2).idempotencyKey;
    await press(keep());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(requests()).toBe(3);
    await view.unmount();
    await openSheet();
    answerNext(okTakeover());
    await press(confirm());
    expect(requests()).toBe(4);
    expect(bodyOf(3).idempotencyKey).not.toBe(firstKey);
  });
});

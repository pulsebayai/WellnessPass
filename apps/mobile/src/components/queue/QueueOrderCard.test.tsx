// 05 B4a — `QueueOrderCard` (spec UX §0 2–5, §2c, §2e, §2g; plan B4a; AC-29 UI, AC-33 testIDs; UX-AC-4, 5, 6, 16
// card part, 23 card part, 24 card focus; owner Q-2 staff vibration, Q-4 "Waiting n min").
// Contract (tester, B4a; details the plan left open are marked [open→pinned]):
//   - `QueueOrderCard({ row, kind, online, queueAction, onMore, onRefusal, onConfirmed })` (named export,
//     components/queue/QueueOrderCard.tsx), props as plan B4a / P-18.
//   - "Held action double" = the REAL `useQueueAction()` (WB1) passed as `queueAction`, with `invokeQueueAction`
//     (lib/queue) replaced by a held jest double, so "requests" = calls of `invokeQueueAction` and "same key/body" is
//     the body the double receives. [open→pinned] The card sends through `queueAction.send(cardKey, request)` /
//     `queueAction.retry(cardKey)`; cardKey is the card's choice.
//   - [open→pinned] Request per press: `{ action: 'step', orderId: <row tea_order_id | shake_order_id>,
//     expectedState: <row state of that kind> }`, and from `queued` `{ action: 'start', orderId }` (11 A5, AC-31:
//     `queueActionFor(state)`, never `advance`; staff "Tea done" is `step` from `served`; `tea_done` is the
//     member's action, spec M2 `member_complete_tea`).
//   - [open→pinned] After an ok answer the card shows the server state from the reply (`body.state`, the advance
//     shape of spec M2 (7)) — "✓ <confirmed>" for 800 ms (button `accessibilityState.disabled`, presses send
//     nothing), then that state's pill + next action — without waiting for a new `row` prop; `onConfirmed()` is
//     called once per confirmed answer; `Vibration.vibrate(40)` once. A state that leaves the tab (tea `completed`,
//     shake `served`) → after the beat the card renders nothing (no `queue-card-…` element) even though the `row`
//     prop is unchanged (the screen's next read removes the row).
//   - No answer → error line (danger, "!" glyph in its own hidden Text) "We couldn't confirm this change. Try again
//     to check." + "Try again" button (≥ 48 dp), focus on the line (`AccessibilityInfo.sendAccessibilityEvent(node,
//     'focus')` or `setAccessibilityFocus`), nothing announced and the line not in a live region (focus or announce,
//     never both). Try again → `retry`: the double receives the identical body (same key, orderId, expectedState).
//   - A new `row` showing the target state while that error shows → error + Try again gone, new pill + action, no
//     beat, no vibration, and `queueAction.drop(cardKey)` called (UX §0 6).
//   - `state_changed` (409 body `{currentState, tokenNo, visitStatus}`) → pill + action of `currentState`, info line
//     "Already updated on another phone. Now: <staff pill label>." (ink, not danger; no "!"), focused, not announced,
//     no vibration, `onRefusal` NOT called. currentState that leaves the tab → "Already done on another phone." for
//     800 ms, then the card renders nothing.
//   - [open→pinned] Any other refusal → `onRefusal(code, body)` once (the screen decides), no vibration.
//   - "Waiting n min" from the kind's `*_queued_at` and the device clock (floor of whole minutes), "Waiting under 1
//     min" below 1 minute; none on a tea `served` card.
//   - Offline: pill fill removed (no mint ancestor up to the card), pill text `colors.muted`, glyph kept; primary and
//     "⋯" disabled; "Connect to the internet to update orders." under the primary; presses send nothing.
//   - a11y: one summary element with label "Token 0 1 2, E2E Member, Ginger, warm, new, checked in 10:25 am, waiting 4
//     minutes." (11 B2, E-16: ux §2c a11y summary gains "checked in {time}" before the wait; times in India time)
//     (surprise: "…, Mint, warm, surprise, …"); primary role button, label "<action>, token 0 1 2", minHeight ≥ 56;
//     overflow role button, label "More for token 0 1 2", ≥ 48 × 48, calls `onMore(row, kind)`; token Text
//     `maxFontSizeMultiplier` 1.5; glyphs hidden. Gap ≥ 24 dp: jest has no layout, so the test checks the structural
//     proxy (overflow not in the primary's parent; overflow either before the member name in tree order or absolutely
//     positioned at the top: `position: 'absolute'`, numeric `top`, no `bottom`; primary after the drinks line). The
//     pixel gap is a manual check (B9).
//   - testIDs: `queue-card-<kind>-<token>`, `queue-action-<kind>-<token>`, `queue-more-<kind>-<token>` with
//     `formatToken` (e.g. `queue-card-tea-012`; Maestro `output.token` is "012").
type Invoke = (body: Record<string, unknown>) => Promise<unknown>;
const mockInvoke = jest.fn<ReturnType<Invoke>, Parameters<Invoke>>();
jest.mock('../../lib/queue', () => ({
  invokeQueueAction: (body: Record<string, unknown>) => mockInvoke(body),
}));

let mockUuidN = 0;
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  uuid: {
    v4: () => {
      mockUuidN += 1;
      return `55555555-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
    },
  },
}));

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { useMemo } from 'react';
import { AccessibilityInfo, StyleSheet, Vibration } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors } from '../../lib/theme';
import { useQueueAction } from '../../lib/useQueueAction';
import { QueueOrderCard } from './QueueOrderCard';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const T0 = new Date('2026-12-10T05:00:00.000Z');
const ago = (ms: number) => new Date(T0.getTime() - ms).toISOString();
const MIN = 60_000;

const VISIT_1 = '22222222-0000-4000-8000-000000000001';
const VISIT_2 = '22222222-0000-4000-8000-000000000002';
const TEA_1 = '33333333-0000-4000-8000-000000000001';
const SHAKE_1 = '33333333-0000-4000-8000-000000000011';
const TEA_2 = '33333333-0000-4000-8000-000000000002';
const SHAKE_2 = '33333333-0000-4000-8000-000000000012';
const CENTER = '11111111-0000-4000-8000-000000000001';

const row = (over: Partial<StaffQueueRow> = {}): StaffQueueRow => ({
  visit_id: VISIT_1,
  center_id: CENTER,
  service_day: '2026-12-10',
  token_no: 12,
  visit_status: 'active',
  member_name: 'E2E Member',
  is_own: false,
  tea_order_id: TEA_1,
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Warm',
  surprise: false,
  tea_queued_at: ago(4 * MIN + 30_000),
  tea_state_changed_at: ago(4 * MIN + 30_000),
  shake_order_id: SHAKE_1,
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: ago(4 * MIN + 30_000),
  refunded: false,
  ...over,
});
const ROW_13 = (over: Partial<StaffQueueRow> = {}) =>
  row({ visit_id: VISIT_2, token_no: 13, tea_order_id: TEA_2, shake_order_id: SHAKE_2, ...over });

const okBody = (kind: 'tea' | 'shake', state: string, over: Record<string, unknown> = {}) => ({
  kind: 'ok',
  body: {
    ok: true,
    noop: false,
    orderId: kind === 'tea' ? TEA_1 : SHAKE_1,
    kind,
    state,
    visitId: VISIT_1,
    visitStatus: kind === 'shake' && state === 'served' ? 'completed' : 'active',
    tokenNo: 12,
    teaState: kind === 'tea' ? state : 'completed',
    shakeState: kind === 'shake' ? state : state === 'completed' ? 'queued' : 'locked',
    ...over,
  },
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
/** Next invoke is held until the test resolves it. */
const hold = () => {
  const d = deferred<unknown>();
  mockInvoke.mockImplementationOnce(() => d.promise);
  return d;
};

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
const requests = () => mockInvoke.mock.calls.length;
const bodyOf = (n: number) => mockInvoke.mock.calls[n]![0];

// ---------- tree helpers ----------
const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const size = (el: unknown, dim: 'Height' | 'Width') => {
  const st = flat(el);
  return Number(st[`min${dim}`] ?? st[dim.toLowerCase()] ?? 0);
};
/** Visible text of a subtree: each Text's own strings, joined by one space. */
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
/**
 * Readable text of a node handed to a focus call. The card passes a real ref (a host instance: `props`, but no
 * `children` array), so walk `props.children` (strings, numbers, arrays, nested elements) like 04's `b9NodeText`;
 * fall back to the node's accessibilityLabel.
 */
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
const ancestors = (el: unknown): HostNode[] => {
  const out: HostNode[] = [];
  let n = (el as HostNode).parent;
  while (n) {
    out.push(n);
    n = n.parent;
  }
  return out;
};
const inLiveRegion = (el: unknown) =>
  [el as HostNode, ...ancestors(el)].some((n) => n.props.accessibilityLiveRegion === 'polite' || n.props.accessibilityLiveRegion === 'assertive');
/**
 * Hidden from Android TalkBack (R1 is Android only): the element itself has `importantForAccessibility` "no" or
 * "no-hide-descendants", or an ancestor has "no-hide-descendants". `accessibilityElementsHidden` alone is iOS-only and
 * an ancestor's "no" does not hide its children on Android, so neither counts.
 */
const isHidden = (el: unknown) =>
  (el as HostNode).props.importantForAccessibility === 'no' ||
  [el as HostNode, ...ancestors(el)].some((n) => n.props.importantForAccessibility === 'no-hide-descendants');
/** Glyph queries include hidden elements, so a glyph hidden with "no-hide-descendants" (RNTL treats it as hidden) is found. */
const HIDDEN_OK = { includeHiddenElements: true } as const;
/** Depth-first order index of a node in the rendered tree. */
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

const card = (kind = 'tea', token = '012') => screen.getByTestId(`queue-card-${kind}-${token}`);
const primary = (kind = 'tea', token = '012') => screen.getByTestId(`queue-action-${kind}-${token}`);
const more = (kind = 'tea', token = '012') => screen.getByTestId(`queue-more-${kind}-${token}`);
const ERROR_LINE = "We couldn't confirm this change. Try again to check.";
const OFFLINE_REASON = 'Connect to the internet to update orders.';

// ---------- spies ----------
let vibrate: jest.SpyInstance;
let sendEvent: jest.SpyInstance;
let setFocus: jest.SpyInstance;
let say: jest.SpyInstance;
let sayOpts: jest.SpyInstance;
const focused = (): string[] => [
  ...sendEvent.mock.calls.filter(([, t]) => t === 'focus').map(([n]) => nodeText(n)),
  ...setFocus.mock.calls.map(([n]) => nodeText(n)),
];
const announced = (): string[] => [...say.mock.calls, ...sayOpts.mock.calls].map(([m]) => String(m));

const mockDrop = jest.fn();
const onMore = jest.fn();
const onRefusal = jest.fn();
const onConfirmed = jest.fn();

type HarnessProps = { rows: StaffQueueRow[]; kind?: 'tea' | 'shake'; online?: boolean };
function Harness({ rows, kind = 'tea', online = true }: HarnessProps) {
  const qa = useQueueAction();
  const spied = useMemo(
    () => ({
      ...qa,
      drop: (k: string) => {
        mockDrop(k);
        qa.drop(k);
      },
    }),
    [qa],
  );
  return (
    <>
      {rows.map((r) => (
        <QueueOrderCard
          key={r.visit_id}
          row={r}
          kind={kind}
          online={online}
          queueAction={spied}
          onMore={onMore}
          onRefusal={onRefusal}
          onConfirmed={onConfirmed}
        />
      ))}
    </>
  );
}

beforeEach(() => {
  // `Vibration.vibrate` and AccessibilityInfo are already jest mocks in the RN preset: `spyOn` returns them and
  // `restoreAllMocks` does not clear their calls, so clear every mock's calls before each case.
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockInvoke.mockReset();
  mockUuidN = 0;
  mockDrop.mockReset();
  onMore.mockReset();
  onRefusal.mockReset();
  onConfirmed.mockReset();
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

describe('QueueOrderCard — action, beat, no answer, state_changed (UX-AC-4, 5, 6, 24)', () => {
  it('busy label + disabled + overflow disabled; other cards enabled', async () => {
    const held = hold();
    await render(<Harness rows={[row(), ROW_13()]} />);
    expect(textOf(primary())).toBe('Start preparing');

    await press(primary());
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({
      action: 'start',
      orderId: TEA_1,
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    // Busy: label, disabled, overflow disabled; nothing changes on screen until the answer.
    expect(textOf(primary())).toBe('Starting…');
    expect(primary()).toBeDisabled();
    expect(more()).toBeDisabled();
    expect(within(card()).getByText('New')).toBeOnTheScreen();
    expect(within(card()).queryByText('Preparing')).toBeNull();

    // The other card stays usable (one in-flight action per order, not per screen).
    expect(primary('tea', '013')).toBeEnabled();
    expect(more('tea', '013')).toBeEnabled();
    hold();
    await press(primary('tea', '013'));
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual({ action: 'start', orderId: TEA_2, idempotencyKey: expect.any(String) });

    held.resolve(okBody('tea', 'preparing'));
    await flush();
  });

  it('double tap → 1 request', async () => {
    const held = hold();
    await render(<Harness rows={[row()]} />);
    await fireEvent.press(primary());
    await fireEvent.press(primary());
    await flush();
    await press(primary());
    expect(requests()).toBe(1);

    // The answer starts the beat; a tap during it sends nothing either.
    held.resolve(okBody('tea', 'preparing'));
    await flush();
    await press(primary());
    await advance(400);
    await press(primary());
    expect(requests()).toBe(1);
  });

  // 11 A8 (E-16): a confirmed Start makes the order this phone's own, so its next primary is "Mark ready" (spec "11-A
  // compatibility strings") before any read.
  it('answer → "✓ Preparing" for 800 ms, presses ignored, then "Mark ready"; Vibration.vibrate ×1', async () => {
    const held = hold();
    await render(<Harness rows={[row()]} />);
    await press(primary());
    expect(vibrate).not.toHaveBeenCalled();

    held.resolve(okBody('tea', 'preparing'));
    await flush();
    expect(textOf(primary())).toBe('✓ Preparing');
    expect(primary()).toBeDisabled();
    // The "✓" glyph is never read: hidden in its own Text, or absent from the button's label.
    for (const glyph of within(primary()).queryAllByText('✓', HIDDEN_OK)) expect(isHidden(glyph)).toBe(true);
    expect(String(primary().props.accessibilityLabel ?? '')).not.toContain('✓');
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(40);

    await advance(799);
    expect(textOf(primary())).toBe('✓ Preparing');
    await press(primary());
    expect(requests()).toBe(1);

    await advance(1);
    expect(textOf(primary())).toBe('Mark ready');
    expect(primary()).toBeEnabled();
    expect(primary().props.accessibilityLabel).toBe('Mark ready, token 0 1 2');
    expect(within(card()).getByText('Preparing')).toBeOnTheScreen();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onRefusal).not.toHaveBeenCalled();

    // The next press is the next edge, with a new key.
    hold();
    await press(primary());
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toMatchObject({ action: 'step', orderId: TEA_1, expectedState: 'preparing' });
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
  });

  it('no answer → "! We couldn\'t confirm this change. Try again to check." + Try again (same key/body), focus on line', async () => {
    mockInvoke.mockResolvedValueOnce(NO_ANSWER);
    await render(<Harness rows={[row()]} />);
    await press(primary());

    const line = within(card()).getByText(ERROR_LINE);
    expect(flat(line).color).toBe(colors.danger);
    const bang = within(card()).getByText('!', HIDDEN_OK);
    expect(isHidden(bang)).toBe(true);
    // Focus on the line, nothing announced (focus or announce, never both).
    expect(focused()).toContain(ERROR_LINE);
    expect(inLiveRegion(line)).toBe(false);
    expect(announced()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    expect(onRefusal).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
    // Nothing was confirmed: the state stays.
    expect(within(card()).getByText('New')).toBeOnTheScreen();

    const tryAgain = within(card()).getByRole('button', { name: 'Try again' });
    expect(size(tryAgain, 'Height')).toBeGreaterThanOrEqual(48);
    const first = bodyOf(0);
    hold();
    await press(tryAgain);
    expect(requests()).toBe(2);
    expect(bodyOf(1)).toEqual(first);
    // Spec API: the start body is exactly {action, idempotencyKey, orderId}; the retry repeats it (same key).
    expect(bodyOf(1)).toEqual({ action: 'start', orderId: TEA_1, idempotencyKey: first.idempotencyKey });
  });

  it('refresh shows target → error cleared, no vibration', async () => {
    mockInvoke.mockResolvedValueOnce(NO_ANSWER);
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());
    expect(within(card()).getByText(ERROR_LINE)).toBeOnTheScreen();
    const frozenKey = bodyOf(0).idempotencyKey;

    // The screen's next read shows the order already in the target state.
    // 11 A8 (E-16): the read shows the order preparing and owned by this phone (`tea_is_mine`), so "Mark ready".
    await view.rerender(<Harness rows={[row({ tea_state: 'preparing', tea_state_changed_at: T0.toISOString(), tea_is_mine: true })]} />);
    await flush();
    expect(within(card()).queryByText(ERROR_LINE)).toBeNull();
    expect(within(card()).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(within(card()).getByText('Preparing')).toBeOnTheScreen();
    expect(textOf(primary())).toBe('Mark ready');
    expect(primary()).toBeEnabled();
    expect(textOf(card())).not.toContain('✓ Preparing');
    expect(mockDrop).toHaveBeenCalled();
    await advance(800);
    expect(vibrate).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();

    hold();
    await press(primary());
    expect(bodyOf(1)).toMatchObject({ orderId: TEA_1, expectedState: 'preparing' });
    expect(bodyOf(1).idempotencyKey).not.toBe(frozenKey);
  });

  it('state_changed served → pill "Served, drinking", "Tea done", info line focused, no danger, no vibration; completed → "Already done on another phone." then collapse', async () => {
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'served', tokenNo: 12, visitStatus: 'active' }));
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());

    const info = 'Already updated on another phone. Now: Served, drinking.';
    const line = within(card()).getByText(info);
    expect(within(card()).getByText('Served, drinking')).toBeOnTheScreen();
    expect(textOf(primary())).toBe('Tea done');
    expect(primary()).toBeEnabled();
    expect(flat(line).color).not.toBe(colors.danger);
    expect(within(card()).queryByText('!', HIDDEN_OK)).toBeNull();
    expect(focused()).toContain(info);
    expect(inLiveRegion(line)).toBe(false);
    expect(announced()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    expect(onRefusal).not.toHaveBeenCalled();

    // completed: the order has left the Tea tab.
    await view.unmount();
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'completed', tokenNo: 12, visitStatus: 'active' }));
    await render(<Harness rows={[row({ tea_state: 'served' })]} />);
    await press(primary());
    const gone = 'Already done on another phone.';
    expect(within(card()).getByText(gone)).toBeOnTheScreen();
    expect(focused()).toContain(gone);
    expect(announced()).toEqual([]);
    await advance(799);
    expect(screen.getByTestId('queue-card-tea-012')).toBeOnTheScreen();
    await advance(1);
    expect(screen.queryByTestId('queue-card-tea-012')).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
    expect(onRefusal).not.toHaveBeenCalled();
  });

  it('any other refusal → onRefusal(code, body) once; no vibration', async () => {
    const answer = refused('visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' });
    mockInvoke.mockResolvedValueOnce(answer);
    await render(<Harness rows={[row()]} />);
    await press(primary());
    expect(onRefusal).toHaveBeenCalledTimes(1);
    expect(onRefusal).toHaveBeenCalledWith('visit_not_active', answer.body);
    expect(vibrate).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('a leaving card stays in place during the beat with "✓ Tea done" / "✓ Served", then collapses', async () => {
    // Tea served → Tea done: tea completed leaves the Tea tab.
    let held = hold();
    const first = await render(<Harness rows={[row({ tea_state: 'served' })]} />);
    expect(textOf(primary())).toBe('Tea done');
    await press(primary());
    expect(bodyOf(0)).toMatchObject({ action: 'step', orderId: TEA_1, expectedState: 'served' });
    expect(textOf(primary())).toBe('Saving…');
    held.resolve(okBody('tea', 'completed'));
    await flush();
    expect(textOf(primary())).toBe('✓ Tea done');
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(799);
    expect(card()).toBeOnTheScreen();
    expect(textOf(primary())).toBe('✓ Tea done');
    await advance(1);
    expect(screen.queryByTestId('queue-card-tea-012')).toBeNull();
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    await first.unmount();

    // Own shake ready → Mark served: shake served completes the visit (11 A8, E-16: the served edge starts at `ready`).
    vibrate.mockClear();
    onConfirmed.mockClear();
    held = hold();
    await render(
      <Harness
        kind="shake"
        rows={[row({ tea_state: 'completed', shake_state: 'ready', shake_queued_at: ago(2 * MIN), shake_is_mine: true })]}
      />,
    );
    expect(textOf(primary('shake'))).toBe('Mark served');
    await press(primary('shake'));
    expect(bodyOf(1)).toMatchObject({ action: 'step', orderId: SHAKE_1, expectedState: 'ready' });
    expect(textOf(primary('shake'))).toBe('Marking served…');
    held.resolve(okBody('shake', 'served'));
    await flush();
    expect(textOf(primary('shake'))).toBe('✓ Served');
    await advance(799);
    expect(card('shake')).toBeOnTheScreen();
    await advance(1);
    expect(screen.queryByTestId('queue-card-shake-012')).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(40);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });
});

describe('QueueOrderCard — content (§2c; owner Q-4)', () => {
  it('"Waiting 4 min" / "Waiting under 1 min"; none on a served card', async () => {
    const view = await render(<Harness rows={[row()]} />);
    expect(within(card()).getByText('Waiting 4 min')).toBeOnTheScreen();

    await view.rerender(<Harness rows={[row({ tea_queued_at: ago(30_000) })]} />);
    expect(within(card()).getByText('Waiting under 1 min')).toBeOnTheScreen();

    await view.rerender(<Harness rows={[row({ tea_state: 'served' })]} />);
    expect(within(card()).queryByText(/^Waiting/)).toBeNull();

    // Shake cards count from the shake's unlock time.
    await view.unmount();
    await render(<Harness kind="shake" rows={[row({ tea_state: 'completed', shake_state: 'queued', shake_queued_at: ago(2 * MIN + 5_000) })]} />);
    expect(within(card('shake')).getByText('Waiting 2 min')).toBeOnTheScreen();
    expect(within(card('shake')).getByText('Vanilla')).toBeOnTheScreen();
  });

  it('surprise line "Mint · Warm · surprise"', async () => {
    const view = await render(<Harness rows={[row()]} />);
    expect(within(card()).getByText('Ginger · Warm')).toBeOnTheScreen();
    expect(within(card()).queryByText(/surprise/)).toBeNull();

    await view.rerender(<Harness rows={[row({ tea_label: 'Mint', surprise: true })]} />);
    expect(within(card()).getByText('Mint · Warm · surprise')).toBeOnTheScreen();
    expect(screen.getByLabelText('Token 0 1 2, E2E Member, Mint, warm, surprise, new, checked in 10:25 am, waiting 4 minutes.')).toBeOnTheScreen();
  });
});

describe('QueueOrderCard — offline (§2g; UX-AC-16 card part)', () => {
  it('offline: greyed pill, disabled + reason', async () => {
    await render(<Harness rows={[row()]} online={false} />);
    const pill = within(card()).getByText('New');
    expect(flat(pill).color).toBe(colors.muted);
    const upToCard = [pill as unknown as HostNode, ...ancestors(pill)];
    const cardIdx = upToCard.indexOf(card() as unknown as HostNode);
    expect(cardIdx).toBeGreaterThan(0);
    for (const n of upToCard.slice(0, cardIdx)) expect(flat(n).backgroundColor).not.toBe(colors.mint);
    // Glyph kept (hidden from TalkBack).
    const glyph = within(card()).getByText('○', HIDDEN_OK);
    expect(isHidden(glyph)).toBe(true);

    expect(primary()).toBeDisabled();
    expect(more()).toBeDisabled();
    expect(within(card()).getByText(OFFLINE_REASON)).toBeOnTheScreen();
    await press(primary());
    await press(more());
    expect(requests()).toBe(0);
    expect(onMore).not.toHaveBeenCalled();
  });
});

describe('QueueOrderCard — accessibility (UX-AC-23, 24 card part)', () => {
  it('a11y summary label, primary ≥ 56 dp, overflow ≥ 48 dp and ≥ 24 dp away, onMore', async () => {
    await render(<Harness rows={[row()]} />);
    // One summary element.
    expect(screen.getByLabelText('Token 0 1 2, E2E Member, Ginger, warm, new, checked in 10:25 am, waiting 4 minutes.')).toBeOnTheScreen();
    // Token: shown as 012, never wraps at large font.
    const token = within(card()).getByText('012');
    expect(token.props.maxFontSizeMultiplier).toBe(1.5);
    // Pill glyph hidden.
    expect(isHidden(within(card()).getByText('○', HIDDEN_OK))).toBe(true);

    // Primary: role button, labelled with the token digits, ≥ 56 dp.
    const p = screen.getByRole('button', { name: 'Start preparing, token 0 1 2' });
    expect(p).toBe(primary());
    expect(size(p, 'Height')).toBeGreaterThanOrEqual(56);

    // Overflow: role button, ≥ 48 × 48, calls onMore(row, kind).
    const o = screen.getByRole('button', { name: 'More for token 0 1 2' });
    expect(o).toBe(more());
    expect(size(o, 'Height')).toBeGreaterThanOrEqual(48);
    expect(size(o, 'Width')).toBeGreaterThanOrEqual(48);
    expect(textOf(o)).toContain('⋯');
    await press(o);
    expect(onMore).toHaveBeenCalledTimes(1);
    expect(onMore).toHaveBeenCalledWith(row(), 'tea');

    // Gap proxy (no layout in jest): overflow at the top of the card, primary at the bottom after the drinks line.
    const top = ancestors(card()).at(-1) ?? card();
    const order = orderOf(top);
    const name = within(card()).getByText('E2E Member');
    const drinks = within(card()).getByText('Ginger · Warm');
    expect((o as unknown as HostNode).parent).not.toBe((p as unknown as HostNode).parent);
    const st = flat(o);
    const absoluteTop = st.position === 'absolute' && typeof st.top === 'number' && st.bottom === undefined;
    const beforeName = order(o) >= 0 && order(o) < order(name);
    expect(absoluteTop || beforeName).toBe(true);
    expect(order(p)).toBeGreaterThan(order(drinks));
  });
});

// 07-B B10a (spec-07b UX §B5.1, UX-AC-B10, UX-AC-B20/B21 card part; plan B10a "Tests first", batch WY).
// Contract (tester, B10a; [open→pinned] = a detail the spec left open):
//   - The kind decides (`row.visit_kind === 'guest'`), never a null `member_name`: a member row with no name shows no
//     tag and no hint.
//   - Row 2 of a guest card is the Guest tag instead of the name line: an outline chip (paper fill, 1 dp `green`
//     border, radius 999, padding 10 × 4) holding the glyph "◇" in its own Text (`importantForAccessibility="no"`)
//     and the Text "Guest" (ink, 14). [open→pinned] glyph and word are sibling Texts directly in the chip View (the
//     `StaffPill` pattern), so `getByText('Guest')` matches.
//   - Summary label: the word "guest" in the name slot of the existing join, e.g.
//     "Token 0 1 5, guest, Ginger, warm, new, checked in 10:27 am, waiting 2 minutes." (11 B2: + "checked in", E-16).
//   - Tea `served` on a guest card: primary "Tea done" unchanged, then a muted (14) Text "No app for guests: tap Tea
//     done when they finish." after the primary in tree order and outside the summary element.
//   - UX-AC-B20 (T-B8 style proxy, no layout engine): the chip is not inside the token row, is not absolutely
//     positioned, its parent either stacks (column) or wraps (`flexWrap: 'wrap'`), the word has no `numberOfLines`,
//     and the summary keeps ≥ 48 right padding (the "⋯" column).
//   - No new testID (spec §13: `guest-tag-{token}` not added).
describe('QueueOrderCard — 07-B guest rows (UX §B5.1)', () => {
  const GUEST_HINT = 'No app for guests: tap Tea done when they finish.';
  const guest = (over: Partial<StaffQueueRow> = {}) =>
    row({
      visit_kind: 'guest',
      member_name: null,
      token_no: 15,
      tea_queued_at: ago(2 * MIN + 10_000),
      tea_state_changed_at: ago(2 * MIN + 10_000),
      ...over,
    });
  /** Own string children of every host Text under `el` (hidden ones included), trimmed, empty ones dropped. */
  const texts = (el: unknown): string[] => {
    const out: string[] = [];
    const walk = (n: HostNode | string) => {
      if (typeof n === 'string') return;
      if (n.type === 'Text') {
        const own = n.children.filter((c): c is string => typeof c === 'string').join('').trim();
        if (own) out.push(own);
      }
      n.children.forEach(walk);
    };
    walk(el as HostNode);
    return out;
  };
  const isUnder = (el: unknown, anc: unknown) => ancestors(el).includes(anc as HostNode);

  it('QueueOrderCard — UX-AC-B10 guest row: hidden ◇, Guest, summary label, no name line', async () => {
    const first = await render(<Harness rows={[guest()]} />);
    const c = card('tea', '015');
    const word = within(c).getByText('Guest');
    const glyph = within(c).getByText('◇', HIDDEN_OK);
    expect(isHidden(glyph)).toBe(true);
    expect(isHidden(word)).toBe(false);
    // Outline chip (§B5.1): glyph and word share the chip View.
    const chip = word.parent as unknown as HostNode;
    expect((glyph as unknown as HostNode).parent).toBe(chip);
    const cs = flat(chip);
    expect(cs.borderWidth).toBe(1);
    expect(cs.borderColor).toBe(colors.green);
    expect(cs.borderRadius).toBe(999);
    expect(cs.backgroundColor).toBe(colors.paper);
    expect(cs.paddingHorizontal ?? cs.padding).toBe(10);
    expect(cs.paddingVertical ?? cs.padding).toBe(4);
    expect(flat(word).color).toBe(colors.ink);
    expect(flat(word).fontSize).toBe(14);

    // One summary element; "guest" in the name slot.
    const summary = screen.getByLabelText('Token 0 1 5, guest, Ginger, warm, new, checked in 10:27 am, waiting 2 minutes.');
    expect(summary.props.accessible).toBe(true);
    expect(isUnder(word, summary)).toBe(true);

    // No name line: the summary holds exactly token, pill, tag, drinks, the check-in line (11 B2) and the waiting line.
    expect([...texts(summary)].sort()).toEqual(
      ['015', '○', 'New', '◇', 'Guest', 'Ginger · Warm', 'Checked in 10:27 am', 'Waiting 2 min'].sort(),
    );
    const order = orderOf(ancestors(c).at(-1) ?? c);
    expect(order(word)).toBeGreaterThan(order(within(c).getByText('015')));
    expect(order(word)).toBeLessThan(order(within(c).getByText('Ginger · Warm')));

    // Not served yet: no hint. The primary is unchanged.
    expect(within(c).queryByText(GUEST_HINT)).toBeNull();
    expect(textOf(primary('tea', '015'))).toBe('Start preparing');
    expect(primary('tea', '015').props.accessibilityLabel).toBe('Start preparing, token 0 1 5');

    // The shake card of a guest visit carries the same tag and summary word.
    await first.unmount();
    await render(
      <Harness kind="shake" rows={[guest({ tea_state: 'completed', shake_state: 'queued', shake_queued_at: ago(MIN + 5_000) })]} />,
    );
    const sc = card('shake', '015');
    expect(within(sc).getByText('Guest')).toBeOnTheScreen();
    expect(isHidden(within(sc).getByText('◇', HIDDEN_OK))).toBe(true);
    expect(screen.getByLabelText('Token 0 1 5, guest, Vanilla, new, checked in 10:27 am, waiting 1 minute.')).toBeOnTheScreen();
    expect(within(sc).queryByText(GUEST_HINT)).toBeNull();
  });

  it('QueueOrderCard — UX-AC-B10 guest tea served: Tea done + hint', async () => {
    const held = hold();
    await render(<Harness rows={[guest({ tea_state: 'served' })]} />);
    const c = card('tea', '015');
    const p = primary('tea', '015');
    expect(textOf(p)).toBe('Tea done');
    expect(p.props.accessibilityLabel).toBe('Tea done, token 0 1 5');
    expect(within(c).getByText('Guest')).toBeOnTheScreen();

    const hint = within(c).getByText(GUEST_HINT);
    expect(flat(hint).color).toBe(colors.muted);
    expect(flat(hint).fontSize).toBe(14);
    expect(isHidden(hint)).toBe(false);
    // After the primary in reading order, not part of the summary.
    const order = orderOf(ancestors(c).at(-1) ?? c);
    expect(order(hint)).toBeGreaterThan(order(p));
    expect(isUnder(hint, p)).toBe(false);
    const summary = ancestors(within(c).getByText('Guest')).find((n) => n.props.accessible === true);
    expect(summary).toBeDefined();
    expect(isUnder(hint, summary)).toBe(false);
    expect(String(summary!.props.accessibilityLabel)).toMatch(/^Token 0 1 5, guest, Ginger, warm, /);
    expect(String(summary!.props.accessibilityLabel)).not.toContain('No app');

    // "Tea done" on a guest card is the same staff advance as for members (one press).
    await press(p);
    expect(requests()).toBe(1);
    expect(bodyOf(0)).toEqual({
      action: 'step',
      orderId: TEA_1,
      expectedState: 'served',
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    held.resolve(okBody('tea', 'completed', { tokenNo: 15 }));
    await flush();
    await advance(800);
  });

  it('QueueOrderCard — UX-AC-B10 member row with member_name null: no Guest, no hint', async () => {
    // Green on arrival (listed): the kind decides, not the null name. 05 rows without `visit_kind` are members too.
    const view = await render(<Harness rows={[row({ visit_kind: 'member', member_name: null })]} />);
    expect(screen.getByLabelText('Token 0 1 2, Ginger, warm, new, checked in 10:25 am, waiting 4 minutes.')).toBeOnTheScreen();
    expect(within(card()).queryByText('Guest')).toBeNull();
    expect(within(card()).queryByText('◇', HIDDEN_OK)).toBeNull();
    expect(within(card()).queryByText(/guest/i, HIDDEN_OK)).toBeNull();

    await view.rerender(<Harness rows={[row({ visit_kind: 'member', member_name: null, tea_state: 'served' })]} />);
    expect(textOf(primary())).toBe('Tea done');
    expect(within(card()).queryByText(GUEST_HINT)).toBeNull();
    expect(within(card()).queryByText(/guest/i, HIDDEN_OK)).toBeNull();

    const legacy = row({ member_name: null, tea_state: 'served' });
    expect('visit_kind' in legacy).toBe(false);
    await view.rerender(<Harness rows={[legacy]} />);
    expect(within(card()).queryByText(/guest/i, HIDDEN_OK)).toBeNull();
    expect(within(card()).queryByText('◇', HIDDEN_OK)).toBeNull();
  });

  it('QueueOrderCard — UX-AC-B20 tag row wraps', async () => {
    await render(<Harness rows={[guest()]} />);
    const c = card('tea', '015');
    const word = within(c).getByText('Guest');
    const token = within(c).getByText('015');
    const chip = word.parent as unknown as HostNode;
    const tokenRow = (token as unknown as HostNode).parent!;
    // The tag sits under the token row, never inside it next to the pill.
    expect(ancestors(word)).not.toContain(tokenRow);
    expect(chip).not.toBe(tokenRow);
    // Not pinned over the card (the "⋯" corner).
    for (const n of [chip, ...ancestors(chip).slice(0, ancestors(chip).indexOf(c as unknown as HostNode))]) {
      expect(flat(n).position).not.toBe('absolute');
    }
    // Its row stacks or wraps; the word is never cut.
    const holder = flat(chip.parent);
    if (holder.flexDirection === 'row' || holder.flexDirection === 'row-reverse') expect(holder.flexWrap).toBe('wrap');
    expect(word.props.numberOfLines).toBeUndefined();
    expect(word.props.maxFontSizeMultiplier === undefined || Number(word.props.maxFontSizeMultiplier) >= 1.5).toBe(true);
    // The summary keeps the "⋯" column free.
    const summary = ancestors(word).find((n) => n.props.accessible === true);
    expect(summary).toBeDefined();
    expect(Number(flat(summary).paddingRight ?? 0)).toBeGreaterThanOrEqual(48);
  });

  it('QueueOrderCard — UX-AC-B21 guest primary ≥ 56', async () => {
    // Green on arrival (listed): the guest card reuses the 05 primary.
    const view = await render(<Harness rows={[guest()]} />);
    expect(size(primary('tea', '015'), 'Height')).toBeGreaterThanOrEqual(56);
    expect(size(more('tea', '015'), 'Height')).toBeGreaterThanOrEqual(48);
    expect(size(more('tea', '015'), 'Width')).toBeGreaterThanOrEqual(48);
    await view.rerender(<Harness rows={[guest({ tea_state: 'served' })]} />);
    expect(size(primary('tea', '015'), 'Height')).toBeGreaterThanOrEqual(56);
  });
});

// ---------------------------------------------------------------------------------------------
// 10 S10 (W-CARDS) — shake ice on the staff shake card (10 ux.md §3, §6 I9, I10; spec AC-22; UX-AC-14, 15, 24, 26;
// D-68). Only the drinks line text changes (rule 0.5: no new element, style, icon or testID):
//   - shown: "{shake_label} · {ice_label}" when `ice_label` is a non-empty string, else "{shake_label}" (byte-identical);
//   - spoken (summary): the shake part becomes "{shake_label}, {ice_label lower-cased}", else unchanged;
//   - the tea card never shows ice. Rows carry `ice_label` (staff_queue 25th column) or none (older rows).
// Red before S10's code: the card shows "Vanilla" and says "Vanilla," without the ice.
// ---------------------------------------------------------------------------------------------
describe('QueueOrderCard — 10 S10 shake ice (UX-AC-14, 15, 24, 26)', () => {
  const withIce = (r: StaffQueueRow, ice: unknown): StaffQueueRow => ({ ...r, ice_label: ice }) as StaffQueueRow;
  const shakeRow = (over: Partial<StaffQueueRow> = {}) =>
    row({ tea_state: 'completed', shake_state: 'queued', shake_queued_at: ago(2 * MIN + 5_000), ...over });
  /** Own string children of every host Text under `el`, trimmed, empty dropped. */
  const ownTexts = (el: unknown): string[] => {
    const out: string[] = [];
    const walk = (n: HostNode | string) => {
      if (typeof n === 'string') return;
      if (n.type === 'Text') {
        const own = n.children.filter((c): c is string => typeof c === 'string').join('').trim();
        if (own) out.push(own);
      }
      n.children.forEach(walk);
    };
    walk(el as HostNode);
    return out;
  };

  it('UX-AC-14: shake card with ice "With ice" → drinks line exactly "Vanilla · With ice"; summary "…, Vanilla, with ice, new, checked in 10:25 am, waiting 2 minutes."', async () => {
    await render(<Harness kind="shake" rows={[withIce(shakeRow(), 'With ice')]} />);
    const c = card('shake');
    const line = within(c).getByText('Vanilla · With ice');
    expect(line).toBeOnTheScreen();
    expect(within(c).queryByText('Vanilla')).toBeNull();
    expect(screen.getByLabelText('Token 0 1 2, E2E Member, Vanilla, with ice, new, checked in 10:25 am, waiting 2 minutes.')).toBeOnTheScreen();
    // The same Text element as without ice (no new element): one drinks line holds both labels.
    expect(ownTexts(c).filter((t) => t.includes('Vanilla'))).toEqual(['Vanilla · With ice']);
  });

  it('UX-AC-14: the label is shown as stored (snapshot) and lower-cased only in the spoken summary; preparing state too', async () => {
    await render(<Harness kind="shake" rows={[withIce(shakeRow({ shake_state: 'preparing' }), 'Without Ice')]} />);
    expect(within(card('shake')).getByText('Vanilla · Without Ice')).toBeOnTheScreen();
    const summary = String(
      ancestors(within(card('shake')).getByText('Vanilla · Without Ice')).find((n) => n.props.accessible === true)?.props.accessibilityLabel,
    );
    expect(summary).toMatch(/^Token 0 1 2, E2E Member, Vanilla, without ice, /);
  });

  it('UX-AC-14: guest shake card with ice → "Vanilla · With ice" and "Token 0 1 5, guest, Vanilla, with ice, new, checked in 10:25 am, waiting 1 minute."', async () => {
    await render(
      <Harness
        kind="shake"
        rows={[withIce(row({ visit_kind: 'guest', member_name: null, token_no: 15, tea_state: 'completed', shake_state: 'queued', shake_queued_at: ago(MIN + 5_000) }), 'With ice')]}
      />,
    );
    expect(within(card('shake', '015')).getByText('Vanilla · With ice')).toBeOnTheScreen();
    expect(screen.getByLabelText('Token 0 1 5, guest, Vanilla, with ice, new, checked in 10:25 am, waiting 1 minute.')).toBeOnTheScreen();
  });

  it('UX-AC-15: ice_label null, empty or absent → text and summary byte-identical to today', async () => {
    const view = await render(<Harness kind="shake" rows={[withIce(shakeRow(), null)]} />);
    const same = async () => {
      expect(ownTexts(card('shake')).filter((t) => t.includes('Vanilla'))).toEqual(['Vanilla']);
      expect(screen.getByLabelText('Token 0 1 2, E2E Member, Vanilla, new, checked in 10:25 am, waiting 2 minutes.')).toBeOnTheScreen();
      expect(within(card('shake')).queryByText(/ice/i, HIDDEN_OK)).toBeNull();
    };
    await same();
    await view.rerender(<Harness kind="shake" rows={[withIce(shakeRow(), '')]} />);
    await same();
    await view.rerender(<Harness kind="shake" rows={[shakeRow()]} />);
    await same();
  });

  it('tea card never shows ice (ux §3): "Ginger · Warm" and its summary unchanged with ice_label set', async () => {
    await render(<Harness rows={[withIce(row(), 'With ice')]} />);
    expect(within(card()).getByText('Ginger · Warm')).toBeOnTheScreen();
    expect(within(card()).queryByText(/ice/i, HIDDEN_OK)).toBeNull();
    expect(screen.getByLabelText('Token 0 1 2, E2E Member, Ginger, warm, new, checked in 10:25 am, waiting 4 minutes.')).toBeOnTheScreen();
  });

  it('UX-AC-24 / 26: the ice drinks line wraps (no numberOfLines, no font cap below 1.5), ink like the plain line, no icon', async () => {
    const view = await render(<Harness kind="shake" rows={[shakeRow()]} />);
    const plain = flat(within(card('shake')).getByText('Vanilla'));
    await view.rerender(<Harness kind="shake" rows={[withIce(shakeRow(), 'Lots of crushed ice, please, extra cold')]} />);
    const line = within(card('shake')).getByText('Vanilla · Lots of crushed ice, please, extra cold');
    expect(line.props.numberOfLines).toBeUndefined();
    expect(line.props.ellipsizeMode).toBeUndefined();
    expect(line.props.maxFontSizeMultiplier === undefined || Number(line.props.maxFontSizeMultiplier) >= 1.5).toBe(true);
    expect(flat(line)).toEqual(plain);
    expect(within(card('shake')).queryByText(/[❄❅❆🧊]/u, HIDDEN_OK)).toBeNull();
  });
});

// 11 A8 — compat card (spec "11-A compatibility strings", C-3; AC-31 [A compat]; E-16).
// Contract (tester, A8):
//   - Start preparing on `queued` whatever `*_is_mine` says (FIFO gating is 11-B).
//   - Own `preparing` (`tea_is_mine` / `shake_is_mine` true): pill "Preparing" ◐, primary "Mark ready" / busy
//     "Marking ready…" / beat "✓ Ready", body `step {orderId, expectedState:'preparing'}`.
//   - Own `ready`: pill "Ready" with a hidden "●", primary "Mark served" / "Marking served…" / "✓ Served", body `step
//     {orderId, expectedState:'ready'}`; a tea that becomes `served` stays with "Served, drinking" + "Tea done".
//   - Another staff member's open order (`*_is_mine` false): pill only, no `queue-action-…` element.
//   - Tea `served` (no owner) keeps "Tea done".
//   - `state_changed` on a Start, then a read showing the order open, not mine, `*_owner_name` set → the card's line
//     reads "Already started by {name}." (no "Already updated…" line, no primary); name null → the 05 line stays.
describe('QueueOrderCard — 11 A8 compat: ready, own-token primaries', () => {
  it('own tea preparing → "Mark ready" / "Marking ready…" / "✓ Ready" → pill "Ready" ● + "Mark served" → step ready → "✓ Served" → Tea done', async () => {
    let held = hold();
    await render(<Harness rows={[row({ tea_state: 'preparing', tea_is_mine: true, tea_owner_name: 'E2E Staff' })]} />);
    expect(within(card()).getByText('Preparing')).toBeOnTheScreen();
    expect(textOf(primary())).toBe('Mark ready');
    expect(primary().props.accessibilityLabel).toBe('Mark ready, token 0 1 2');
    await press(primary());
    expect(bodyOf(0)).toEqual({ action: 'step', orderId: TEA_1, expectedState: 'preparing', idempotencyKey: expect.any(String) });
    expect(textOf(primary())).toBe('Marking ready…');
    held.resolve(okBody('tea', 'ready', { ownerId: '00000000-0000-4000-8000-000000000002' }));
    await flush();
    expect(textOf(primary())).toBe('✓ Ready');
    expect(primary()).toBeDisabled();
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(800);
    expect(within(card()).getByText('Ready')).toBeOnTheScreen();
    const glyph = within(card()).getByText('●', HIDDEN_OK);
    expect(isHidden(glyph)).toBe(true);
    expect(textOf(primary())).toBe('Mark served');
    expect(primary().props.accessibilityLabel).toBe('Mark served, token 0 1 2');
    expect(String(screen.getByLabelText(/^Token 0 1 2, /).props.accessibilityLabel)).toMatch(/, ready[,.]/);

    held = hold();
    await press(primary());
    expect(bodyOf(1)).toEqual({ action: 'step', orderId: TEA_1, expectedState: 'ready', idempotencyKey: expect.any(String) });
    expect(bodyOf(1).idempotencyKey).not.toBe(bodyOf(0).idempotencyKey);
    expect(textOf(primary())).toBe('Marking served…');
    held.resolve(okBody('tea', 'served'));
    await flush();
    expect(textOf(primary())).toBe('✓ Served');
    await advance(800);
    expect(within(card()).getByText('Served, drinking')).toBeOnTheScreen();
    expect(textOf(primary())).toBe('Tea done');
  });

  it('own shake preparing → "Mark ready", step preparing; own shake ready → "Mark served", step ready', async () => {
    const shake = (over: Partial<StaffQueueRow>) =>
      row({ tea_state: 'completed', shake_state: 'preparing', shake_queued_at: ago(2 * MIN), shake_is_mine: true, ...over });
    hold();
    const view = await render(<Harness kind="shake" rows={[shake({})]} />);
    expect(within(card('shake')).getByText('Preparing')).toBeOnTheScreen();
    expect(textOf(primary('shake'))).toBe('Mark ready');
    await press(primary('shake'));
    expect(bodyOf(0)).toEqual({ action: 'step', orderId: SHAKE_1, expectedState: 'preparing', idempotencyKey: expect.any(String) });
    await view.unmount();

    hold();
    await render(<Harness kind="shake" rows={[shake({ shake_state: 'ready' })]} />);
    expect(within(card('shake')).getByText('Ready')).toBeOnTheScreen();
    expect(textOf(primary('shake'))).toBe('Mark served');
    await press(primary('shake'));
    expect(bodyOf(1)).toEqual({ action: 'step', orderId: SHAKE_1, expectedState: 'ready', idempotencyKey: expect.any(String) });
  });

  it.each([
    ['tea', { tea_state: 'preparing' as const, tea_is_mine: false, tea_owner_name: 'E2E Staff B' }, 'Preparing'],
    ['tea', { tea_state: 'ready' as const, tea_is_mine: false, tea_owner_name: 'E2E Staff B' }, 'Ready'],
    ['tea', { tea_state: 'ready' as const, tea_is_mine: false, tea_owner_name: null }, 'Ready'],
    ['shake', { tea_state: 'completed' as const, shake_state: 'preparing' as const, shake_queued_at: ago(MIN), shake_is_mine: false }, 'Preparing'],
    ['shake', { tea_state: 'completed' as const, shake_state: 'ready' as const, shake_queued_at: ago(MIN), shake_is_mine: false }, 'Ready'],
  ] as const)("another staff member's open %s order → pill only, no primary (%#)", async (kind, over, pill) => {
    await render(<Harness kind={kind} rows={[row(over as Partial<StaffQueueRow>)]} />);
    expect(within(card(kind)).getByText(pill)).toBeOnTheScreen();
    expect(screen.queryByTestId(`queue-action-${kind}-012`)).toBeNull();
    expect(within(card(kind)).queryByText(/^Mark (ready|served)$/)).toBeNull();
    expect(requests()).toBe(0);
  });

  it('queued → Start preparing whatever tea_is_mine says; tea served (no owner) → Tea done', async () => {
    const view = await render(<Harness rows={[row({ tea_is_mine: false })]} />);
    expect(textOf(primary())).toBe('Start preparing');
    await view.unmount();
    await render(<Harness rows={[row({ tea_state: 'served', tea_is_mine: false, tea_owner_name: null })]} />);
    expect(textOf(primary())).toBe('Tea done');
  });

  it('state_changed on Start + a read showing another owner with a name → "Already started by E2E Staff B.", no primary', async () => {
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'preparing', tokenNo: 12, visitStatus: 'active' }));
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());
    await view.rerender(
      <Harness rows={[row({ tea_state: 'preparing', tea_is_mine: false, tea_owner_name: 'E2E Staff B', tea_state_changed_at: T0.toISOString() })]} />,
    );
    await flush();
    const line = within(card()).getByText('Already started by E2E Staff B.');
    expect(flat(line).color).not.toBe(colors.danger);
    expect(within(card()).queryByText(/Already updated on another phone/)).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-012')).toBeNull();
    expect(onRefusal).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
    expect(announced()).toEqual([]);
  });

  it('state_changed on Start + a read showing another owner without a name → the 05 line stays, no primary', async () => {
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'preparing', tokenNo: 12, visitStatus: 'active' }));
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());
    await view.rerender(
      <Harness rows={[row({ tea_state: 'preparing', tea_is_mine: false, tea_owner_name: null, tea_state_changed_at: T0.toISOString() })]} />,
    );
    await flush();
    expect(within(card()).getByText('Already updated on another phone. Now: Preparing.')).toBeOnTheScreen();
    expect(within(card()).queryByText(/Already started by/)).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-012')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 11 B2 (batch W-B-QUEUE) — card rows from the row itself (ux §0 6, §0 8, §2c "Order card (mine)", §2d "A colleague's
// card", §7 queue.card, queue.card.a11y; UX-AC-1 "Checked in", UX-AC-2 card part, UX-AC-7 card part (no Take over yet,
// B4), UX-AC-20 summary part) + A13 reviewer nits N-2 and N-3 (carried to 11-B, B2).
// Contract (tester, B2; [open→pinned] = a detail ux left open):
//   - Every card shows "Checked in {h:mm am|pm}" = the visit's `tea_queued_at` (check-in instant) in India time
//     (fixed +05:30, as 09's `istTime`; the device zone is forced to UTC−05:00 in this block), on tea and shake cards
//     alike (the shake card uses the tea's `tea_queued_at`, not `shake_queued_at`). Spoken "checked in {h:mm am|pm}".
//   - Owner part of row 4, only on an open order (preparing/ready): this phone's (`*_is_mine` true, or confirmed by
//     this phone's own ok answer before the read) → "You started this" (spoken "started by you"); someone else's →
//     "With {`*_owner_name`}" (spoken "with {name}"), name null → "With another staff member". The owner text is its
//     own Text with testID `queue-owner-<kind>-<token>` (own text = exactly that copy); the visible row reads
//     "Checked in 10:20 am · You started this". New (queued) and served cards have no owner part.
//   - Row 5 (muted): queued → "Waiting {n} min" (unchanged); preparing → "Preparing {n} min"; ready → "Ready {n}
//     min" ("under 1 min" below 1 minute), time in the current state: [open→pinned] the fixtures set
//     `*_state_changed_at` equal to `*_preparing_at` / `*_ready_at`, so either column works. No "Waiting" line on a
//     preparing or ready card. Spoken "preparing 3 minutes" / "ready 1 minute" / "ready under 1 minute". Refreshes
//     with the card's existing 15 s clock.
//   - Summary order (ux §2c/§2d a11y): token, name or "guest", drinks, pill word, owner part, "checked in …", age:
//     "Token 0 1 2, E2E Member, Ginger, warm, preparing, started by you, checked in 10:20 am, preparing 3 minutes."
//   - N-2 (QueueOrderCard.tsx:166): an ok answer with `noop: true` does not make the order this phone's (the
//     server's "already so" is not a pick-up by this phone): no "Mark ready" and no "You started this" until a read
//     shows `*_is_mine`. An ok answer with `noop: false` keeps today's behaviour (this phone's, before the read).
//   - N-3 (QueueOrderCard.tsx:129): the refused-Start line ("Already started by {name}." / the 05 line) is about the
//     read right after the refusal; the next read that changes the order's state (e.g. preparing → ready) clears it.
// ---------------------------------------------------------------------------------------------
import { forceNonIstDeviceZone } from '../../test-utils/deviceZone';

describe('QueueOrderCard — 11 B2 card rows (checked in, owner, state age) + N-2, N-3', () => {
  let restoreZone: () => void;
  beforeAll(() => {
    restoreZone = forceNonIstDeviceZone();
  });
  afterAll(() => {
    restoreZone();
  });
  // T0 = 05:00:00Z = 10:30 IST. Checked in 10 min ago = 04:50Z = 10:20 am.
  const CHECKED_IN = ago(10 * MIN);
  const summaryOf = (kind = 'tea', token = '012') =>
    String(
      ancestors(within(card(kind, token)).getByText(token)).find((n) => n.props.accessible === true)?.props.accessibilityLabel ?? '',
    );
  const owner = (kind = 'tea', token = '012') => screen.getByTestId(`queue-owner-${kind}-${token}`);
  /** Own string children of an element (no descendants), trimmed. */
  const ownText = (el: unknown) =>
    (el as HostNode).children
      .filter((c): c is string => typeof c === 'string')
      .join('')
      .trim();
  const mineTea = (over: Partial<StaffQueueRow> = {}) =>
    row({
      tea_queued_at: CHECKED_IN,
      tea_state: 'preparing',
      tea_preparing_at: ago(3 * MIN + 10_000),
      tea_state_changed_at: ago(3 * MIN + 10_000),
      tea_is_mine: true,
      tea_owner_name: 'E2E Staff',
      ...over,
    });

  it('New card: "Checked in 10:25 am" + "Waiting 4 min", no owner part; summary "…, new, checked in 10:25 am, waiting 4 minutes."', async () => {
    await render(<Harness rows={[row()]} />);
    expect(within(card()).getByText('Checked in 10:25 am')).toBeOnTheScreen();
    expect(within(card()).getByText('Waiting 4 min')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-owner-tea-012')).toBeNull();
    expect(within(card()).queryByText(/You started this|^With /)).toBeNull();
    expect(summaryOf()).toBe('Token 0 1 2, E2E Member, Ginger, warm, new, checked in 10:25 am, waiting 4 minutes.');
  });

  it('own preparing: "Checked in 10:20 am · You started this", "Preparing 3 min", no Waiting; summary per ux §2c', async () => {
    await render(<Harness rows={[mineTea()]} />);
    const o = owner();
    expect(o.type).toBe('Text');
    expect(ownText(o)).toBe('You started this');
    expect(textOf(card())).toMatch(/Checked in 10:20 am · You started this/);
    expect(within(card()).getByText('Preparing 3 min')).toBeOnTheScreen();
    expect(within(card()).queryByText(/^Waiting/)).toBeNull();
    expect(summaryOf()).toBe('Token 0 1 2, E2E Member, Ginger, warm, preparing, started by you, checked in 10:20 am, preparing 3 minutes.');
    expect(textOf(primary())).toBe('Mark ready');
    // The age follows the card's clock (15 s refresh), no read needed.
    await advance(60_000);
    expect(within(card()).getByText('Preparing 4 min')).toBeOnTheScreen();
  });

  it('own ready: "Ready 2 min", "Ready 1 min", "Ready under 1 min"; spoken "ready 2 minutes" / "ready 1 minute" / "ready under 1 minute"', async () => {
    const ready = (agoMs: number) =>
      mineTea({ tea_state: 'ready', tea_ready_at: ago(agoMs), tea_state_changed_at: ago(agoMs), tea_preparing_at: ago(6 * MIN) });
    const view = await render(<Harness rows={[ready(2 * MIN + 5_000)]} />);
    expect(within(card()).getByText('Ready 2 min')).toBeOnTheScreen();
    expect(ownText(owner())).toBe('You started this');
    expect(summaryOf()).toBe('Token 0 1 2, E2E Member, Ginger, warm, ready, started by you, checked in 10:20 am, ready 2 minutes.');
    await view.rerender(<Harness rows={[ready(MIN + 5_000)]} />);
    expect(within(card()).getByText('Ready 1 min')).toBeOnTheScreen();
    expect(summaryOf()).toMatch(/, ready 1 minute\.$/);
    await view.rerender(<Harness rows={[ready(20_000)]} />);
    expect(within(card()).getByText('Ready under 1 min')).toBeOnTheScreen();
    expect(summaryOf()).toMatch(/, ready under 1 minute\.$/);
    await view.rerender(<Harness rows={[mineTea({ tea_preparing_at: ago(30_000), tea_state_changed_at: ago(30_000) })]} />);
    expect(within(card()).getByText('Preparing under 1 min')).toBeOnTheScreen();
    expect(summaryOf()).toMatch(/, preparing under 1 minute\.$/);
  });

  it.each([
    ['E2E Staff B', 'With E2E Staff B', 'with E2E Staff B'],
    [null, 'With another staff member', 'with another staff member'],
  ] as const)("colleague's ready tea (name %s) → \"%s\", \"Ready 9 min\", no primary", async (name, shown, spoken) => {
    await render(
      <Harness
        rows={[
          row({
            token_no: 15,
            tea_queued_at: ago(MIN * 31),
            tea_state: 'ready',
            tea_preparing_at: ago(15 * MIN),
            tea_ready_at: ago(9 * MIN + 1_000),
            tea_state_changed_at: ago(9 * MIN + 1_000),
            tea_is_mine: false,
            tea_owner_name: name,
          }),
        ]}
      />,
    );
    expect(ownText(owner('tea', '015'))).toBe(shown);
    // 05:00Z − 31 min = 04:29Z = 9:59 am IST.
    expect(textOf(card('tea', '015'))).toContain(`Checked in 9:59 am · ${shown}`);
    expect(within(card('tea', '015')).getByText('Ready 9 min')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-action-tea-015')).toBeNull();
    expect(summaryOf('tea', '015')).toBe(`Token 0 1 5, E2E Member, Ginger, warm, ready, ${spoken}, checked in 9:59 am, ready 9 minutes.`);
  });

  it("shake cards: check-in from the tea's tea_queued_at; colleague preparing shake \"With E2E Staff B\" + \"Preparing 6 min\"", async () => {
    await render(
      <Harness
        kind="shake"
        rows={[
          row({
            tea_queued_at: ago(40 * MIN),
            tea_state: 'completed',
            shake_state: 'preparing',
            shake_queued_at: ago(8 * MIN),
            shake_preparing_at: ago(6 * MIN + 2_000),
            shake_state_changed_at: ago(6 * MIN + 2_000),
            shake_is_mine: false,
            shake_owner_name: 'E2E Staff B',
          }),
        ]}
      />,
    );
    // 05:00Z − 40 min = 04:20Z = 9:50 am IST (not the shake's unlock time 9:52 am).
    expect(textOf(card('shake'))).toContain('Checked in 9:50 am · With E2E Staff B');
    expect(textOf(card('shake'))).not.toContain('9:52');
    expect(ownText(owner('shake'))).toBe('With E2E Staff B');
    expect(within(card('shake')).getByText('Preparing 6 min')).toBeOnTheScreen();
    expect(summaryOf('shake')).toBe('Token 0 1 2, E2E Member, Vanilla, preparing, with E2E Staff B, checked in 9:50 am, preparing 6 minutes.');
  });

  it('served tea card: "Checked in …", no owner part, no age line', async () => {
    await render(<Harness rows={[row({ tea_queued_at: CHECKED_IN, tea_state: 'served', tea_served_at: ago(MIN), tea_owner_name: 'E2E Staff' })]} />);
    expect(within(card()).getByText('Checked in 10:20 am')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-owner-tea-012')).toBeNull();
    expect(within(card()).queryByText(/^(Waiting|Preparing|Ready) /)).toBeNull();
  });

  it('UX-AC-2 card part: a confirmed Start (noop false) shows "You started this" before any read', async () => {
    const held = hold();
    await render(<Harness rows={[row()]} />);
    await press(primary());
    held.resolve(okBody('tea', 'preparing', { ownerId: '00000000-0000-4000-8000-000000000002' }));
    await flush();
    await advance(800);
    expect(textOf(primary())).toBe('Mark ready');
    expect(ownText(owner())).toBe('You started this');
  });

  it('N-2: ok with noop:true does not make the order this phone\'s; the next read decides', async () => {
    const held = hold();
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());
    held.resolve(okBody('tea', 'preparing', { noop: true, ownerId: '00000000-0000-4000-8000-0000000000bb' }));
    await flush();
    await advance(800);
    // Not this phone's pick-up: no Mark ready, no "You started this".
    expect(screen.queryByText('Mark ready')).toBeNull();
    expect(within(card()).queryByText('You started this')).toBeNull();
    expect(screen.queryByTestId('queue-action-tea-012') === null || textOf(primary()) !== 'Mark ready').toBe(true);

    // A read showing the order as this phone's (the owner's own noop) brings Mark ready back.
    await view.rerender(<Harness rows={[mineTea({ tea_queued_at: row().tea_queued_at })]} />);
    await flush();
    expect(textOf(primary())).toBe('Mark ready');
    expect(ownText(owner())).toBe('You started this');
  });

  it('N-3: the refused-Start line names the starter after the first read, and the next state change clears it', async () => {
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'preparing', tokenNo: 12, visitStatus: 'active' }));
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());
    const theirs = (over: Partial<StaffQueueRow>) =>
      row({ tea_is_mine: false, tea_owner_name: 'E2E Staff B', tea_preparing_at: T0.toISOString(), tea_state_changed_at: T0.toISOString(), ...over });
    await view.rerender(<Harness rows={[theirs({ tea_state: 'preparing' })]} />);
    await flush();
    expect(within(card()).getByText('Already started by E2E Staff B.')).toBeOnTheScreen();

    // Their next step (preparing → ready) is a newer read: the old line goes.
    await view.rerender(<Harness rows={[theirs({ tea_state: 'ready', tea_ready_at: T0.toISOString() })]} />);
    await flush();
    expect(within(card()).queryByText('Already started by E2E Staff B.')).toBeNull();
    expect(within(card()).queryByText(/Already (started|updated)/)).toBeNull();
    expect(within(card()).getByText('Ready')).toBeOnTheScreen();
  });

  it('N-3: without a name the 05 line also clears on the next state change', async () => {
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'preparing', tokenNo: 12, visitStatus: 'active' }));
    const view = await render(<Harness rows={[row()]} />);
    await press(primary());
    const theirs = (over: Partial<StaffQueueRow>) =>
      row({ tea_is_mine: false, tea_owner_name: null, tea_preparing_at: T0.toISOString(), tea_state_changed_at: T0.toISOString(), ...over });
    await view.rerender(<Harness rows={[theirs({ tea_state: 'preparing' })]} />);
    await flush();
    expect(within(card()).getByText('Already updated on another phone. Now: Preparing.')).toBeOnTheScreen();
    await view.rerender(<Harness rows={[theirs({ tea_state: 'ready', tea_ready_at: T0.toISOString() })]} />);
    await flush();
    expect(within(card()).queryByText(/Already (started|updated)/)).toBeNull();
  });
});

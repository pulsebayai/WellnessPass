// 11 B3 (batch W-B-POST) — `PostServeCard`: one card per visit on the Post-serve tab (ux §2f, §0 2, §2j, §2k, §7
// queue.postserve; UX-AC-13 card part; spec E-16; plan B3). Replaces 05 `WaitingForTeaCard` (E-16 rename): every case
// of the retired `WaitingForTeaCard.test.tsx` has its counterpart here, marked "[W<n>]" (map in the B3 tester handoff).
// Contract (tester, B3; [open→pinned] = a detail ux/plan left open):
//   - Named export of apps/mobile/src/components/queue/PostServeCard.tsx. Props as the card it replaces:
//     `{ row, online, queueAction, onMore(row, kind), onRefusal(code, body), onConfirmed(), summaryRef?, moreRef?,
//     endedLabel? }`. The screen renders it only for a visit with tea `served` and shake `locked` (QueueScreen test).
//   - testIDs: card `postserve-card-<token>`, primary `postserve-action-<token>`, "⋯" `postserve-more-<token>`
//     (token = `formatToken`, "012").
//   - Content (ux §2f): token · pill "Served, drinking" with its "✓" glyph hidden from TalkBack · member name, or the
//     07-B Guest tag · "Next: {shake label}" (10's ice suffix: "Next: Vanilla · With ice") · muted "Checked in {IST
//     time of tea_queued_at} · Served {n} min ago" ("Served under 1 min ago" below 1 min) from `tea_served_at`
//     [open→pinned; fixtures set `tea_state_changed_at` equal], refreshed by the card's 15 s clock.
//   - Summary (one accessible element): "Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, checked in
//     10:20 am." (guest: "guest" in the name slot; ice: "next vanilla, with ice"; "1 minute" / "under 1 minute").
//   - Primary "Tea done" (≥ 56 dp, label "Tea done, token 0 1 2") always shown (ownership does not apply, ux §2f):
//     one press sends `{ action: 'step', orderId: tea_order_id, expectedState: 'served', idempotencyKey }`; busy
//     "Saving…"; ok → "✓ Tea done" 800 ms (presses send nothing), one `Vibration.vibrate(40)`, `onConfirmed()` once,
//     then the card renders nothing (the read moves the shake to the Shake tab). `state_changed` (member tapped Done
//     with tea first) → "Already done on another phone." focused, the card leaves after the beat, no vibration.
//     Other refusals → `onRefusal(code, body)`. No answer → the 05 error line + Try again (same key and body).
//   - Guest (07-B, ux §2k): the hint "No app for guests: tap Tea done when they finish." after the primary, outside
//     the summary. Offline: primary and "⋯" disabled, "Connect to the internet to update orders.". `endedLabel`
//     (cancelled visit): the primary shows it, disabled; "⋯" disabled; no hint.
//   - Retired with the old card (E-16; not in ux §7): "Tea in queue", "Tea preparing", "Tea served",
//     "Tea isn't served yet.".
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
      return `66666666-0000-4000-8000-${String(mockUuidN).padStart(12, '0')}`;
    },
  },
}));

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ComponentRef, ComponentType, Ref } from 'react';
import { AccessibilityInfo, StyleSheet, Vibration, type View } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { useQueueAction, type QueueActions } from '../../lib/useQueueAction';
import { forceNonIstDeviceZone } from '../../test-utils/deviceZone';

// Loaded through jest so the suite type-checks before the module exists (red = "Cannot find module './PostServeCard'").
type PostServeCardProps = {
  row: StaffQueueRow;
  online: boolean;
  queueAction: QueueActions;
  onMore(row: StaffQueueRow, kind: 'tea' | 'shake'): void;
  onRefusal(code: string, body: unknown): void;
  onConfirmed(): void;
  summaryRef?: Ref<ComponentRef<typeof View>>;
  moreRef?: Ref<ComponentRef<typeof View>>;
  endedLabel?: string;
};
const { PostServeCard } = jest.requireActual<{ PostServeCard: ComponentType<PostServeCardProps> }>('./PostServeCard');

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

// T0 = 05:00:00Z = 10:30 am IST. Checked in 10 min ago = 10:20 am; served 6 min ago.
const T0 = new Date('2026-12-10T05:00:00.000Z');
const MIN = 60_000;
const ago = (ms: number) => new Date(T0.getTime() - ms).toISOString();
const VISIT_1 = '22222222-0000-4000-8000-000000000001';
const TEA_1 = '33333333-0000-4000-8000-000000000001';
const SHAKE_1 = '33333333-0000-4000-8000-000000000011';
const GUEST_HINT = 'No app for guests: tap Tea done when they finish.';
const OFFLINE_REASON = 'Connect to the internet to update orders.';

const row = (over: Partial<StaffQueueRow> = {}): StaffQueueRow => ({
  visit_id: VISIT_1,
  center_id: '11111111-0000-4000-8000-000000000001',
  service_day: '2026-12-10',
  token_no: 12,
  visit_status: 'active',
  member_name: 'E2E Member',
  is_own: false,
  tea_order_id: TEA_1,
  tea_state: 'served',
  tea_label: 'Ginger',
  temperature_label: 'Warm',
  surprise: false,
  tea_queued_at: ago(10 * MIN),
  tea_state_changed_at: ago(6 * MIN),
  tea_served_at: ago(6 * MIN),
  shake_order_id: SHAKE_1,
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: ago(10 * MIN),
  refunded: false,
  ...over,
});
const served = (agoMs: number, over: Partial<StaffQueueRow> = {}) =>
  row({ tea_served_at: ago(agoMs), tea_state_changed_at: ago(agoMs), ...over });
const guest = (over: Partial<StaffQueueRow> = {}) => row({ visit_kind: 'guest', member_name: null, token_no: 15, ...over });
const withIce = (r: StaffQueueRow, ice: unknown): StaffQueueRow => ({ ...r, ice_label: ice }) as StaffQueueRow;

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const hold = () => {
  const d = deferred<unknown>();
  mockInvoke.mockImplementationOnce(() => d.promise);
  return d;
};
const okTeaDone = (tokenNo = 12) => ({
  kind: 'ok',
  body: {
    ok: true,
    noop: false,
    orderId: TEA_1,
    kind: 'tea',
    state: 'completed',
    visitId: VISIT_1,
    visitStatus: 'active',
    tokenNo,
    teaState: 'completed',
    shakeState: 'queued',
  },
});
const refused = (code: string, extra: Record<string, unknown> = {}, status = 409) => ({
  kind: 'refused',
  status,
  code,
  body: { ok: false, code, ...extra },
});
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
const textOf = (el: unknown): string => {
  const out: string[] = [];
  const walk = (n: HostNode | string) => {
    if (typeof n === 'string') out.push(n);
    else n.children.forEach(walk);
  };
  walk(el as HostNode);
  return out.join(' ').replace(/\s+/g, ' ').trim();
};
const height = (el: unknown) => {
  const st = (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as { minHeight?: number; height?: number };
  return Number(st.minHeight ?? st.height ?? 0);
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
const hiddenFromTalkBack = (el: unknown) =>
  (el as HostNode).props.importantForAccessibility === 'no' ||
  [el as HostNode, ...ancestors(el)].some(
    (n) => n.props.importantForAccessibility === 'no-hide-descendants' || n.props.accessibilityElementsHidden === true,
  );

const card = (token = '012') => screen.getByTestId(`postserve-card-${token}`);
const action = (token = '012') => screen.getByTestId(`postserve-action-${token}`);
const more = (token = '012') => screen.getByTestId(`postserve-more-${token}`);
/** The card's one accessible summary element (the ancestor of the token Text with `accessible`). */
const summaryOf = (token = '012') =>
  String(ancestors(within(card(token)).getByText(token)).find((n) => n.props.accessible === true)?.props.accessibilityLabel ?? '');

const onMore = jest.fn();
const onRefusal = jest.fn();
const onConfirmed = jest.fn();
function Harness({ r, online = true, endedLabel }: { r: StaffQueueRow; online?: boolean; endedLabel?: string }) {
  const qa = useQueueAction();
  return (
    <PostServeCard
      row={r}
      online={online}
      queueAction={qa}
      onMore={onMore}
      onRefusal={onRefusal}
      onConfirmed={onConfirmed}
      endedLabel={endedLabel}
    />
  );
}

let vibrate: jest.SpyInstance;
let sendEvent: jest.SpyInstance;
let restoreZone: () => void;
beforeAll(() => {
  restoreZone = forceNonIstDeviceZone();
});
afterAll(() => {
  restoreZone();
});
beforeEach(() => {
  // `Vibration.vibrate` is already a jest mock in the RN preset; `restoreAllMocks` does not clear its calls.
  jest.clearAllMocks();
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'queueMicrotask'] });
  mockInvoke.mockReset();
  mockUuidN = 0;
  onMore.mockReset();
  onRefusal.mockReset();
  onConfirmed.mockReset();
  vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined);
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('PostServeCard (ux §2f, UX-AC-13 card part)', () => {
  // [W1] "button only at tea served": the Post-serve card exists only for a served tea, so the button is always there
  // (the "not served yet" half moved to the screen: non-served teas never reach Post-serve, QueueScreen B3 block).
  it('[W1] content: token, "✓ Served, drinking" (✓ hidden), name, "Next: Vanilla", "Checked in 10:20 am · Served 6 min ago"; Tea done ≥ 56, enabled, nothing sent', async () => {
    await render(<Harness r={row()} />);
    const c = card();
    expect(within(c).getByText('012')).toBeOnTheScreen();
    expect(within(c).getByText('012').props.maxFontSizeMultiplier).toBe(1.5);
    expect(within(c).getByText('Served, drinking')).toBeOnTheScreen();
    const tick = within(c).getByText('✓', { includeHiddenElements: true });
    expect(hiddenFromTalkBack(tick)).toBe(true);
    expect(within(c).getByText('E2E Member')).toBeOnTheScreen();
    expect(within(c).getByText('Next: Vanilla')).toBeOnTheScreen();
    expect(textOf(c)).toContain('Checked in 10:20 am · Served 6 min ago');
    // The 05 waiting-card texts are retired with the card.
    for (const gone of ['Tea in queue', 'Tea preparing', 'Tea served', "Tea isn't served yet.", 'Waiting for tea']) {
      expect(within(c).queryByText(gone)).toBeNull();
    }
    expect(within(c).queryByText(GUEST_HINT)).toBeNull();

    const a = action();
    expect(textOf(a)).toBe('Tea done');
    expect(a.props.accessibilityRole).toBe('button');
    expect(a.props.accessibilityLabel).toBe('Tea done, token 0 1 2');
    expect(height(a)).toBeGreaterThanOrEqual(56);
    expect(a).toBeEnabled();
    expect(within(c).getAllByTestId(/^postserve-action-/)).toHaveLength(1);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('summary: "Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, checked in 10:20 am." (one accessible element)', async () => {
    await render(<Harness r={row()} />);
    expect(summaryOf()).toBe('Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, checked in 10:20 am.');
    // The name, the pill word and the shake line are inside the summary; the primary is not.
    const summary = screen.getByLabelText('Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, checked in 10:20 am.');
    expect(summary.props.accessible).toBe(true);
    expect(ancestors(within(card()).getByText('E2E Member'))).toContain(summary as unknown as HostNode);
    expect(ancestors(within(card()).getByText('Next: Vanilla'))).toContain(summary as unknown as HostNode);
    expect(ancestors(action())).not.toContain(summary as unknown as HostNode);
  });

  it('served age: "Served 1 min ago" / "Served under 1 min ago" (spoken "1 minute" / "under 1 minute"); follows the card clock', async () => {
    const view = await render(<Harness r={served(65_000)} />);
    expect(textOf(card())).toContain('Served 1 min ago');
    expect(summaryOf()).toContain(', tea served 1 minute ago, ');
    await view.unmount();

    await render(<Harness r={served(30_000)} />);
    expect(textOf(card())).toContain('Served under 1 min ago');
    expect(summaryOf()).toContain(', tea served under 1 minute ago, ');
    // The age follows the card's clock (15 s refresh), no new row needed.
    await advance(MIN);
    expect(textOf(card())).toContain('Served 1 min ago');
    await advance(5 * MIN);
    expect(textOf(card())).toContain('Served 6 min ago');
    expect(summaryOf()).toContain(', tea served 6 minutes ago, ');
  });

  it('texts wrap (no numberOfLines): name, Next line, checked-in line', async () => {
    await render(<Harness r={row({ member_name: 'E2E Member With A Very Long Display Name For Wrapping' })} />);
    for (const t of [
      within(card()).getByText('E2E Member With A Very Long Display Name For Wrapping'),
      within(card()).getByText('Next: Vanilla'),
    ]) {
      expect(t.props.numberOfLines).toBeUndefined();
    }
  });

  // [W2]
  it('[W2] Tea done → "Saving…" → "✓ Tea done" 800 ms → leaves; step served; one vibration; onConfirmed once', async () => {
    const held = hold();
    await render(<Harness r={row()} />);
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke.mock.calls[0]![0]).toEqual({
      action: 'step',
      orderId: TEA_1,
      expectedState: 'served',
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(textOf(action())).toBe('Saving…');
    expect(action()).toBeDisabled();
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    held.resolve(okTeaDone());
    await flush();
    expect(textOf(action())).toBe('✓ Tea done');
    expect(action()).toBeDisabled();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(40);

    await advance(799);
    expect(card()).toBeOnTheScreen();
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(screen.queryByTestId('postserve-card-012')).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onRefusal).not.toHaveBeenCalled();
  });

  it('member tapped Done with tea first: state_changed completed → "Already done on another phone." focused, leaves after the beat, no vibration', async () => {
    mockInvoke.mockResolvedValueOnce(refused('state_changed', { currentState: 'completed', tokenNo: 12, visitStatus: 'active' }));
    await render(<Harness r={row()} />);
    await press(action());
    const gone = 'Already done on another phone.';
    const line = within(card()).getByText(gone);
    expect(sendEvent.mock.calls.some(([n, e]) => e === 'focus' && n !== undefined)).toBe(true);
    expect(line).toBeOnTheScreen();
    await advance(799);
    expect(card()).toBeOnTheScreen();
    await advance(1);
    expect(screen.queryByTestId('postserve-card-012')).toBeNull();
    expect(vibrate).not.toHaveBeenCalled();
    expect(onRefusal).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it('any other refusal → onRefusal(code, body) once; no vibration, the card stays', async () => {
    const answer = refused('visit_not_active', { visitStatus: 'cancelled', endReason: 'staff_cancelled' });
    mockInvoke.mockResolvedValueOnce(answer);
    await render(<Harness r={row()} />);
    await press(action());
    expect(onRefusal).toHaveBeenCalledTimes(1);
    expect(onRefusal).toHaveBeenCalledWith('visit_not_active', answer.body);
    expect(vibrate).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(card()).toBeOnTheScreen();
  });

  it('no answer → "We couldn\'t confirm this change. Try again to check." + Try again (same key and body)', async () => {
    mockInvoke.mockResolvedValueOnce({ kind: 'no_answer' });
    await render(<Harness r={row()} />);
    await press(action());
    expect(within(card()).getByText("We couldn't confirm this change. Try again to check.")).toBeOnTheScreen();
    const first = mockInvoke.mock.calls[0]![0];
    hold();
    await press(within(card()).getByText('Try again'));
    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(mockInvoke.mock.calls[1]![0]).toEqual(first);
  });

  it('"⋯": label "More for token 0 1 2", ≥ 48 dp, one press → onMore(row, …) once; no request', async () => {
    const r = row();
    await render(<Harness r={r} />);
    const m = more();
    expect(m.props.accessibilityLabel).toBe('More for token 0 1 2');
    expect(height(m)).toBeGreaterThanOrEqual(48);
    await press(m);
    expect(onMore).toHaveBeenCalledTimes(1);
    expect(onMore.mock.calls[0]![0]).toBe(r);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('offline: Tea done and "⋯" disabled, "Connect to the internet to update orders.", a press sends nothing', async () => {
    await render(<Harness r={row()} online={false} />);
    expect(action()).toBeDisabled();
    expect(textOf(action())).toBe('Tea done');
    expect(within(card()).getByText(OFFLINE_REASON)).toBeOnTheScreen();
    expect(more()).toBeDisabled();
    await press(action());
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('endedLabel (visit just cancelled): the primary holds "✓ Cancelled", disabled; "⋯" disabled; no guest hint', async () => {
    await render(<Harness r={guest()} endedLabel="✓ Cancelled" />);
    const c = card('015');
    expect(textOf(action('015'))).toBe('✓ Cancelled');
    expect(action('015')).toBeDisabled();
    expect(more('015')).toBeDisabled();
    expect(within(c).queryByText(GUEST_HINT)).toBeNull();
    await press(action('015'));
    expect(mockInvoke).not.toHaveBeenCalled();
  });
});

// [W3] 07-B guest (spec-07b UX §B5.2, UX-AC-B11; ux §2k: the hint shows on Post-serve cards only).
describe('PostServeCard — 07-B guest (ux §2k, UX-AC-13 guest part)', () => {
  it('[W3] guest: Guest tag in the name slot, summary "guest", hint after the primary outside the summary, Tea done sends step', async () => {
    await render(<Harness r={guest()} />);
    const c = () => card('015');
    expect(within(c()).getByText('Guest')).toBeOnTheScreen();
    const glyph = within(c()).getByText('◇', { includeHiddenElements: true });
    expect(glyph.props.importantForAccessibility).toBe('no');
    expect((glyph as unknown as HostNode).parent).toBe((within(c()).getByText('Guest') as unknown as HostNode).parent);
    expect(within(c()).queryByText('E2E Member')).toBeNull();

    const label = 'Token 0 1 5, guest, tea served 6 minutes ago, next vanilla, checked in 10:20 am.';
    const summary = screen.getByLabelText(label);
    expect(summary.props.accessible).toBe(true);
    expect(ancestors(within(c()).getByText('Guest'))).toContain(summary as unknown as HostNode);

    expect(textOf(action('015'))).toBe('Tea done');
    expect(action('015').props.accessibilityLabel).toBe('Tea done, token 0 1 5');
    expect(height(action('015'))).toBeGreaterThanOrEqual(56);

    const hint = within(c()).getByText(GUEST_HINT);
    const order = orderOf(ancestors(c()).at(-1) ?? c());
    expect(order(hint)).toBeGreaterThan(order(action('015')));
    expect(ancestors(hint)).not.toContain(summary as unknown as HostNode);
    expect(hint.props.numberOfLines).toBeUndefined();

    const held = hold();
    await press(action('015'));
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke.mock.calls[0]![0]).toEqual({
      action: 'step',
      orderId: TEA_1,
      expectedState: 'served',
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    held.resolve(okTeaDone(15));
    await flush();
    expect(textOf(action('015'))).toBe('✓ Tea done');
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(800);
    expect(screen.queryByTestId('postserve-card-015')).toBeNull();
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onRefusal).not.toHaveBeenCalled();
  });

  it('member card: no guest tag, no guest hint', async () => {
    await render(<Harness r={row()} />);
    expect(within(card()).queryByText('Guest')).toBeNull();
    expect(within(card()).queryByText(GUEST_HINT)).toBeNull();
  });
});

// [W4]–[W7] 10 S10 shake ice (10 ux.md §3, §6 I9, I10; UX-AC-14, 15, 24; D-68), moved from the waiting card: the
// Next line "Next: {shake_label} · {ice_label}" and the summary part "next {shake_label}, {ice_label}" (lower-cased,
// ux §2f) when `ice_label` is a non-empty string; otherwise exactly as without ice.
describe('PostServeCard — 10 shake ice (UX-AC-14, 15)', () => {
  it('[W4] ice "With ice" → "Next: Vanilla · With ice", summary "…, next vanilla, with ice, …"; "Without ice" likewise', async () => {
    const view = await render(<Harness r={withIce(row(), 'With ice')} />);
    expect(within(card()).getByText('Next: Vanilla · With ice')).toBeOnTheScreen();
    expect(within(card()).queryByText('Next: Vanilla')).toBeNull();
    expect(summaryOf()).toBe('Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, with ice, checked in 10:20 am.');
    await view.rerender(<Harness r={withIce(row(), 'Without ice')} />);
    expect(within(card()).getByText('Next: Vanilla · Without ice')).toBeOnTheScreen();
    expect(summaryOf()).toBe('Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, without ice, checked in 10:20 am.');
  });

  it('[W5] guest with ice → "Token 0 1 5, guest, tea served 6 minutes ago, next vanilla, with ice, checked in 10:20 am."', async () => {
    await render(<Harness r={withIce(guest(), 'With ice')} />);
    expect(within(card('015')).getByText('Next: Vanilla · With ice')).toBeOnTheScreen();
    expect(screen.getByLabelText('Token 0 1 5, guest, tea served 6 minutes ago, next vanilla, with ice, checked in 10:20 am.')).toBeOnTheScreen();
  });

  it('[W6] ice_label null, empty or absent → "Next: Vanilla" and the summary without ice', async () => {
    for (const r of [withIce(row(), null), withIce(row(), ''), row()]) {
      const view = await render(<Harness r={r} />);
      expect(within(card()).getByText('Next: Vanilla')).toBeOnTheScreen();
      expect(summaryOf()).toBe('Token 0 1 2, E2E Member, tea served 6 minutes ago, next vanilla, checked in 10:20 am.');
      expect(within(card()).queryByText(/ice/i, { includeHiddenElements: true })).toBeNull();
      await view.unmount();
    }
  });

  it("[W7] the ice line keeps the plain line's style and wraps (no numberOfLines)", async () => {
    const view = await render(<Harness r={row()} />);
    const plain = StyleSheet.flatten(within(card()).getByText('Next: Vanilla').props.style as never);
    await view.rerender(<Harness r={withIce(row(), 'With ice')} />);
    const line = within(card()).getByText('Next: Vanilla · With ice');
    expect(StyleSheet.flatten(line.props.style as never)).toEqual(plain);
    expect(line.props.numberOfLines).toBeUndefined();
  });
});

// 05 B4a — `WaitingForTeaCard` (spec UX §2c "Waiting for tea" section, §0 2–5; plan B4a; UX-AC-8 card part).
// Contract (tester, B4a; [open→pinned] = a detail the plan left open):
//   - `WaitingForTeaCard({ row, online, queueAction, onMore, onRefusal, onConfirmed })` (named export,
//     components/queue/WaitingForTeaCard.tsx); one compact card per visit whose shake is `locked`.
//   - Content: token (`formatToken`), member name, shake label, tea state as text: "Tea in queue" / "Tea preparing" /
//     "Tea served". testIDs `waiting-card-<token>`, `waiting-action-<token>` (token = "012").
//   - Button "Tea done" (≥ 56 dp) ONLY when tea is `served`; otherwise no button and the line "Tea isn't served yet.".
//   - [open→pinned] "Tea done" sends, through the passed real `useQueueAction()`, `{ action: 'advance', orderId:
//     row.tea_order_id, expectedState: 'served' }` (staff advance; `tea_done` is the member's action). Busy label
//     "Saving…" (disabled). Ok answer (`body.state` 'completed') → "✓ Tea done" for 800 ms (disabled; presses send
//     nothing), `Vibration.vibrate(40)` once, `onConfirmed()` once; after the beat the card renders nothing
//     (no `waiting-card-012`) although the `row` prop is unchanged (the screen's next read moves it to the queue).
//   - Requests are counted at `invokeQueueAction` (lib/queue), replaced by a held jest double.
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
import { StyleSheet, Vibration } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { useQueueAction } from '../../lib/useQueueAction';
import { WaitingForTeaCard } from './WaitingForTeaCard';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const T0 = new Date('2026-12-10T05:00:00.000Z');
const ago = (ms: number) => new Date(T0.getTime() - ms).toISOString();
const VISIT_1 = '22222222-0000-4000-8000-000000000001';
const TEA_1 = '33333333-0000-4000-8000-000000000001';
const SHAKE_1 = '33333333-0000-4000-8000-000000000011';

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
  tea_queued_at: ago(6 * 60_000),
  tea_state_changed_at: ago(60_000),
  shake_order_id: SHAKE_1,
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: ago(6 * 60_000),
  refunded: false,
  ...over,
});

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

const onMore = jest.fn();
const onRefusal = jest.fn();
const onConfirmed = jest.fn();
function Harness({ r, online = true }: { r: StaffQueueRow; online?: boolean }) {
  const qa = useQueueAction();
  return (
    <WaitingForTeaCard row={r} online={online} queueAction={qa} onMore={onMore} onRefusal={onRefusal} onConfirmed={onConfirmed} />
  );
}

let vibrate: jest.SpyInstance;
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
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('WaitingForTeaCard (UX §2c, UX-AC-8)', () => {
  it('button only at tea served; "Tea isn\'t served yet." otherwise', async () => {
    const view = await render(<Harness r={row({ tea_state: 'queued' })} />);
    const c = () => screen.getByTestId('waiting-card-012');
    expect(within(c()).getByText('012')).toBeOnTheScreen();
    expect(within(c()).getByText('E2E Member')).toBeOnTheScreen();
    expect(within(c()).getByText('Vanilla')).toBeOnTheScreen();
    expect(within(c()).getByText('Tea in queue')).toBeOnTheScreen();
    expect(within(c()).getByText("Tea isn't served yet.")).toBeOnTheScreen();
    expect(screen.queryByTestId('waiting-action-012')).toBeNull();
    expect(screen.queryByText('Tea done')).toBeNull();

    await view.rerender(<Harness r={row({ tea_state: 'preparing' })} />);
    expect(within(c()).getByText('Tea preparing')).toBeOnTheScreen();
    expect(within(c()).getByText("Tea isn't served yet.")).toBeOnTheScreen();
    expect(screen.queryByTestId('waiting-action-012')).toBeNull();

    await view.rerender(<Harness r={row()} />);
    expect(within(c()).getByText('Tea served')).toBeOnTheScreen();
    expect(within(c()).queryByText("Tea isn't served yet.")).toBeNull();
    const action = screen.getByTestId('waiting-action-012');
    expect(textOf(action)).toBe('Tea done');
    expect(action.props.accessibilityRole).toBe('button');
    expect(height(action)).toBeGreaterThanOrEqual(56);
    expect(action).toBeEnabled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('Tea done → beat → leaves', async () => {
    const held = hold();
    await render(<Harness r={row()} />);
    const action = () => screen.getByTestId('waiting-action-012');
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke.mock.calls[0]![0]).toEqual({
      action: 'advance',
      orderId: TEA_1,
      expectedState: 'served',
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(textOf(action())).toBe('Saving…');
    expect(action()).toBeDisabled();
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    held.resolve({
      kind: 'ok',
      body: {
        ok: true,
        noop: false,
        orderId: TEA_1,
        kind: 'tea',
        state: 'completed',
        visitId: VISIT_1,
        visitStatus: 'active',
        tokenNo: 12,
        teaState: 'completed',
        shakeState: 'queued',
      },
    });
    await flush();
    expect(textOf(action())).toBe('✓ Tea done');
    expect(action()).toBeDisabled();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(40);

    await advance(799);
    expect(screen.getByTestId('waiting-card-012')).toBeOnTheScreen();
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(screen.queryByTestId('waiting-card-012')).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onRefusal).not.toHaveBeenCalled();
  });
});

// 07-B B10a (spec-07b UX §B5.2, UX-AC-B11, UX-AC-B21 card part; plan B10a "Tests first", batch WY).
// Contract (tester, B10a): a guest visit (`visit_kind: 'guest'`, `member_name` null) shows the Guest tag ("◇" hidden
// + "Guest", sibling Texts in the chip View, as on `QueueOrderCard`) in place of the name line; summary
// "Token 0 1 5, guest, Vanilla, tea served."; the no-app hint "No app for guests: tap Tea done when they finish."
// shows when the tea is served (after the primary, outside the summary); "Tea done" sends the same staff `advance`
// as for members (one press). The tag shows whatever the tea state. No new testID.
describe('WaitingForTeaCard — 07-B guest (UX §B5.2)', () => {
  const GUEST_HINT = 'No app for guests: tap Tea done when they finish.';
  const guest = (over: Partial<StaffQueueRow> = {}) => row({ visit_kind: 'guest', member_name: null, token_no: 15, ...over });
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

  it('WaitingForTeaCard — UX-AC-B11 guest: tag, summary, Tea done sends advance', async () => {
    const view = await render(<Harness r={guest({ tea_state: 'queued' })} />);
    const c = () => screen.getByTestId('waiting-card-015');
    // Tag in place of the name line, whatever the tea state; no hint before the tea is served.
    expect(within(c()).getByText('Guest')).toBeOnTheScreen();
    const glyph = within(c()).getByText('◇', { includeHiddenElements: true });
    expect(glyph.props.importantForAccessibility).toBe('no');
    expect((glyph as unknown as HostNode).parent).toBe((within(c()).getByText('Guest') as unknown as HostNode).parent);
    expect(within(c()).queryByText(GUEST_HINT)).toBeNull();
    expect(screen.getByLabelText('Token 0 1 5, guest, Vanilla, tea in queue.')).toBeOnTheScreen();

    await view.rerender(<Harness r={guest()} />);
    const summary = screen.getByLabelText('Token 0 1 5, guest, Vanilla, tea served.');
    expect(summary.props.accessible).toBe(true);
    const word = within(c()).getByText('Guest');
    expect(ancestors(word)).toContain(summary as unknown as HostNode);
    expect(within(c()).queryByText('E2E Member')).toBeNull();

    const action = () => screen.getByTestId('waiting-action-015');
    expect(textOf(action())).toBe('Tea done');
    expect(action().props.accessibilityLabel).toBe('Tea done, token 0 1 5');
    expect(height(action())).toBeGreaterThanOrEqual(56);

    // Hint after the primary, outside the summary.
    const hint = within(c()).getByText(GUEST_HINT);
    const order = orderOf(ancestors(c()).at(-1) ?? c());
    expect(order(hint)).toBeGreaterThan(order(action()));
    expect(ancestors(hint)).not.toContain(summary as unknown as HostNode);

    // One press sends the staff advance of the tea, as for members.
    const held = hold();
    await press(action());
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke.mock.calls[0]![0]).toEqual({
      action: 'advance',
      orderId: TEA_1,
      expectedState: 'served',
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    held.resolve({
      kind: 'ok',
      body: {
        ok: true,
        noop: false,
        orderId: TEA_1,
        kind: 'tea',
        state: 'completed',
        visitId: VISIT_1,
        visitStatus: 'active',
        tokenNo: 15,
        teaState: 'completed',
        shakeState: 'queued',
      },
    });
    await flush();
    expect(textOf(action())).toBe('✓ Tea done');
    expect(vibrate).toHaveBeenCalledTimes(1);
    await advance(800);
    expect(screen.queryByTestId('waiting-card-015')).toBeNull();
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(onRefusal).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------
// 10 S10 (W-CARDS) — shake ice on the waiting-for-tea card (10 ux.md §3, §6 I9, I10; UX-AC-14, 15; D-68): the shake
// line "{shake_label} · {ice_label}" and the summary part "{shake_label}, {ice_label lower-cased}" when `ice_label` is a
// non-empty string; otherwise byte-identical. No new element, style or testID.
// Red before S10's code: the card shows "Vanilla" and says "Vanilla, tea …" without the ice.
// ---------------------------------------------------------------------------------------------
describe('WaitingForTeaCard — 10 S10 shake ice (UX-AC-14, 15)', () => {
  const withIce = (r: StaffQueueRow, ice: unknown): StaffQueueRow => ({ ...r, ice_label: ice }) as StaffQueueRow;
  const c = () => screen.getByTestId('waiting-card-012');

  it('UX-AC-14: ice "With ice" → line "Vanilla · With ice", summary "Token 0 1 2, E2E Member, Vanilla, with ice, tea in queue."', async () => {
    const view = await render(<Harness r={withIce(row({ tea_state: 'queued' }), 'With ice')} />);
    expect(within(c()).getByText('Vanilla · With ice')).toBeOnTheScreen();
    expect(within(c()).queryByText('Vanilla')).toBeNull();
    expect(screen.getByLabelText('Token 0 1 2, E2E Member, Vanilla, with ice, tea in queue.')).toBeOnTheScreen();
    await view.rerender(<Harness r={withIce(row(), 'Without ice')} />);
    expect(within(c()).getByText('Vanilla · Without ice')).toBeOnTheScreen();
    expect(screen.getByLabelText('Token 0 1 2, E2E Member, Vanilla, without ice, tea served.')).toBeOnTheScreen();
  });

  it('UX-AC-14: guest → "Token 0 1 5, guest, Vanilla, with ice, tea in queue."', async () => {
    await render(<Harness r={withIce(row({ visit_kind: 'guest', member_name: null, token_no: 15, tea_state: 'queued' }), 'With ice')} />);
    expect(within(screen.getByTestId('waiting-card-015')).getByText('Vanilla · With ice')).toBeOnTheScreen();
    expect(screen.getByLabelText('Token 0 1 5, guest, Vanilla, with ice, tea in queue.')).toBeOnTheScreen();
  });

  it('UX-AC-15: ice_label null, empty or absent → "Vanilla" and the summary exactly as today', async () => {
    for (const r of [withIce(row({ tea_state: 'queued' }), null), withIce(row({ tea_state: 'queued' }), ''), row({ tea_state: 'queued' })]) {
      const view = await render(<Harness r={r} />);
      expect(within(c()).getByText('Vanilla')).toBeOnTheScreen();
      expect(screen.getByLabelText('Token 0 1 2, E2E Member, Vanilla, tea in queue.')).toBeOnTheScreen();
      expect(within(c()).queryByText(/ice/i, { includeHiddenElements: true })).toBeNull();
      await view.unmount();
    }
  });

  it('UX-AC-24: the ice line keeps the plain line\'s style and wraps (no numberOfLines)', async () => {
    const view = await render(<Harness r={row({ tea_state: 'queued' })} />);
    const plain = StyleSheet.flatten(within(c()).getByText('Vanilla').props.style as never);
    await view.rerender(<Harness r={withIce(row({ tea_state: 'queued' }), 'With ice')} />);
    const line = within(c()).getByText('Vanilla · With ice');
    expect(StyleSheet.flatten(line.props.style as never)).toEqual(plain);
    expect(line.props.numberOfLines).toBeUndefined();
  });
});

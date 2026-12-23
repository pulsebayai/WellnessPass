// 11 B2 (batch W-B-QUEUE) — `ElsewhereLine`: "your token is on the other tab / at another centre" (ux §2c 2, §2i row 4,
// §7 queue.elsewhere; UX-AC-6 component part, UX-AC-21 "Go to Shake" size; plan B2).
// Contract (tester, B2; [open→pinned] = props the plan left open):
//   - Named export of apps/mobile/src/components/queue/ElsewhereLine.tsx. [open→pinned] Props, one of:
//       { kind: 'tea' | 'shake', tokenNo: number, state: 'preparing' | 'ready', onGoTo(): void }   (same centre)
//       { otherCenter: string }                                                                 (another centre)
//   - Same centre: one Text "Your token: {Tea|Shake} {012} · {Preparing|Ready}" (token via `formatToken`, state = the
//     staff pill label) and one text button "Go to {Tea|Shake}": role button, testID `queue-goto-mine`, accessibility-
//     Label "Go to your {tea|shake} token {0 1 2}" (digits spaced as every token label), ≥ 48 dp high, 1 press →
//     `onGoTo()` once. The row is a card: paper fill, a `colors.line` border (ux §2c 2).
//   - Another centre: one Text "You have an open token at {center}." and no button.
//   - Texts wrap (no `numberOfLines`).
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { StyleSheet } from 'react-native';
import { colors } from '../../lib/theme';

// Loaded through jest so the suite type-checks before the module exists (red = "Cannot find module './ElsewhereLine'").
type ElsewhereLineProps =
  | { kind: 'tea' | 'shake'; tokenNo: number; state: 'preparing' | 'ready'; onGoTo(): void }
  | { otherCenter: string };
const { ElsewhereLine } = jest.requireActual<{ ElsewhereLine: ComponentType<ElsewhereLineProps> }>('./ElsewhereLine');

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const ancestors = (el: unknown): HostNode[] => {
  const out: HostNode[] = [];
  let n = (el as HostNode).parent;
  while (n) {
    out.push(n);
    n = n.parent;
  }
  return out;
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ElsewhereLine (ux §2c 2)', () => {
  it.each([
    ['shake', 20, 'ready', 'Your token: Shake 020 · Ready', 'Go to Shake', 'Go to your shake token 0 2 0'],
    ['tea', 7, 'preparing', 'Your token: Tea 007 · Preparing', 'Go to Tea', 'Go to your tea token 0 0 7'],
    ['shake', 1234, 'preparing', 'Your token: Shake 1234 · Preparing', 'Go to Shake', 'Go to your shake token 1 2 3 4'],
  ] as const)('%s %s %s → "%s" + "%s"', async (kind, tokenNo, state, line, button, spoken) => {
    const onGoTo = jest.fn();
    await render(<ElsewhereLine kind={kind} tokenNo={tokenNo} state={state} onGoTo={onGoTo} />);
    const text = screen.getByText(line);
    expect(text.props.numberOfLines ?? 0).toBe(0);
    const go = screen.getByTestId('queue-goto-mine');
    expect(go.props.accessibilityRole).toBe('button');
    expect(go.props.accessibilityLabel).toBe(spoken);
    expect(screen.getByText(button)).toBeOnTheScreen();
    expect(ancestors(screen.getByText(button))).toContain(go as unknown as HostNode);
    expect(Number(flat(go).minHeight ?? flat(go).height ?? 0)).toBeGreaterThanOrEqual(48);
    await fireEvent.press(go);
    expect(onGoTo).toHaveBeenCalledTimes(1);
  });

  it('row card: paper fill, line border', async () => {
    await render(<ElsewhereLine kind="shake" tokenNo={20} state="ready" onGoTo={jest.fn()} />);
    const text = screen.getByText('Your token: Shake 020 · Ready');
    const card = ancestors(text).find((n) => flat(n).borderColor === colors.line);
    expect(card).toBeDefined();
    expect(flat(card).backgroundColor).toBe(colors.paper);
    expect(Number(flat(card).borderWidth ?? 0)).toBeGreaterThanOrEqual(1);
  });

  it('another centre → "You have an open token at {center}." and no button', async () => {
    await render(<ElsewhereLine otherCenter="E2E Center B" />);
    expect(screen.getByText('You have an open token at E2E Center B.')).toBeOnTheScreen();
    expect(screen.queryByTestId('queue-goto-mine')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});

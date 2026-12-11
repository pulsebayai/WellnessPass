// 05 B4a — `CounterTabBar` (spec UX §2a 7, §2b, §0 8; plan B4a; UX-AC-7 badges, UX-AC-23 tab part).
// Contract (tester, B4a; [open→pinned] = a detail the plan left open):
//   - `CounterTabBar({ selected, teaCount, shakeCount, onSelect })` (named export, components/queue/CounterTabBar.tsx).
//   - [open→pinned] Optional `waitingCount?: number` (P-18 allows optional props): the Shake tab's accessible label
//     "Shake counter, {n} orders, {w} waiting for tea" when waitingCount > 0; omitted or 0 → "Shake counter, {n}
//     orders". The visible badge is always `shakeCount` (the screen passes queued + preparing; waiting excluded).
//   - Container `accessibilityRole="tablist"`; each tab `accessibilityRole="tab"` with testID `queue-tab-tea` /
//     `queue-tab-shake` on that same element, `accessibilityState.selected` on the selected one, label "Tea counter,
//     {n} orders"; visible text one Text each: "Tea · {n}" / "Shake · {n}" with `maxFontSizeMultiplier` 1.3; tab
//     `minHeight` ≥ 64.
//   - Selected = bold label (fontWeight 'bold' or ≥ 700) + a 3 dp underline somewhere in the tab's subtree (a
//     `borderTopWidth`/`borderBottomWidth` ≥ 3, or a 3 dp high filled bar) + selected state; the unselected tab has
//     none of these (never colour alone).
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { CounterTabBar } from './CounterTabBar';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const subtree = (el: unknown): HostNode[] => {
  const out: HostNode[] = [];
  const walk = (n: HostNode | string) => {
    if (typeof n === 'string') return;
    out.push(n);
    n.children.forEach(walk);
  };
  walk(el as HostNode);
  return out;
};
const isBold = (w: unknown) => w === 'bold' || Number(w) >= 700;
const hasUnderline = (tab: unknown) =>
  subtree(tab).some((n) => {
    const st = flat(n);
    return (
      Number(st.borderTopWidth ?? 0) >= 3 ||
      Number(st.borderBottomWidth ?? 0) >= 3 ||
      (Number(st.height ?? 0) >= 3 && Number(st.height) <= 4 && st.backgroundColor !== undefined && st.backgroundColor !== 'transparent')
    );
  });
const tab = (kind: 'tea' | 'shake') => screen.getByTestId(`queue-tab-${kind}`);

describe('CounterTabBar (UX §2a 7, §2b)', () => {
  it('badges = the counts passed (Shake excludes waiting)', async () => {
    const onSelect = jest.fn();
    const view = await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} waitingCount={1} onSelect={onSelect} />);
    expect(screen.getByText('Tea · 3')).toBeOnTheScreen();
    expect(screen.getByText('Shake · 2')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 orders');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 2 orders, 1 waiting for tea');

    await view.rerender(<CounterTabBar selected="tea" teaCount={0} shakeCount={4} onSelect={onSelect} />);
    expect(screen.getByText('Tea · 0')).toBeOnTheScreen();
    expect(screen.getByText('Shake · 4')).toBeOnTheScreen();
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 4 orders');

    await fireEvent.press(tab('shake'));
    expect(onSelect).toHaveBeenLastCalledWith('shake');
    await fireEvent.press(tab('tea'));
    expect(onSelect).toHaveBeenLastCalledWith('tea');
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('tablist/tab roles, selected = bold + underline + selected state', async () => {
    const view = await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} onSelect={jest.fn()} />);
    expect(screen.getByRole('tablist')).toBeOnTheScreen();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    expect(tabs).toContain(tab('tea'));
    expect(tabs).toContain(tab('shake'));

    const check = (on: 'tea' | 'shake', off: 'tea' | 'shake', onText: string, offText: string) => {
      expect(tab(on).props.accessibilityState?.selected).toBe(true);
      expect(tab(off).props.accessibilityState?.selected ?? false).toBe(false);
      expect(isBold(flat(screen.getByText(onText)).fontWeight)).toBe(true);
      expect(isBold(flat(screen.getByText(offText)).fontWeight)).toBe(false);
      expect(hasUnderline(tab(on))).toBe(true);
      expect(hasUnderline(tab(off))).toBe(false);
    };
    check('tea', 'shake', 'Tea · 3', 'Shake · 2');

    await view.rerender(<CounterTabBar selected="shake" teaCount={3} shakeCount={2} onSelect={jest.fn()} />);
    check('shake', 'tea', 'Shake · 2', 'Tea · 3');
  });

  it('labels maxFontSizeMultiplier 1.3, ≥ 64 dp', async () => {
    await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} onSelect={jest.fn()} />);
    expect(screen.getByText('Tea · 3').props.maxFontSizeMultiplier).toBe(1.3);
    expect(screen.getByText('Shake · 2').props.maxFontSizeMultiplier).toBe(1.3);
    for (const kind of ['tea', 'shake'] as const) {
      const st = flat(tab(kind));
      expect(Number(st.minHeight ?? 0)).toBeGreaterThanOrEqual(64);
      // Grows with the font rather than truncating: a minimum, not a fixed height.
      expect(st.height).toBeUndefined();
    }
  });
});

// 05 B4b — designer ruling B4b (spec §2f, UX-AC-18): optional `countsKnown?: boolean` (default true). `false` →
// visible text "Tea" / "Shake", labels "Tea counter" / "Shake counter"; teaCount/shakeCount/waitingCount ignored.
describe('CounterTabBar — countsKnown={false} (designer ruling B4b, UX-AC-18)', () => {
  it('count-less text and labels, no "·"; counts and waitingCount ignored', async () => {
    await render(<CounterTabBar selected="tea" teaCount={0} shakeCount={4} waitingCount={2} countsKnown={false} onSelect={jest.fn()} />);
    expect(screen.getByText('Tea')).toBeOnTheScreen();
    expect(screen.getByText('Shake')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter');
    expect(screen.queryAllByText(/·/)).toHaveLength(0);
    expect(screen.queryByText(/\d/)).toBeNull();
  });

  it('selected state and onSelect still work; ≥ 64 dp; default (prop omitted) keeps the counts', async () => {
    const onSelect = jest.fn();
    const view = await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} countsKnown={false} onSelect={onSelect} />);
    expect(tab('tea').props.accessibilityState?.selected).toBe(true);
    expect(tab('shake').props.accessibilityState?.selected ?? false).toBe(false);
    expect(isBold(flat(screen.getByText('Tea')).fontWeight)).toBe(true);
    expect(hasUnderline(tab('tea'))).toBe(true);
    expect(hasUnderline(tab('shake'))).toBe(false);
    for (const kind of ['tea', 'shake'] as const) {
      expect(Number(flat(tab(kind)).minHeight ?? 0)).toBeGreaterThanOrEqual(64);
    }
    await fireEvent.press(tab('shake'));
    expect(onSelect).toHaveBeenLastCalledWith('shake');
    await fireEvent.press(tab('tea'));
    expect(onSelect).toHaveBeenLastCalledWith('tea');
    expect(onSelect).toHaveBeenCalledTimes(2);

    await view.rerender(<CounterTabBar selected="shake" teaCount={3} shakeCount={2} countsKnown={false} onSelect={onSelect} />);
    expect(tab('shake').props.accessibilityState?.selected).toBe(true);
    expect(isBold(flat(screen.getByText('Shake')).fontWeight)).toBe(true);

    await view.rerender(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} countsKnown onSelect={onSelect} />);
    expect(screen.getByText('Tea · 3')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 orders');
  });
});

// 05 B4a — `CounterTabBar` (spec UX §2a 7, §2b, §0 8; plan B4a; UX-AC-7 badges, UX-AC-23 tab part).
// 11 B2 (E-16, owner-approved 21 Dec 18:59: "CounterTabBar.test.tsx (2 → 3 tabs, 'orders' → 'tokens')"; ux §2a 8, §2b,
// §7 queue.tabs; UX-AC-20 tab part, UX-AC-21 tab part, UX-AC-23 tab part). Every 05 assertion is kept for the Tea and
// Shake tabs with the 11 words; the Post-serve tab gets the same checks. The 05 Shake-label "… waiting for tea" part
// goes (ux §2b: the 05 "Waiting for tea" section is replaced by the Post-serve tab, which carries that count itself).
// Contract (tester, B2; [open→pinned] = a detail the plan left open):
//   - `CounterTabBar({ selected, teaCount, shakeCount, postServeCount, countsKnown?, onSelect })` (named export,
//     components/queue/CounterTabBar.tsx); `selected` and `onSelect`'s argument ∈ 'tea' | 'shake' | 'postserve'
//     [open→pinned]; `postServeCount` = served teas whose shake is locked (the screen passes it).
//   - Container `accessibilityRole="tablist"`; exactly three tabs in this order, each `accessibilityRole="tab"` with
//     testID `queue-tab-tea` / `queue-tab-shake` / `queue-tab-postserve` on that same element,
//     `accessibilityState.selected` on the selected one; visible text one Text each: "Tea · {n}" / "Shake · {n}" /
//     "Post-serve · {n}" with `maxFontSizeMultiplier` 1.3 and no `numberOfLines` (wraps at 320 dp / 200 %); labels
//     "Tea counter, {n} tokens" / "Shake counter, {n} tokens" / "Post-serve, {n} teas waiting for Tea done" (ux §7).
//   - Selected = bold label (fontWeight 'bold' or ≥ 700) + a 3 dp underline somewhere in the tab's subtree + selected
//     state; the unselected tabs have none of these (never colour alone). Tab `minHeight` ≥ 64, no fixed height, each a
//     third of the width (`flex: 1` or `flexGrow: 1`).
//   - `countsKnown={false}` (05 B4b ruling kept): text "Tea" / "Shake" / "Post-serve", labels "Tea counter" / "Shake
//     counter" / "Post-serve", counts ignored.
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';
import { CounterTabBar as CounterTabBarImpl } from './CounterTabBar';

// The 11 props (the 05 component type has two tabs): cast once so the suite type-checks before the builder widens it.
type Tab = 'tea' | 'shake' | 'postserve';
type BarProps = {
  selected: Tab;
  teaCount: number;
  shakeCount: number;
  postServeCount: number;
  countsKnown?: boolean;
  onSelect(kind: Tab): void;
};
const CounterTabBar = CounterTabBarImpl as unknown as (p: BarProps) => ReactElement;

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const TABS: readonly Tab[] = ['tea', 'shake', 'postserve'];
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
const tab = (kind: Tab) => screen.getByTestId(`queue-tab-${kind}`);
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

describe('CounterTabBar (UX §2a 8, §2b)', () => {
  it('badges = the counts passed; labels speak tokens / teas waiting for Tea done', async () => {
    const onSelect = jest.fn();
    const view = await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} postServeCount={4} onSelect={onSelect} />);
    expect(screen.getByText('Tea · 3')).toBeOnTheScreen();
    expect(screen.getByText('Shake · 2')).toBeOnTheScreen();
    expect(screen.getByText('Post-serve · 4')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 tokens');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 2 tokens');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve, 4 teas waiting for Tea done');
    // No 05 words left: no "orders", no "waiting for tea" on the Shake tab.
    expect(String(tab('shake').props.accessibilityLabel)).not.toMatch(/waiting for tea|orders/);
    expect(String(tab('tea').props.accessibilityLabel)).not.toMatch(/orders/);

    await view.rerender(<CounterTabBar selected="tea" teaCount={0} shakeCount={5} postServeCount={0} onSelect={onSelect} />);
    expect(screen.getByText('Tea · 0')).toBeOnTheScreen();
    expect(screen.getByText('Shake · 5')).toBeOnTheScreen();
    expect(screen.getByText('Post-serve · 0')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 0 tokens');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 5 tokens');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve, 0 teas waiting for Tea done');

    await fireEvent.press(tab('shake'));
    expect(onSelect).toHaveBeenLastCalledWith('shake');
    await fireEvent.press(tab('postserve'));
    expect(onSelect).toHaveBeenLastCalledWith('postserve');
    await fireEvent.press(tab('tea'));
    expect(onSelect).toHaveBeenLastCalledWith('tea');
    expect(onSelect).toHaveBeenCalledTimes(3);
  });

  // 11 B9 reviewer N-4, designer ruling d3d99fd (ux §2b, §7 queue.tabs / queue.plural): the spoken labels use the
  // singular noun at n = 1 and the plural for every other n, 0 included; the visible badges have no noun.
  it.each([
    [0, 'Tea counter, 0 tokens', 'Shake counter, 0 tokens', 'Post-serve, 0 teas waiting for Tea done'],
    [1, 'Tea counter, 1 token', 'Shake counter, 1 token', 'Post-serve, 1 tea waiting for Tea done'],
    [2, 'Tea counter, 2 tokens', 'Shake counter, 2 tokens', 'Post-serve, 2 teas waiting for Tea done'],
  ] as const)('B9 N-4: n = %d → "%s" / "%s" / "%s"; badges unchanged', async (n, tea, shake, post) => {
    await render(<CounterTabBar selected="tea" teaCount={n} shakeCount={n} postServeCount={n} onSelect={jest.fn()} />);
    expect(tab('tea').props.accessibilityLabel).toBe(tea);
    expect(tab('shake').props.accessibilityLabel).toBe(shake);
    expect(tab('postserve').props.accessibilityLabel).toBe(post);
    expect(screen.getByText(`Tea · ${n}`)).toBeOnTheScreen();
    expect(screen.getByText(`Shake · ${n}`)).toBeOnTheScreen();
    expect(screen.getByText(`Post-serve · ${n}`)).toBeOnTheScreen();
  });

  it('B9 N-4: mixed counts (1, 2, 1) → each tab picks its own noun', async () => {
    await render(<CounterTabBar selected="shake" teaCount={1} shakeCount={2} postServeCount={1} onSelect={jest.fn()} />);
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 1 token');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter, 2 tokens');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve, 1 tea waiting for Tea done');
  });

  it('tablist with exactly three tabs in order Tea, Shake, Post-serve; selected = bold + underline + selected state', async () => {
    const view = await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} postServeCount={4} onSelect={jest.fn()} />);
    const list = screen.getByRole('tablist');
    expect(list).toBeOnTheScreen();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    for (const k of TABS) expect(tabs).toContain(tab(k));
    const ord = orderOf(list);
    expect(ord(tab('tea'))).toBeLessThan(ord(tab('shake')));
    expect(ord(tab('shake'))).toBeLessThan(ord(tab('postserve')));

    const texts: Record<Tab, string> = { tea: 'Tea · 3', shake: 'Shake · 2', postserve: 'Post-serve · 4' };
    const check = (on: Tab) => {
      for (const k of TABS) {
        const selected = k === on;
        expect(tab(k).props.accessibilityState?.selected ?? false).toBe(selected);
        expect(isBold(flat(screen.getByText(texts[k])).fontWeight)).toBe(selected);
        expect(hasUnderline(tab(k))).toBe(selected);
      }
    };
    check('tea');
    await view.rerender(<CounterTabBar selected="shake" teaCount={3} shakeCount={2} postServeCount={4} onSelect={jest.fn()} />);
    check('shake');
    await view.rerender(<CounterTabBar selected="postserve" teaCount={3} shakeCount={2} postServeCount={4} onSelect={jest.fn()} />);
    check('postserve');
  });

  it('labels maxFontSizeMultiplier 1.3 and wrap; tabs ≥ 64 dp, no fixed height, a third each', async () => {
    await render(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} postServeCount={4} onSelect={jest.fn()} />);
    for (const text of ['Tea · 3', 'Shake · 2', 'Post-serve · 4']) {
      expect(screen.getByText(text).props.maxFontSizeMultiplier).toBe(1.3);
      expect(screen.getByText(text).props.numberOfLines ?? 0).toBe(0);
      expect(screen.getByText(text).props.ellipsizeMode).toBeUndefined();
    }
    for (const kind of TABS) {
      const st = flat(tab(kind));
      expect(Number(st.minHeight ?? 0)).toBeGreaterThanOrEqual(64);
      // Grows with the font rather than truncating: a minimum, not a fixed height.
      expect(st.height).toBeUndefined();
      expect(Number(st.flex ?? st.flexGrow ?? 0)).toBe(1);
    }
  });
});

// 05 B4b — designer ruling B4b (spec §2f, UX-AC-18): optional `countsKnown?: boolean` (default true). `false` →
// visible text "Tea" / "Shake" / "Post-serve" (11 B2: + the third tab), labels "Tea counter" / "Shake counter" /
// "Post-serve"; counts ignored.
describe('CounterTabBar — countsKnown={false} (designer ruling B4b, UX-AC-18)', () => {
  it('count-less text and labels, no "·"; counts ignored', async () => {
    await render(<CounterTabBar selected="tea" teaCount={0} shakeCount={4} postServeCount={2} countsKnown={false} onSelect={jest.fn()} />);
    expect(screen.getByText('Tea')).toBeOnTheScreen();
    expect(screen.getByText('Shake')).toBeOnTheScreen();
    expect(screen.getByText('Post-serve')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter');
    expect(tab('shake').props.accessibilityLabel).toBe('Shake counter');
    expect(tab('postserve').props.accessibilityLabel).toBe('Post-serve');
    expect(screen.queryAllByText(/·/)).toHaveLength(0);
    expect(screen.queryByText(/\d/)).toBeNull();
  });

  it('selected state and onSelect still work; ≥ 64 dp; default (prop omitted) keeps the counts', async () => {
    const onSelect = jest.fn();
    const view = await render(
      <CounterTabBar selected="tea" teaCount={3} shakeCount={2} postServeCount={1} countsKnown={false} onSelect={onSelect} />,
    );
    expect(tab('tea').props.accessibilityState?.selected).toBe(true);
    expect(tab('shake').props.accessibilityState?.selected ?? false).toBe(false);
    expect(tab('postserve').props.accessibilityState?.selected ?? false).toBe(false);
    expect(isBold(flat(screen.getByText('Tea')).fontWeight)).toBe(true);
    expect(hasUnderline(tab('tea'))).toBe(true);
    expect(hasUnderline(tab('shake'))).toBe(false);
    expect(hasUnderline(tab('postserve'))).toBe(false);
    for (const kind of TABS) {
      expect(Number(flat(tab(kind)).minHeight ?? 0)).toBeGreaterThanOrEqual(64);
    }
    await fireEvent.press(tab('shake'));
    expect(onSelect).toHaveBeenLastCalledWith('shake');
    await fireEvent.press(tab('postserve'));
    expect(onSelect).toHaveBeenLastCalledWith('postserve');
    await fireEvent.press(tab('tea'));
    expect(onSelect).toHaveBeenLastCalledWith('tea');
    expect(onSelect).toHaveBeenCalledTimes(3);

    await view.rerender(<CounterTabBar selected="postserve" teaCount={3} shakeCount={2} postServeCount={1} countsKnown={false} onSelect={onSelect} />);
    expect(tab('postserve').props.accessibilityState?.selected).toBe(true);
    expect(isBold(flat(screen.getByText('Post-serve')).fontWeight)).toBe(true);

    await view.rerender(<CounterTabBar selected="tea" teaCount={3} shakeCount={2} postServeCount={2} countsKnown onSelect={onSelect} />);
    expect(screen.getByText('Tea · 3')).toBeOnTheScreen();
    expect(tab('tea').props.accessibilityLabel).toBe('Tea counter, 3 tokens');
    expect(screen.getByText('Post-serve · 2')).toBeOnTheScreen();
  });
});

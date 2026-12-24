// 11 B2 (batch W-B-QUEUE) — `QueueFilter`: the "My queue" / "All" segmented control on the Tea and Shake tabs (ux §2a 5,
// §0 10, §7 queue.filter, §12 item 1; UX-AC-20 radiogroup part, UX-AC-21 filter part, UX-AC-23 filter part; plan B2).
// Contract (tester, B2; plan B2 interface `QueueFilter({ value: 'mine'|'all', onChange })`):
//   - Named export of apps/mobile/src/components/queue/QueueFilter.tsx.
//   - Container: `accessibilityRole="radiogroup"`, accessibilityLabel "Show"; it is an accessibility element (so the
//     role is exposed) or a plain View carrying the role. Two segments, in this order: "My queue" (testID
//     `queue-filter-mine`), "All" (testID `queue-filter-all`); each segment is the Pressable carrying the testID, role
//     `radio`, `accessibilityState.checked` true on the selected one only, accessibilityLabel = its text.
//   - Selected: green fill (`colors.green`), paper text (`colors.paper`), bold (≥ 700). Unselected: paper fill
//     (`colors.paper`), a green border (`borderColor` `colors.green`, `borderWidth` ≥ 1), ink text (`colors.ink`), not
//     bold. Selected differs by fill + bold + checked, never colour alone.
//   - Each segment ≥ 48 dp high (minHeight, no fixed height: it grows with the font); the two share the width
//     (`flex: 1` or `flexGrow: 1` on each). Labels wrap: no `numberOfLines`, no `ellipsizeMode`.
//   - Press on the unselected segment → `onChange(value)` once with that value; the component holds no state of its
//     own (the selection shown follows the `value` prop).
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentType } from 'react';
import { StyleSheet } from 'react-native';
import { colors } from '../../lib/theme';

// Loaded through jest so the suite type-checks before the module exists (red = "Cannot find module './QueueFilter'").
type QueueFilterProps = { value: 'mine' | 'all'; onChange(value: 'mine' | 'all'): void };
const { QueueFilter } = jest.requireActual<{ QueueFilter: ComponentType<QueueFilterProps> }>('./QueueFilter');

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const flat = (el: unknown) => (StyleSheet.flatten((el as HostNode).props.style as never) ?? {}) as Record<string, unknown>;
const isBold = (w: unknown) => w === 'bold' || Number(w) >= 700;
const seg = (v: 'mine' | 'all') => screen.getByTestId(`queue-filter-${v}`);
const label = (v: 'mine' | 'all') => screen.getByText(v === 'mine' ? 'My queue' : 'All');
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

beforeEach(() => {
  jest.clearAllMocks();
});

describe('QueueFilter (ux §2a 5)', () => {
  it('radiogroup "Show" with two radios in order: My queue, All', async () => {
    await render(<QueueFilter value="mine" onChange={jest.fn()} />);
    const group = screen.getByRole('radiogroup');
    expect(group.props.accessibilityLabel).toBe('Show');
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios).toContain(seg('mine'));
    expect(radios).toContain(seg('all'));
    expect(seg('mine').props.accessibilityLabel).toBe('My queue');
    expect(seg('all').props.accessibilityLabel).toBe('All');
    const ord = orderOf(ancestors(group).at(-1) ?? group);
    expect(ord(seg('mine'))).toBeLessThan(ord(seg('all')));
    expect(ancestors(seg('mine'))).toContain(group as unknown as HostNode);
    expect(ancestors(seg('all'))).toContain(group as unknown as HostNode);
  });

  it.each(['mine', 'all'] as const)('selected = %s: checked + green fill + paper bold text; the other paper fill, green border, ink, not bold', async (on) => {
    const off = on === 'mine' ? 'all' : 'mine';
    await render(<QueueFilter value={on} onChange={jest.fn()} />);
    expect(seg(on).props.accessibilityState?.checked).toBe(true);
    expect(seg(off).props.accessibilityState?.checked ?? false).toBe(false);

    expect(flat(seg(on)).backgroundColor).toBe(colors.green);
    expect(flat(label(on)).color).toBe(colors.paper);
    expect(isBold(flat(label(on)).fontWeight)).toBe(true);

    expect(flat(seg(off)).backgroundColor).toBe(colors.paper);
    expect(flat(seg(off)).borderColor).toBe(colors.green);
    expect(Number(flat(seg(off)).borderWidth ?? 0)).toBeGreaterThanOrEqual(1);
    expect(flat(label(off)).color).toBe(colors.ink);
    expect(isBold(flat(label(off)).fontWeight)).toBe(false);
  });

  it('segments ≥ 48 dp, grow with the font, share the width; labels wrap', async () => {
    await render(<QueueFilter value="mine" onChange={jest.fn()} />);
    for (const v of ['mine', 'all'] as const) {
      const st = flat(seg(v));
      expect(Number(st.minHeight ?? 0)).toBeGreaterThanOrEqual(48);
      expect(st.height).toBeUndefined();
      expect(Number(st.flex ?? st.flexGrow ?? 0)).toBeGreaterThanOrEqual(1);
      expect(label(v).props.numberOfLines ?? 0).toBe(0);
      expect(label(v).props.ellipsizeMode).toBeUndefined();
    }
  });

  it('press on the other segment → onChange(value) once; the shown selection follows the prop', async () => {
    const onChange = jest.fn();
    const view = await render(<QueueFilter value="mine" onChange={onChange} />);
    await fireEvent.press(seg('all'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('all');
    // No internal state: until the parent passes the new value, "My queue" stays checked.
    expect(seg('mine').props.accessibilityState?.checked).toBe(true);

    await view.rerender(<QueueFilter value="all" onChange={onChange} />);
    expect(seg('all').props.accessibilityState?.checked).toBe(true);
    expect(seg('mine').props.accessibilityState?.checked ?? false).toBe(false);
    await fireEvent.press(seg('mine'));
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith('mine');
  });
});

// 05 B3 (batch WB1) — shared `ConnectionStatusLine` (spec UX §2a 3, §8 copy deck `queue.status`, §9; plan B3;
// UX-AC-15 status-line part, UX-AC-23).
// Contract (tester, WB1):
//   - `ConnectionStatusLine({ status, lastOkAt, online, onRetry })` (named export, components/ConnectionStatusLine.tsx);
//     `status` is the `useStaffQueue` status, `lastOkAt` the ms time of the last good read, `online` the device state.
//   - Copy (exact; time = device-local "h:mm am|pm", lower case, no leading zero on the hour):
//       live (online)          "● Live · updated 10:42 am"
//       reconnecting (online)  "Reconnecting… · last updated 10:42 am"
//       stale (online)         "! Couldn't update. Last updated 10:42 am." + a "Try again" button (≥ 48 dp) → onRetry
//       offline (any status)   "Last updated 10:42 am" (no Try again)
//   - The glyphs ● and ! are hidden from TalkBack (and absent from any accessibilityLabel of the line).
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { ConnectionStatusLine } from './ConnectionStatusLine';

type Status = Parameters<typeof ConnectionStatusLine>[0]['status'];
type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null; children: Array<HostNode | string> };

const AT_1042 = new Date(2026, 11, 10, 10, 42, 7).getTime(); // device-local 10:42 am
const AT_1405 = new Date(2026, 11, 10, 14, 5, 0).getTime(); // device-local 2:05 pm
const AT_0007 = new Date(2026, 11, 10, 0, 7, 0).getTime(); // device-local 12:07 am

const renderLine = async (status: Status, lastOkAt: number | null, online = true) => {
  const onRetry = jest.fn();
  await render(<ConnectionStatusLine status={status} lastOkAt={lastOkAt} online={online} onRetry={onRetry} />);
  return onRetry;
};

const textIn = (n: HostNode): string => n.children.map((c) => (typeof c === 'string' ? c : textIn(c))).join(' ');
/** Every visible text on screen, in order, whitespace collapsed. */
const allText = () => textIn(screen.root as unknown as HostNode).replace(/\s+/g, ' ').trim();
const lineText = () => allText().replace(/\s*Try again\s*$/, '');
const hidden = (n: HostNode | null): boolean => {
  for (let x = n; x; x = x.parent) {
    if (x.props.importantForAccessibility === 'no' || x.props.importantForAccessibility === 'no-hide-descendants') return true;
    if (x.props.accessibilityElementsHidden === true || x.props['aria-hidden'] === true) return true;
  }
  return false;
};
const allNodes = (n: HostNode, out: HostNode[] = []): HostNode[] => {
  out.push(n);
  for (const c of n.children) if (typeof c !== 'string') allNodes(c, out);
  return out;
};
/** Glyphs are separate hidden Text nodes, and no accessibilityLabel speaks them. */
const expectGlyphHidden = (glyph: string) => {
  const nodes = allNodes(screen.root as unknown as HostNode);
  const holders = nodes.filter((n) => n.type === 'Text' && n.children.some((c) => typeof c === 'string' && c.includes(glyph)));
  expect(holders.length).toBeGreaterThan(0);
  for (const h of holders) {
    expect(textIn(h).trim()).toBe(glyph);
    expect(hidden(h)).toBe(true);
  }
  for (const n of nodes) expect(String(n.props.accessibilityLabel ?? '')).not.toContain(glyph);
};
const size = (el: { props: { style?: unknown } }) => {
  const st = (StyleSheet.flatten(el.props.style as never) ?? {}) as { minHeight?: number; height?: number };
  return Number(st.minHeight ?? st.height ?? 0);
};

describe('ConnectionStatusLine (UX §2a 3, queue.status)', () => {
  it('live / reconnecting / stale + Try again / offline copy exact', async () => {
    await renderLine('live', AT_1042);
    expect(lineText()).toBe('● Live · updated 10:42 am');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await screen.unmount();

    await renderLine('reconnecting', AT_1042);
    expect(lineText()).toBe('Reconnecting… · last updated 10:42 am');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await screen.unmount();

    const onRetry = await renderLine('stale', AT_1042);
    expect(lineText()).toBe("! Couldn't update. Last updated 10:42 am.");
    const retry = screen.getByRole('button', { name: 'Try again' });
    await fireEvent.press(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
    await screen.unmount();

    await renderLine('offline', AT_1042, false);
    expect(lineText()).toBe('Last updated 10:42 am');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await screen.unmount();

    // Offline wins over a stale or reconnecting status (the stale copy is shown only while online).
    for (const status of ['stale', 'reconnecting', 'live'] as Status[]) {
      await renderLine(status, AT_1042, false);
      expect(lineText()).toBe('Last updated 10:42 am');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      await screen.unmount();
    }
  });

  it('time "10:42 am" lowercase; Try again ≥ 48 dp; glyphs ● and ! not read', async () => {
    await renderLine('live', AT_1405);
    expect(lineText()).toBe('● Live · updated 2:05 pm');
    expectGlyphHidden('●');
    await screen.unmount();

    await renderLine('reconnecting', AT_0007);
    expect(lineText()).toBe('Reconnecting… · last updated 12:07 am');
    await screen.unmount();

    await renderLine('stale', AT_1042);
    expect(lineText()).toMatch(/10:42 am\.$/);
    expect(lineText()).not.toMatch(/AM|PM/);
    expectGlyphHidden('!');
    expect(size(screen.getByRole('button', { name: 'Try again' }))).toBeGreaterThanOrEqual(48);
  });
});

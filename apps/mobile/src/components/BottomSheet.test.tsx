// 05 B3 (batch WB1) — shared `BottomSheet` (spec UX §4 "Sheet component", §2h, §0 9; plan B3; UX-AC-25 component part).
// Contract (tester, WB1):
//   - `BottomSheet({ visible, title, onClose, busy?, returnFocusTo?, children })` (named export,
//     components/BottomSheet.tsx): an RN `Modal` (slide-up); title is a header (`accessibilityRole="header"`); a
//     "Close" button (`accessibilityRole="button"`, label "Close", ≥ 48 dp); children inside.
//   - Focus: on open, accessibility focus moves to the title with `AccessibilityInfo.sendAccessibilityEvent(<title
//     Text instance>, 'focus')` (the 04 mechanism); focus is trapped: the title, children and Close sit inside one
//     view with `accessibilityViewIsModal`. On close (Close or hardware back), focus returns with
//     `sendAccessibilityEvent(node, 'focus')` to the node `returnFocusTo` resolves to AT CLOSE TIME: `returnFocusTo` is a
//     ref (`.current`) or a getter; the test passes an object that is both, resolving to the trigger ("⋯") or, when
//     the trigger is gone, to the fallback (the card summary).
//   - Hardware back = the Modal's `onRequestClose` = Close. The scrim (`testID="bottom-sheet-scrim"`) closes the sheet
//     only when not `busy`; while `busy`, Close is disabled (`accessibilityState.disabled`) and Close, back and the
//     scrim call nothing (UX §4 Busy: "Keep and Close disabled").
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet, Text } from 'react-native';
import { BottomSheet } from './BottomSheet';

type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null };

let sendEvent: jest.SpyInstance;
beforeEach(() => {
  sendEvent = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => undefined);
  jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
});

/** Text of a focus target (a host component instance: string children, or its label). */
const textOfTarget = (t: unknown): string => {
  const props = (t as { props?: { children?: unknown; accessibilityLabel?: unknown } } | null)?.props;
  if (!props) return '';
  const out: string[] = [];
  const walk = (c: unknown) => {
    if (typeof c === 'string' || typeof c === 'number') out.push(String(c));
    else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(props.children);
  return out.join('') || String(props.accessibilityLabel ?? '');
};
const focusTargets = (): unknown[] => sendEvent.mock.calls.filter(([, type]) => type === 'focus').map(([t]) => t);
const size = (el: { props: { style?: unknown } }) => {
  const st = (StyleSheet.flatten(el.props.style as never) ?? {}) as { minHeight?: number; height?: number };
  return Number(st.minHeight ?? st.height ?? 0);
};
const modalOf = (el: unknown): HostNode | null => {
  let node = (el as HostNode).parent;
  while (node && node.type !== 'Modal') node = node.parent;
  return node;
};
const scrim = () => screen.getByTestId('bottom-sheet-scrim');

function Sheet(props: { onClose: () => void; busy?: boolean; visible?: boolean; children?: ReactNode }) {
  return (
    <BottomSheet visible={props.visible ?? true} title="Token 012" onClose={props.onClose} busy={props.busy}>
      {props.children ?? <Text>Cancel visit…</Text>}
    </BottomSheet>
  );
}

describe('BottomSheet (UX §4, UX-AC-25)', () => {
  it('title focused on open; back closes; scrim ignored while busy', async () => {
    const onClose = jest.fn();
    const view = await render(<Sheet onClose={onClose} />);
    const title = screen.getByRole('header', { name: 'Token 012' });
    expect(screen.getByText('Cancel visit…')).toBeOnTheScreen();
    await waitFor(() => expect(focusTargets().map(textOfTarget)).toContain('Token 012'));

    // Close button ≥ 48 dp.
    const close = screen.getByRole('button', { name: 'Close' });
    expect(size(close)).toBeGreaterThanOrEqual(48);
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Hardware back = onRequestClose = Close.
    const modal = modalOf(title);
    expect(modal).not.toBeNull();
    await fireEvent(modal as never, 'requestClose');
    expect(onClose).toHaveBeenCalledTimes(2);

    // Scrim closes when nothing is in flight.
    await fireEvent.press(scrim());
    expect(onClose).toHaveBeenCalledTimes(3);

    // Busy: scrim, Close and back do nothing; Close shows as disabled.
    await view.rerender(<Sheet onClose={onClose} busy />);
    await fireEvent.press(scrim());
    const busyClose = screen.getByRole('button', { name: 'Close' });
    expect(busyClose.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(busyClose);
    await fireEvent(modalOf(screen.getByRole('header', { name: 'Token 012' })) as never, 'requestClose');
    expect(onClose).toHaveBeenCalledTimes(3);

    // Not visible → nothing rendered.
    await view.rerender(<Sheet onClose={onClose} visible={false} />);
    expect(screen.queryByText('Token 012')).toBeNull();
  });

  it('focus trapped (accessibilityViewIsModal); on close focus returns to the trigger or the fallback', async () => {
    function Harness({ showTrigger }: { showTrigger: boolean }) {
      const [open, setOpen] = useState(true);
      const trigger = useRef<ComponentRef<typeof Text>>(null);
      const fallback = useRef<ComponentRef<typeof Text>>(null);
      // Both a ref and a getter, resolved at close time.
      const returnFocusTo = useMemo(() => {
        const get = () => trigger.current ?? fallback.current;
        Object.defineProperty(get, 'current', { get });
        return get;
      }, []);
      return (
        <>
          <Text ref={fallback}>Card summary</Text>
          {showTrigger ? <Text ref={trigger}>More for token 0 1 2</Text> : null}
          <BottomSheet visible={open} title="Token 012" onClose={() => setOpen(false)} returnFocusTo={returnFocusTo as never}>
            <Text>Cancel visit…</Text>
          </BottomSheet>
        </>
      );
    }

    // Trap: title, content and Close inside one accessibilityViewIsModal view.
    const first = await render(<Harness showTrigger />);
    const title = screen.getByRole('header', { name: 'Token 012' });
    let node: HostNode | null = (title as unknown as HostNode).parent;
    while (node && node.props.accessibilityViewIsModal !== true) node = node.parent;
    expect(node).not.toBeNull();
    const inside = (el: unknown) => {
      let n: HostNode | null = el as HostNode;
      while (n && n !== node) n = n.parent;
      return n === node;
    };
    expect(inside(screen.getByText('Cancel visit…'))).toBe(true);
    expect(inside(screen.getByRole('button', { name: 'Close' }))).toBe(true);
    expect(inside(screen.getByText('Card summary'))).toBe(false);

    // Close → focus back to the trigger.
    await waitFor(() => expect(focusTargets().map(textOfTarget)).toContain('Token 012'));
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(textOfTarget(focusTargets().at(-1))).toBe('More for token 0 1 2'));
    expect(screen.queryByText('Cancel visit…')).toBeNull();
    await first.unmount();

    // The trigger is gone while the sheet is open → focus goes to the fallback, via hardware back.
    sendEvent.mockClear();
    const second = await render(<Harness showTrigger />);
    await waitFor(() => expect(focusTargets().map(textOfTarget)).toContain('Token 012'));
    await second.rerender(<Harness showTrigger={false} />);
    await act(async () => undefined);
    await fireEvent(modalOf(screen.getByRole('header', { name: 'Token 012' })) as never, 'requestClose');
    await waitFor(() => expect(textOfTarget(focusTargets().at(-1))).toBe('Card summary'));
  });
});

// fix/05-bottom-inset (owner B9(g), Android 3-button navigation; #68 class): the sheet slides up to the bottom edge of
// an edge-to-edge window, so its last buttons ("Keep visit", "Sign out") sat under the system navigation bar.
// Contract: the sheet's content keeps its own bottom padding (32) AND adds `useSafeAreaInsets().bottom` below it
// (react-native-safe-area-context; dynamic: ~48 dp with buttons, 0 with gestures). Measured with `bottomClearance`
// (test-utils/bottomInset) on the last child: its marginBottom + paddingBottom/marginBottom of every ancestor
// (incl. the ScrollView's contentContainerStyle; a `SafeAreaView` with a bottom edge counts insets.bottom).
// Inset 48 → ≥ 32 + 48; inset 0 → ≤ 32 (no gap beyond today's design on gesture phones).
// Harness (appended; hoisted by babel-jest): the library's own jest mock, as in NotServedScreen.test.tsx.
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
import { bottomClearance as b9gClearance, NAV_BAR_DP as B9G_NAV, withInsets as b9gWithInsets } from '../test-utils/bottomInset';
describe('BottomSheet — content clears the Android navigation bar (owner B9(g), #68)', () => {
  const CONTENT_BASE = 32; // the sheet content's own paddingBottom before the fix
  const last = () => screen.getByTestId('b9g-last');
  const sheetWith = (bottom: number) =>
    b9gWithInsets(
      <Sheet onClose={jest.fn()}>
        <Text>Cancel visit…</Text>
        <Text testID="b9g-last">Keep visit</Text>
      </Sheet>,
      bottom,
    );

  it('3-button navigation (insets.bottom = 48): the last child sits ≥ 32 + 48 above the bottom edge', async () => {
    await render(sheetWith(B9G_NAV));
    expect(b9gClearance(last(), B9G_NAV)).toBeGreaterThanOrEqual(CONTENT_BASE + B9G_NAV);
  });

  it('gesture navigation (insets.bottom = 0): no gap beyond the design padding (≤ 32)', async () => {
    await render(sheetWith(0));
    expect(b9gClearance(last(), 0)).toBeLessThanOrEqual(CONTENT_BASE);
    expect(b9gClearance(last(), 0)).toBeGreaterThanOrEqual(CONTENT_BASE);
  });

  it('the clearance follows the inset (dynamic, not a fixed number): 48 → +48 over 0', async () => {
    const view = await render(sheetWith(B9G_NAV));
    const with48 = b9gClearance(last(), B9G_NAV);
    await view.rerender(sheetWith(0));
    const with0 = b9gClearance(last(), 0);
    expect(with48 - with0).toBeGreaterThanOrEqual(B9G_NAV);
  });
});

// 14-B B2 ruling R45 (F-5; plan-14B "Files that change" BottomSheet row): the sheet's RN `Modal` carries
// `accessibilityLabel={title}`, so on web the `div[role="dialog"]` has an accessible name (axe `aria-dialog-name`).
// Appended; the cases above are unchanged. The Modal is read as the host `Modal` element above the title
// (`modalOf`, as the hardware-back case does).
describe('BottomSheet — dialog name (14-B R45)', () => {
  it('the Modal is labelled with the sheet title, and follows a title change', async () => {
    const view = await render(<Sheet onClose={jest.fn()} />);
    const m1 = modalOf(screen.getByRole('header', { name: 'Token 012' }));
    expect(m1).not.toBeNull();
    expect(m1!.props.accessibilityLabel).toBe('Token 012');
    await view.rerender(
      <BottomSheet visible title="Add a guest" onClose={jest.fn()}>
        <Text>Cancel visit…</Text>
      </BottomSheet>,
    );
    expect(modalOf(screen.getByRole('header', { name: 'Add a guest' }))!.props.accessibilityLabel).toBe('Add a guest');
    await view.unmount();
  });
});

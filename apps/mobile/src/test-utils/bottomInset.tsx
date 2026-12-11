// fix/05-bottom-inset (owner B9(g) find on a real phone, #68): shared harness for the bottom safe-area contract.
// The app is edge-to-edge. On Android 3-button navigation the system nav bar (~48 dp) covers the bottom of the
// window; with gesture navigation the bottom inset is 0 (or a few dp). Bottom-anchored controls must clear
// `useSafeAreaInsets().bottom` from react-native-safe-area-context: a dynamic inset, never a fixed number.
//
// Each test file that uses this harness must mock the library with its own jest mock (hoisted per file):
//   jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
// so a `SafeAreaProvider` with `initialMetrics` supplies the insets (and `useSafeAreaInsets` works without one).
//
// Measure (implementation-tolerant): the bottom clearance of an element = its own marginBottom plus, for every host
// ancestor up to the render root, paddingBottom and marginBottom (incl. paddingVertical/padding, marginVertical/
// margin fallbacks and a ScrollView's `contentContainerStyle`); a `SafeAreaView` ancestor whose edges include
// "bottom" adds insets.bottom. The element's OWN padding is not counted, so an inset added inside a tab or button
// (which would put its pressable area under the nav bar) does not satisfy the contract.
import type { ReactElement } from 'react';
import { StyleSheet } from 'react-native';

export type HostNode = { type: string; props: Record<string, unknown>; parent: HostNode | null };

/** A typical Android 3-button navigation bar (the owner's phone) and the emulator's status bar. */
export const NAV_BAR_DP = 48;
export const STATUS_BAR_DP = 24;

export type Insets = { top: number; bottom: number; left: number; right: number };
export const insets = (bottom: number): Insets => ({ top: STATUS_BAR_DP, bottom, left: 0, right: 0 });

/** Wrap a screen in the mocked library's SafeAreaProvider with the given bottom inset (top = 24). */
export const withInsets = (el: ReactElement, bottom: number): ReactElement => {
  const { SafeAreaProvider } = jest.requireMock('react-native-safe-area-context') as {
    SafeAreaProvider: (p: { initialMetrics?: unknown; children?: unknown }) => ReactElement;
  };
  return (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 320, height: 640 }, insets: insets(bottom) }}>
      {el}
    </SafeAreaProvider>
  );
};

const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const flat = (style: unknown) => (StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;
const padB = (st: Record<string, unknown>) => num(st.paddingBottom ?? st.paddingVertical ?? st.padding);
const marB = (st: Record<string, unknown>) => num(st.marginBottom ?? st.marginVertical ?? st.margin);

export const ancestorsOf = (el: unknown): HostNode[] => {
  const out: HostNode[] = [];
  let n = (el as HostNode).parent;
  while (n) {
    out.push(n);
    n = n.parent;
  }
  return out;
};

const safeAreaBottom = (n: HostNode, inset: number): number => {
  if (!/SafeAreaView/.test(String(n.type))) return 0;
  const edges = n.props.edges as unknown;
  const hasBottom =
    edges == null ||
    (Array.isArray(edges)
      ? edges.includes('bottom')
      : typeof edges === 'object' && (edges as { bottom?: unknown }).bottom != null && (edges as { bottom?: unknown }).bottom !== 'off');
  return hasBottom ? inset : 0;
};

/** Space between the element's bottom edge and the bottom of the window, from styles (see header). */
export const bottomClearance = (el: unknown, inset: number): number => {
  let sum = marB(flat((el as HostNode).props.style));
  for (const n of ancestorsOf(el)) {
    const st = flat(n.props.style);
    sum += padB(st) + marB(st);
    // In the test renderer the ScrollView host (RCTScrollView) carries `contentContainerStyle` and its content View
    // has no style, so the content padding is counted once, here.
    if (n.props.contentContainerStyle != null) {
      const cc = flat(n.props.contentContainerStyle);
      sum += padB(cc) + marB(cc);
    }
    sum += safeAreaBottom(n, inset);
  }
  return sum;
};

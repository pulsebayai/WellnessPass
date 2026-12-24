import { useContext, useId } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { colors } from '../../lib/theme';
import { webTabProps } from '../../lib/webProps';

// Counter tab bar (05 UX §2a 7, §2b, §0 8; 11 B2 ux §2a 8, §2b): fixed at the bottom of the Queue, three third-width
// tabs ≥ 64 dp that grow with the font (minHeight, no fixed height). Selected: green fill, paper text, bold and a 3 dp
// top underline plus `accessibilityState.selected` (never colour alone). Badges are the counts the screen passes.

export type CounterTab = 'tea' | 'shake' | 'postserve';
const TABS: readonly CounterTab[] = ['tea', 'shake', 'postserve'];

type Props = {
  selected: CounterTab;
  teaCount: number;
  shakeCount: number;
  /** Served teas whose shake is still locked (the Post-serve tab). */
  postServeCount: number;
  /** false before the screen's first good read (05 B4b designer ruling, §2f): "Tea" / "Shake" / "Post-serve", no counts. */
  countsKnown?: boolean;
  onSelect(kind: CounterTab): void;
};

export function CounterTabBar({ selected, teaCount, shakeCount, postServeCount, countsKnown = true, onSelect }: Props) {
  // Edge-to-edge: on Android 3-button navigation the system nav bar covers the window bottom (owner B9(g), #68). The bar
  // pads itself by the dynamic bottom inset (0 with gesture navigation), so the tabs keep their own size above it.
  // The provider is ExpoRoot's SafeAreaProvider; without one (bare component renders) the inset is 0.
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const groupId = useId();
  const selectedIndex = TABS.indexOf(selected);
  return (
    // `accessible` makes the bar an accessibility element so its tablist role is exposed; the tabs stay focusable.
    <View accessible accessibilityRole="tablist" style={[s.bar, { paddingBottom: bottomInset }]}>
      <Tab
        kind="tea"
        tab={{ groupId, index: 0, selectedIndex, count: 3, onSelect: (j) => onSelect(TABS[j]!) }}
        selected={selected === 'tea'}
        text={countsKnown ? `Tea · ${teaCount}` : 'Tea'}
        label={countsKnown ? `Tea counter, ${teaCount} ${teaCount === 1 ? 'token' : 'tokens'}` : 'Tea counter'}
        onSelect={onSelect}
      />
      <Tab
        kind="shake"
        tab={{ groupId, index: 1, selectedIndex, count: 3, onSelect: (j) => onSelect(TABS[j]!) }}
        selected={selected === 'shake'}
        text={countsKnown ? `Shake · ${shakeCount}` : 'Shake'}
        label={countsKnown ? `Shake counter, ${shakeCount} ${shakeCount === 1 ? 'token' : 'tokens'}` : 'Shake counter'}
        onSelect={onSelect}
      />
      <Tab
        kind="postserve"
        tab={{ groupId, index: 2, selectedIndex, count: 3, onSelect: (j) => onSelect(TABS[j]!) }}
        selected={selected === 'postserve'}
        text={countsKnown ? `Post-serve · ${postServeCount}` : 'Post-serve'}
        label={countsKnown ? `Post-serve, ${postServeCount} ${postServeCount === 1 ? 'tea' : 'teas'} waiting for Tea done` : 'Post-serve'}
        onSelect={onSelect}
      />
    </View>
  );
}

function Tab({ kind, tab, selected, text, label, onSelect }: { kind: CounterTab; tab: Parameters<typeof webTabProps>[0]; selected: boolean; text: string; label: string; onSelect(kind: CounterTab): void }) {
  return (
    <Pressable
      testID={`queue-tab-${kind}`}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={() => onSelect(kind)}
      style={[s.tab, selected ? s.tabOn : s.tabOff]}
      {...webTabProps(tab)}
    >
      <Text maxFontSizeMultiplier={1.3} style={[s.text, selected ? s.textOn : s.textOff]}>
        {text}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.paper },
  tab: { flex: 1, minHeight: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 8 },
  tabOn: { backgroundColor: colors.green, borderTopWidth: 3, borderTopColor: colors.lime },
  tabOff: { backgroundColor: colors.paper },
  text: { fontSize: 18, textAlign: 'center' },
  textOn: { color: colors.paper, fontWeight: '700' },
  textOff: { color: colors.ink, fontWeight: '400' },
});

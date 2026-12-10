import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../../lib/theme';

// Counter tab bar (05 UX §2a 7, §2b, §0 8): fixed at the bottom of the Queue, two half-width tabs ≥ 64 dp that grow
// with the font (minHeight, no fixed height). Selected: green fill, paper text, bold and a 3 dp top underline plus
// `accessibilityState.selected` (never colour alone). Badges are the counts the screen passes; the Shake badge
// excludes "Waiting for tea", which is spoken in the Shake tab's label only.

type Kind = 'tea' | 'shake';

type Props = {
  selected: Kind;
  teaCount: number;
  shakeCount: number;
  /** Visits whose shake waits for tea (spoken in the Shake label when > 0; never in the badge). */
  waitingCount?: number;
  onSelect(kind: Kind): void;
};

export function CounterTabBar({ selected, teaCount, shakeCount, waitingCount = 0, onSelect }: Props) {
  const shakeLabel =
    waitingCount > 0
      ? `Shake counter, ${shakeCount} orders, ${waitingCount} waiting for tea`
      : `Shake counter, ${shakeCount} orders`;
  return (
    // `accessible` makes the bar an accessibility element so its tablist role is exposed; the tabs stay focusable.
    <View accessible accessibilityRole="tablist" style={s.bar}>
      <Tab kind="tea" selected={selected === 'tea'} text={`Tea · ${teaCount}`} label={`Tea counter, ${teaCount} orders`} onSelect={onSelect} />
      <Tab kind="shake" selected={selected === 'shake'} text={`Shake · ${shakeCount}`} label={shakeLabel} onSelect={onSelect} />
    </View>
  );
}

function Tab({ kind, selected, text, label, onSelect }: { kind: Kind; selected: boolean; text: string; label: string; onSelect(kind: Kind): void }) {
  return (
    <Pressable
      testID={`queue-tab-${kind}`}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={() => onSelect(kind)}
      style={[s.tab, selected ? s.tabOn : s.tabOff]}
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

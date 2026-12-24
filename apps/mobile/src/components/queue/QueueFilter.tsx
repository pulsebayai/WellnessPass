import { useId } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../../lib/theme';
import { webRadioProps } from '../../lib/webProps';

// 11 B2 (ux §2a 5, §12 item 1): "My queue" / "All" segmented radiogroup "Show". Controlled: the selection shown is
// the `value` prop. Selected = green fill + paper bold text + checked; unselected = paper fill, green border, ink.

export type QueueFilterValue = 'mine' | 'all';

const SEGMENTS: ReadonlyArray<{ value: QueueFilterValue; text: string }> = [
  { value: 'mine', text: 'My queue' },
  { value: 'all', text: 'All' },
];

export function QueueFilter({ value, onChange }: { value: QueueFilterValue; onChange(value: QueueFilterValue): void }) {
  const groupId = useId();
  const selectedIndex = SEGMENTS.findIndex((x) => x.value === value);
  return (
    <View accessible accessibilityRole="radiogroup" accessibilityLabel="Show" style={s.group}>
      {SEGMENTS.map((seg, i) => {
        const on = seg.value === value;
        return (
          <Pressable
            key={seg.value}
            testID={`queue-filter-${seg.value}`}
            accessibilityRole="radio"
            accessibilityLabel={seg.text}
            accessibilityState={{ checked: on }}
            onPress={() => {
              if (!on) onChange(seg.value);
            }}
            style={[s.segment, on ? s.on : s.off]}
            {...webRadioProps({
              groupId,
              index: i,
              selectedIndex,
              count: SEGMENTS.length,
              onSelect: (j) => {
                if (SEGMENTS[j]!.value !== value) onChange(SEGMENTS[j]!.value);
              },
            })}
          >
            <Text style={[s.text, on ? s.onText : s.offText]}>{seg.text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  group: { flexDirection: 'row', gap: 8 },
  segment: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.input,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  on: { backgroundColor: colors.green, borderColor: colors.green },
  off: { backgroundColor: colors.paper, borderColor: colors.green },
  text: { fontSize: 16, textAlign: 'center' },
  onText: { color: colors.paper, fontWeight: '700' },
  offText: { color: colors.ink, fontWeight: '400' },
});

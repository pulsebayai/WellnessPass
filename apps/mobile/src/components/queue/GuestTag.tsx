import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';

// 07-B guest tag (UX §B5.1, plan P-B11): an outline chip that takes the name line's place on a guest card. Outline,
// not a fill, so it never reads as another state pill. The glyph "◇" (used by no order state) is hidden from TalkBack;
// the card's summary label carries the word "guest" instead.

export function GuestTag() {
  return (
    <View style={s.chip}>
      <Text style={s.glyph} importantForAccessibility="no" {...webHiddenProps()}>
        ◇
      </Text>
      <Text style={s.text}>Guest</Text>
    </View>
  );
}

/** Spoken name slot of a guest card summary (UX §B5.1, §B5.2). */
export const GUEST_SUMMARY_WORD = 'guest';

/** Muted line after the primary on a guest card whose tea is served (UX §B5.1, Q-B3). */
export const GUEST_TEA_HINT = 'No app for guests: tap Tea done when they finish.';

const s = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderWidth: 1,
    borderColor: colors.green,
    borderRadius: 999,
    backgroundColor: colors.paper,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  glyph: { fontSize: 14, fontWeight: '700', color: colors.ink },
  text: { fontSize: 14, fontWeight: '600', color: colors.ink },
});

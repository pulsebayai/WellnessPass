import type { ComponentRef, Ref } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';

type Props = {
  text: string;
  /**
   * Polite live region (default, 02/03 UX §0). `false` when the line is part of a card that replaces the screen's
   * content and gets accessibility focus instead (04 UX §0 item 9.4: focus or announce, never both).
   */
  live?: boolean;
  /** The message Text, for a focus move to it. */
  textRef?: Ref<ComponentRef<typeof Text>>;
  /** testID of the message Text (10: a test handle only). */
  testID?: string;
};

// Error line: "!" glyph (hidden from TalkBack) + danger text, announced politely (02/03 UX §0). Moved unchanged from
// MemberWallet.tsx (04 UX §13); 04 B9 adds the `live` opt-out and `textRef`, defaults unchanged.
export function ErrorLine({ text, live = true, textRef, testID }: Props) {
  return (
    <View style={s.errorRow} accessibilityLiveRegion={live ? 'polite' : undefined}>
      <Text style={s.errorIcon} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>!</Text>
      <Text ref={textRef} style={s.errorText} testID={testID}>{text}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  errorRow: { flexDirection: 'row', gap: 8 },
  errorIcon: { color: colors.danger, fontWeight: '700' },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
});

import { formatToken, staffOrderStateLabel } from '@wp/domain';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius } from '../../lib/theme';
import { tokenDigits } from './QueueOrderCard';

// 11 B2 (ux §2c 2, §2i): your open token is on the other tab ("Your token: Shake 012 · Ready" + "Go to Shake") or at
// another centre ("You have an open token at {center}.", no button).

type Props =
  | { kind: 'tea' | 'shake'; tokenNo: number; state: 'preparing' | 'ready'; onGoTo(): void }
  | { otherCenter: string };

export function ElsewhereLine(props: Props) {
  if ('otherCenter' in props) {
    return (
      <View style={s.card}>
        <Text style={s.text}>{`You have an open token at ${props.otherCenter}.`}</Text>
      </View>
    );
  }
  const { kind, tokenNo, state, onGoTo } = props;
  const name = kind === 'tea' ? 'Tea' : 'Shake';
  const stateLabel = staffOrderStateLabel(kind, state)?.label ?? '';
  return (
    <View style={s.card}>
      <Text style={s.text}>{`Your token: ${name} ${formatToken(tokenNo)} · ${stateLabel}`}</Text>
      <Pressable
        testID="queue-goto-mine"
        accessibilityRole="button"
        accessibilityLabel={`Go to your ${kind} token ${tokenDigits(tokenNo)}`}
        onPress={onGoTo}
        style={s.button}
      >
        <Text style={s.buttonText}>{`Go to ${name}`}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    backgroundColor: colors.paper,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: radius.input,
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 4,
  },
  text: { fontSize: 16, color: colors.ink },
  button: { minHeight: 48, justifyContent: 'center', alignSelf: 'flex-start' },
  buttonText: { fontSize: 16, fontWeight: '700', color: colors.green, textDecorationLine: 'underline' },
});

import { StyleSheet, Text } from 'react-native';
import { istHeaderClock } from '../lib/istTime';
import { useLiveClock } from '../lib/useLiveClock';
import { colors } from '../lib/theme';

// 11 B2 (ux §2a 2, §7 queue.header.clock): the Queue header eyebrow "COUNTER · Mon 21 Dec · 10:47 am", India time,
// from the device clock (09's useLiveClock); shows minutes only, so it changes on the minute. Not a live region; wraps.

export function HeaderClock({ testID = 'queue-header-clock' }: { testID?: string }) {
  const now = useLiveClock(true);
  const { shown, spoken } = istHeaderClock(now);
  return (
    <Text testID={testID} accessibilityLabel={spoken} style={s.eyebrow}>
      {shown}
    </Text>
  );
}

const s = StyleSheet.create({
  eyebrow: { fontSize: 13, fontWeight: '700', letterSpacing: 1, color: colors.muted },
});

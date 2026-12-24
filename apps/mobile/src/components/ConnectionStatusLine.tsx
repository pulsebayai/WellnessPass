import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../lib/theme';
import { webHiddenProps } from '../lib/webProps';
import type { StaffQueueStatus } from '../lib/useStaffQueue';

type Props = {
  status: StaffQueueStatus;
  /** Date.now() of the last good read (ms); nothing is shown before one. */
  lastOkAt: number | null;
  online: boolean;
  onRetry: () => void;
};

/** Device-local "h:mm am|pm", lower case, no leading zero on the hour. */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  const h = d.getHours();
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// Queue connection line (05 UX §2a 3, copy deck `queue.status`). Offline wins over any status. Glyphs ● and ! sit in
// their own Text, hidden from TalkBack.
export function ConnectionStatusLine({ status, lastOkAt, online, onRetry }: Props) {
  if (lastOkAt === null) return null;
  const time = formatClock(lastOkAt);

  if (!online) {
    return (
      <View style={s.row}>
        <Text style={s.text}>{`Last updated ${time}`}</Text>
      </View>
    );
  }
  if (status === 'stale') {
    return (
      <View style={s.row}>
        <Text style={s.danger} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>!</Text>
        <Text style={[s.text, s.flex]}>{`Couldn't update. Last updated ${time}.`}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={onRetry} style={s.retry}>
          <Text style={s.retryText}>Try again</Text>
        </Pressable>
      </View>
    );
  }
  if (status === 'reconnecting') {
    return (
      <View style={s.row}>
        <Text style={s.text}>{`Reconnecting… · last updated ${time}`}</Text>
      </View>
    );
  }
  if (status === 'live') {
    return (
      <View style={s.row}>
        <Text style={s.live} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>●</Text>
        <Text style={s.text}>{`Live · updated ${time}`}</Text>
      </View>
    );
  }
  return null;
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
  flex: { flex: 1 },
  text: { color: colors.muted, fontSize: 14 },
  live: { color: colors.green, fontSize: 14 },
  danger: { color: colors.danger, fontSize: 14, fontWeight: '700' },
  retry: { minHeight: 48, minWidth: 48, justifyContent: 'center', paddingHorizontal: 12 },
  retryText: { color: colors.green, fontWeight: '600', fontSize: 16 },
});

import { formatToken, staffOrderStateLabel, type OrderState } from '@wp/domain';
import type { ComponentRef, Ref } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import type { QueueActions } from '../../lib/useQueueAction';
import { GUEST_SUMMARY_WORD, GUEST_TEA_HINT, GuestTag } from './GuestTag';
import { CardLine, MoreButton, QueuePrimary, shakeDrinks, spokenShakeDrinks, tokenDigits, useCardAction } from './QueueOrderCard';

// Shake tab "Waiting for tea" card (05 UX §2c section, §0 3–5): one compact card per visit whose shake is `locked`.
// "Tea done" (staff `step` of the tea from `served`) only when tea is served; same busy, beat, vibration,
// no-answer and state_changed rules as the order card. After the beat the card renders nothing; the screen's next
// read moves the visit to the shake queue.

const TEA_TEXT: Partial<Record<OrderState, string>> = {
  queued: 'Tea in queue',
  preparing: 'Tea preparing',
  served: 'Tea served',
};
const OFFLINE_REASON = 'Connect to the internet to update orders.';

// 11-A: a `ready` tea still waits (not served yet); no new copy here until 11-B replaces this card (C-3).
const staysWaiting = (state: OrderState) => TEA_TEXT[state] !== undefined || state === 'ready';
const teaLabel = (state: OrderState) => staffOrderStateLabel('tea', state)?.label;

type Props = {
  row: StaffQueueRow;
  online: boolean;
  queueAction: QueueActions;
  onMore(row: StaffQueueRow, kind: 'tea' | 'shake'): void;
  onRefusal(code: string, body: unknown): void;
  onConfirmed(): void;
  /** Optional (B4b): the card summary element, so the screen can move focus to it when the card above collapses. */
  summaryRef?: Ref<ComponentRef<typeof View>>;
  /** Optional (B7): the "⋯" button, so focus can return to it when the cancel sheet closes. */
  moreRef?: Ref<ComponentRef<typeof View>>;
  /** Optional (B7): the visit was just cancelled; the card holds its place with this beat label (e.g. "✓ Cancelled"). */
  endedLabel?: string;
};

export function WaitingForTeaCard({
  row,
  online,
  queueAction,
  onMore,
  onRefusal,
  onConfirmed,
  summaryRef,
  moreRef,
  endedLabel,
}: Props) {
  const card = useCardAction({
    cardKey: `tea:${row.tea_order_id}`,
    orderId: row.tea_order_id,
    rowState: row.tea_state,
    online,
    queueAction,
    stays: staysWaiting,
    stateLabel: teaLabel,
    onRefusal,
    onConfirmed,
  });
  if (card.gone) return null;

  const token = formatToken(row.token_no);
  const digits = tokenDigits(row.token_no);
  const teaText = TEA_TEXT[card.shown] ?? '';
  const served = card.shown === 'served';
  const infoLeaving = card.beat !== null && card.beat.label === null;
  // 07-B (UX §B5.2): the visit kind decides, never a null name.
  const isGuest = row.visit_kind === 'guest';
  const summary = `${[`Token ${digits}`, isGuest ? GUEST_SUMMARY_WORD : row.member_name, spokenShakeDrinks(row), teaText.toLowerCase()].filter(Boolean).join(', ')}.`;

  return (
    <View testID={`waiting-card-${token}`} style={s.card}>
      <View ref={summaryRef} accessible accessibilityLabel={summary} style={s.summary}>
        <Text style={s.token} maxFontSizeMultiplier={1.5}>
          {token}
        </Text>
        {isGuest ? <GuestTag /> : row.member_name ? <Text style={s.name}>{row.member_name}</Text> : null}
        <Text style={s.drinks}>{shakeDrinks(row)}</Text>
        <Text style={s.drinks}>{teaText}</Text>
      </View>
      <View style={s.actions}>
        {endedLabel ? (
          <QueuePrimary
            testID={`waiting-action-${token}`}
            action="Tea done"
            busyLabel={null}
            digits={digits}
            busy={false}
            beatLabel={endedLabel}
            disabled
            onPress={() => undefined}
          />
        ) : served && !infoLeaving ? (
          <QueuePrimary
            testID={`waiting-action-${token}`}
            action="Tea done"
            busyLabel="Saving…"
            digits={digits}
            busy={card.busy}
            beatLabel={card.beat?.label ?? null}
            disabled={card.disabled}
            onPress={card.press}
          />
        ) : null}
        {isGuest && served && !endedLabel ? <Text style={s.muted}>{GUEST_TEA_HINT}</Text> : null}
        {!served && !endedLabel ? <Text style={s.muted}>Tea isn't served yet.</Text> : null}
        {served && !online && !endedLabel ? <Text style={s.muted}>{OFFLINE_REASON}</Text> : null}
        {card.line && !endedLabel ? <CardLine line={card.line} lineRef={card.lineRef} onRetry={card.retry} /> : null}
      </View>
      <MoreButton
        testID={`waiting-more-${token}`}
        buttonRef={moreRef}
        digits={digits}
        disabled={card.disabled || Boolean(endedLabel)}
        onPress={() => onMore(row, 'shake')}
      />
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 8 },
  summary: { gap: 2, paddingRight: 48 },
  token: { fontSize: 28, fontWeight: '700', color: colors.ink, fontVariant: ['tabular-nums'] },
  name: { fontSize: 18, fontWeight: '600', color: colors.ink },
  drinks: { fontSize: 16, color: colors.ink },
  actions: { gap: 8 },
  muted: { fontSize: 14, color: colors.muted },
});

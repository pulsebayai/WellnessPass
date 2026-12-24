import { formatToken, staffOrderStateLabel, type OrderState } from '@wp/domain';
import { useEffect, useState, type ComponentRef, type Ref } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { istTimeOfDay } from '../../lib/istTime';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import type { QueueActions } from '../../lib/useQueueAction';
import { GUEST_SUMMARY_WORD, GUEST_TEA_HINT, GuestTag } from './GuestTag';
import {
  CardLine,
  MoreButton,
  QueuePrimary,
  StaffPill,
  shakeDrinks,
  spokenShakeDrinks,
  tokenDigits,
  useCardAction,
} from './QueueOrderCard';

// 11 B3 Post-serve card (ux §2f, §2k, §7 queue.postserve; replaces 05 `WaitingForTeaCard`, E-16): one card per visit
// whose tea is `served` and shake `locked`. Token · pill "✓ Served, drinking" · name or Guest tag · "Next: {shake}"
// (10's ice suffix) · "Checked in {time} · Served {n} min ago". Primary "Tea done" = staff `step` of the tea from
// `served`; ownership does not apply (any staff, even one holding an open token). Same busy, beat, vibration,
// no-answer and state_changed rules as the order card; after the beat the card renders nothing and the screen's next
// read moves the shake to the Shake tab.

const OFFLINE_REASON = 'Connect to the internet to update orders.';
const stays = (state: OrderState) => state === 'served';
const teaLabel = (state: OrderState) => staffOrderStateLabel('tea', state)?.label;

/** Re-render every 15 s so "Served n min ago" keeps up between reads. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function servedAge(since: string | null | undefined, now: number): { shown: string; spoken: string } | null {
  if (!since) return null;
  const t = Date.parse(since);
  if (Number.isNaN(t)) return null;
  const minutes = Math.max(0, Math.floor((now - t) / 60_000));
  if (minutes < 1) return { shown: 'Served under 1 min ago', spoken: 'tea served under 1 minute ago' };
  return { shown: `Served ${minutes} min ago`, spoken: `tea served ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago` };
}

type Props = {
  row: StaffQueueRow;
  online: boolean;
  queueAction: QueueActions;
  onMore(row: StaffQueueRow, kind: 'tea' | 'shake'): void;
  onRefusal(code: string, body: unknown): void;
  onConfirmed(): void;
  /** The card summary element, so the screen can move focus to it when the card above collapses. */
  summaryRef?: Ref<ComponentRef<typeof View>>;
  /** The "⋯" button, so focus can return to it when the cancel sheet closes. */
  moreRef?: Ref<ComponentRef<typeof View>>;
  /** The visit was just cancelled; the card holds its place with this beat label (e.g. "✓ Cancelled"). */
  endedLabel?: string;
};

export function PostServeCard({ row, online, queueAction, onMore, onRefusal, onConfirmed, summaryRef, moreRef, endedLabel }: Props) {
  const card = useCardAction({
    cardKey: `tea:${row.tea_order_id}`,
    orderId: row.tea_order_id,
    rowState: row.tea_state,
    online,
    queueAction,
    stays,
    stateLabel: teaLabel,
    onRefusal,
    onConfirmed,
  });
  const now = useClock();
  if (card.gone) return null;

  const token = formatToken(row.token_no);
  const digits = tokenDigits(row.token_no);
  const pill = staffOrderStateLabel('tea', 'served');
  const checkedIn = row.tea_queued_at ? istTimeOfDay(row.tea_queued_at) : null;
  const age = servedAge(row.tea_served_at ?? row.tea_state_changed_at, now);
  const timeLine = [checkedIn ? `Checked in ${checkedIn}` : null, age?.shown].filter(Boolean).join(' · ');
  const infoLeaving = card.beat !== null && card.beat.label === null;
  // 07-B (UX §B5.2): the visit kind decides, never a null name.
  const isGuest = row.visit_kind === 'guest';
  const summary = `${[
    `Token ${digits}`,
    isGuest ? GUEST_SUMMARY_WORD : row.member_name,
    age?.spoken,
    `next ${spokenShakeDrinks(row).toLowerCase()}`,
    checkedIn ? `checked in ${checkedIn}` : null,
  ]
    .filter(Boolean)
    .join(', ')}.`;

  return (
    <View testID={`postserve-card-${token}`} style={s.card}>
      <View ref={summaryRef} accessible accessibilityLabel={summary} style={s.summary}>
        <View style={s.row1}>
          <Text style={s.token} maxFontSizeMultiplier={1.5}>
            {token}
          </Text>
          {pill ? <StaffPill glyph={pill.glyph} label={pill.label} stale={!online} /> : null}
        </View>
        {isGuest ? <GuestTag /> : row.member_name ? <Text style={s.name}>{row.member_name}</Text> : null}
        <Text style={s.drinks}>{`Next: ${shakeDrinks(row)}`}</Text>
        {timeLine ? <Text style={s.muted}>{timeLine}</Text> : null}
      </View>
      <View style={s.actions}>
        {endedLabel ? (
          <QueuePrimary
            testID={`postserve-action-${token}`}
            action="Tea done"
            busyLabel={null}
            digits={digits}
            busy={false}
            beatLabel={endedLabel}
            disabled
            onPress={() => undefined}
          />
        ) : !infoLeaving ? (
          <QueuePrimary
            testID={`postserve-action-${token}`}
            action="Tea done"
            busyLabel="Saving…"
            digits={digits}
            busy={card.busy}
            beatLabel={card.beat?.label ?? null}
            disabled={card.disabled}
            onPress={card.press}
          />
        ) : null}
        {isGuest && !endedLabel ? <Text style={s.muted}>{GUEST_TEA_HINT}</Text> : null}
        {!online && !endedLabel ? <Text style={s.muted}>{OFFLINE_REASON}</Text> : null}
        {card.line && !endedLabel ? <CardLine line={card.line} lineRef={card.lineRef} onRetry={card.retry} /> : null}
      </View>
      <MoreButton
        testID={`postserve-more-${token}`}
        buttonRef={moreRef}
        digits={digits}
        disabled={card.disabled || Boolean(endedLabel)}
        onPress={() => onMore(row, 'tea')}
      />
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.paper, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 12 },
  summary: { gap: 4, paddingRight: 48 },
  row1: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 },
  token: { fontSize: 36, fontWeight: '700', color: colors.ink, fontVariant: ['tabular-nums'] },
  name: { fontSize: 18, fontWeight: '600', color: colors.ink },
  drinks: { fontSize: 16, color: colors.ink },
  actions: { gap: 8 },
  muted: { fontSize: 14, color: colors.muted },
});

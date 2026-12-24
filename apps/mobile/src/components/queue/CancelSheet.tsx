import { errorCopy, formatToken, isValidReason, type ErrorCode } from '@wp/domain';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webCheckboxProps, webHiddenProps } from '../../lib/webProps';
import {
  useQueueAction,
  type QueueActionOutcome,
  type QueueActionRequest,
} from '../../lib/useQueueAction';
import { BottomSheet } from '../BottomSheet';
import { ReasonPicker } from '../ReasonPicker';
import { TryAgain } from '../TryAgain';

// Cancel visit / refund sheet (05 B7; spec AC-30, UX §4, §5 Action, §7, §8 `cancel.*` / `refund.*`; D-03, D-41,
// D-48, D-55). The host mounts it to open it and unmounts it to close it.
// - Exactly one `queue-action` call per submit: cancel mode `{action:'cancel', visitId, reason, refund}`, refund mode
//   `{action:'refund', visitId, reason}`; the key comes from `useQueueAction` (expo `uuid.v4()` on the press).
// - Refund is unchecked by default (D-03) and not offered for one's own visit (D-41) or a refunded one.
// - Busy: everything locked; no answer → same key and body on "Try again", inputs stay locked, "Keep visit" closes
//   without sending. A definite answer drops the key.
// - Refusals show in the sheet above the primary (focus-only, never a live region). `forbidden` (not own),
//   `center_inactive`, `unauthorized`, `pin_change_required` go to the host (`onRefused`), which shows §2g.
// - Success: one vibration, `onDone` once; the host closes the sheet, shows the toast and the card beat.

export type CancelSheetMode = 'cancel' | 'refund';
export type CancelSheetResult = { refunded: boolean };

type Props = {
  mode: CancelSheetMode;
  row: StaffQueueRow;
  centerName: string;
  /** 2xx: called once. `refunded` = a refund entry was asked for and written. */
  onDone(result?: CancelSheetResult): void;
  onClose(): void;
  /** Optional (host): every definite refusal code after the sheet handled it; access codes are the host's alone. */
  onRefused?: (code: string) => void;
  /** Optional (host, 11 B9 I-1): called right before each request is sent (submit and Try again). */
  onSending?: () => void;
  /** Optional (host, 11 B9 IR-1): a request ended with no answer, and again when the sheet closes in that state. */
  onNoAnswer?: () => void;
};

const SHEET_KEY = 'sheet';
const QUEUE_RETRY = "We couldn't confirm this change. Try again to check.";
const OWN = "You can't refund your own visit. Ask another staff member.";
const ALREADY = "This visit's credit was already refunded.";
const CONSEQUENCE = 'Both drinks leave the queue. The credit stays used unless you refund it.';
// 11 B4 (ux §2j, §7 cancel.consequence.ready): a member visit with a drink that is ready.
const CONSEQUENCE_READY =
  'Both drinks leave the queue, including a drink that is ready. The credit stays used unless you refund it.';
const GUEST_CONSEQUENCE =
  'Both drinks leave the queue. Settle any cash with the guest at the counter; nothing is refunded in the app.';
const HOST_CODES = new Set(['forbidden', 'center_inactive', 'unauthorized', 'pin_change_required']);

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Service day (`YYYY-MM-DD`) against the device date: "Today" / "Yesterday" / "Mon 7 Dec". */
export function serviceDayText(serviceDay: string, now: Date = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(serviceDay);
  if (!m) return serviceDay;
  const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - day) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const d = new Date(day);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** `end_reason` as staff read it on Not served. */
export function endReasonText(endReason: string | null | undefined): string {
  return endReason === 'day_closed' ? 'Ended, not served' : 'Cancelled';
}

type Phase = 'idle' | 'sending' | 'no_answer' | 'done';
type Problem = {
  text: string;
  n: number;
  retry: boolean;
  /** focus the muted "already refunded" line instead */ muted: boolean;
};

function queueCopy(code: string, token: string, center: string): string {
  try {
    return errorCopy(code as ErrorCode, { surface: 'queue', token, center }) ?? QUEUE_RETRY;
  } catch {
    return QUEUE_RETRY;
  }
}

export function CancelSheet({ mode, row, centerName, onDone, onClose, onRefused, onSending, onNoAnswer }: Props) {
  const actions = useQueueAction();
  const [reason, setReason] = useState('');
  const [showValidation, setShowValidation] = useState(false);
  const [reasonFocus, setReasonFocus] = useState(0);
  const [refund, setRefund] = useState(false);
  const [refundedKnown, setRefundedKnown] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [problem, setProblem] = useState<Problem | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const counter = useRef(0);
  const mounted = useRef(true);
  const problemRef = useRef<ComponentRef<typeof Text> | null>(null);
  const mutedRef = useRef<ComponentRef<typeof Text> | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const refused = useRef(onRefused);
  refused.current = onRefused;
  const sendingCb = useRef(onSending);
  sendingCb.current = onSending;
  const noAnswerCb = useRef(onNoAnswer);
  noAnswerCb.current = onNoAnswer;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  // A refusal line is focus-only (not a live region): focus moves to it once per answer.
  useEffect(() => {
    if (!problem) return;
    const node = problem.muted ? mutedRef.current : problemRef.current;
    if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  }, [problem]);

  const token = formatToken(row.token_no);
  const isCancel = mode === 'cancel';
  const ownVisit = row.is_own;
  // 07-B (UX §B6, D-55 amended): a guest visit is never refundable; the kind decides, never a null name.
  const isGuest = row.visit_kind === 'guest';
  const alreadyRefunded = row.refunded || refundedKnown;
  const refundOffered = isCancel && !isGuest && !ownVisit && !alreadyRefunded;
  const withRefund = refundOffered && refund;
  const sending = phase === 'sending' || phase === 'done';
  const locked = phase !== 'idle';

  const show = (text: string, opts: { retry?: boolean; muted?: boolean } = {}) => {
    counter.current += 1;
    setProblem({
      text,
      n: counter.current,
      retry: opts.retry ?? false,
      muted: opts.muted ?? false,
    });
  };

  const handle = (outcome: QueueActionOutcome, refunding: boolean) => {
    if (!mounted.current) return;
    switch (outcome.kind) {
      case 'ok':
        setPhaseBoth('done');
        Vibration.vibrate(40);
        done.current({ refunded: refunding });
        return;
      case 'no_answer':
        setPhaseBoth('no_answer');
        show(QUEUE_RETRY, { retry: true });
        noAnswerCb.current?.();
        return;
      case 'idle':
        setPhaseBoth('idle');
        return;
      case 'refused': {
        setPhaseBoth('idle');
        const code = outcome.code;
        if (code === 'forbidden' && row.is_own) {
          show(OWN, { muted: isCancel });
        } else if (HOST_CODES.has(code)) {
          if (refused.current) {
            setProblem(null);
            refused.current(code);
            return;
          }
          show(QUEUE_RETRY);
          return;
        } else if (code === 'already_refunded') {
          setRefund(false);
          if (isCancel) {
            setRefundedKnown(true);
            show(ALREADY, { muted: true });
          } else {
            show(ALREADY);
          }
        } else {
          show(queueCopy(code, token, centerName));
        }
        refused.current?.(code);
        return;
      }
    }
  };

  const submit = async () => {
    if (phaseRef.current === 'sending' || phaseRef.current === 'done') return;
    if (phaseRef.current === 'no_answer') {
      void retry();
      return;
    }
    if (!isValidReason(reason)) {
      setShowValidation(true);
      setReasonFocus((n) => n + 1);
      setProblem(null);
      return;
    }
    const request: QueueActionRequest = isCancel
      ? { action: 'cancel', visitId: row.visit_id, reason, refund: withRefund }
      : { action: 'refund', visitId: row.visit_id, reason };
    const refunding = isCancel ? withRefund : true;
    setPhaseBoth('sending');
    setProblem(null);
    sendingCb.current?.();
    const outcome = await actions.send(SHEET_KEY, request);
    handle(outcome, refunding);
  };

  // No answer → the frozen key and body, unchanged (D-48).
  const refundingRef = useRef(false);
  refundingRef.current = isCancel ? withRefund : true;
  const retry = async () => {
    if (phaseRef.current !== 'no_answer') return;
    const refunding = refundingRef.current;
    setPhaseBoth('sending');
    setProblem(null);
    sendingCb.current?.();
    const outcome = await actions.retry(SHEET_KEY);
    handle(outcome, refunding);
  };

  const keep = () => {
    if (phaseRef.current === 'sending' || phaseRef.current === 'done') return;
    if (phaseRef.current === 'no_answer') noAnswerCb.current?.();
    onClose();
  };

  const toggleRefund = () => {
    if (phaseRef.current === 'idle') setRefund((v) => !v);
  };

  const title = isCancel ? `Cancel token ${token}?` : `Refund token ${token}?`;
  const name = isGuest ? 'Guest' : (row.member_name ?? '');
  const line = isCancel
    ? [name, row.tea_label, row.temperature_label, row.shake_label].filter(Boolean).join(' · ')
    : [name, serviceDayText(row.service_day), endReasonText(row.end_reason)]
        .filter(Boolean)
        .join(' · ');
  const anyReady = row.tea_state === 'ready' || row.shake_state === 'ready';
  const consequence = isCancel
    ? isGuest
      ? GUEST_CONSEQUENCE
      : anyReady
        ? CONSEQUENCE_READY
        : CONSEQUENCE
    : `Adds 1 credit back at ${centerName}.`;
  const primaryText = sending
    ? isCancel
      ? 'Cancelling…'
      : 'Refunding…'
    : isCancel
      ? withRefund
        ? 'Cancel visit and refund 1 credit'
        : 'Cancel visit'
      : 'Refund 1 credit';
  const keepText = isCancel ? 'Keep visit' : 'Keep as is';
  const mutedText = isCancel && !isGuest && !refundOffered ? (ownVisit ? OWN : ALREADY) : null;
  const inlineProblem = problem && !problem.muted ? problem : null;

  return (
    <BottomSheet visible title={title} onClose={keep} busy={sending}>
      <Text style={s.line}>{line}</Text>
      <Text style={s.consequence}>{consequence}</Text>
      <View style={s.block}>
        <ReasonPicker
          value={reason}
          onChange={setReason}
          error={showValidation}
          disabled={locked}
          focusRequest={reasonFocus}
        />
      </View>
      {refundOffered ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: refund, disabled: locked }}
          disabled={locked}
          onPress={toggleRefund}
          style={s.checkRow}
          {...webCheckboxProps({ checked: refund, onToggle: toggleRefund })}
        >
          <Text style={s.box} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
            {refund ? '☑' : '☐'}
          </Text>
          <View style={s.checkText}>
            <Text style={s.checkLabel}>{`Refund 1 credit to ${name}`}</Text>
            <Text style={s.checkSub}>{`Adds 1 credit back at ${centerName}.`}</Text>
          </View>
        </Pressable>
      ) : null}
      {mutedText ? (
        <Text ref={mutedRef} style={s.muted}>
          {mutedText}
        </Text>
      ) : null}
      {inlineProblem ? (
        <View key={inlineProblem.n} style={s.problem}>
          <View style={s.problemRow}>
            <Text style={s.errorGlyph} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
              !
            </Text>
            <Text ref={problemRef} style={s.errorText}>
              {inlineProblem.text}
            </Text>
          </View>
          {inlineProblem.retry ? <TryAgain onPress={() => void retry()} /> : null}
        </View>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={primaryText}
        accessibilityState={{ disabled: sending, busy: sending }}
        onPress={() => void submit()}
        style={[s.primary, isCancel ? s.dangerFill : s.greenFill]}
      >
        <Text style={[s.primaryText, isCancel ? s.dangerText : s.paperText]}>{primaryText}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={keepText}
        accessibilityState={{ disabled: sending }}
        disabled={sending}
        onPress={keep}
        style={s.secondary}
      >
        <Text style={[s.secondaryText, sending ? s.mutedInk : null]}>{keepText}</Text>
      </Pressable>
    </BottomSheet>
  );
}

const s = StyleSheet.create({
  line: { color: colors.ink, fontSize: 16, fontWeight: '600', marginTop: 4 },
  consequence: { color: colors.ink, fontSize: 16, marginTop: 8 },
  block: { marginTop: 16 },
  checkRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 16,
    paddingVertical: 8,
  },
  box: { color: colors.ink, fontSize: 24 },
  checkText: { flex: 1 },
  checkLabel: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  checkSub: { color: colors.muted, fontSize: 14 },
  muted: { color: colors.muted, fontSize: 14, marginTop: 16 },
  problem: { gap: 8, marginTop: 16 },
  problemRow: { flexDirection: 'row', gap: 8 },
  errorGlyph: { color: colors.danger, fontWeight: '700', fontSize: 16 },
  errorText: { flex: 1, color: colors.danger, fontSize: 16, fontWeight: '600' },
  primary: {
    minHeight: 56,
    borderRadius: radius.input,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginTop: 16,
  },
  dangerFill: { backgroundColor: colors.dangerSoft },
  greenFill: { backgroundColor: colors.green },
  primaryText: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  dangerText: { color: colors.danger },
  paperText: { color: colors.paper },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  secondaryText: { color: colors.green, fontSize: 16, fontWeight: '600' },
  mutedInk: { color: colors.muted },
});

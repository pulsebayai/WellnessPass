import { errorCopy, formatToken, staffOrderStateLabel, type ErrorCode } from '@wp/domain';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import type { StaffQueueRow } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import { webHiddenProps } from '../../lib/webProps';
import { useQueueAction, type QueueActionOutcome } from '../../lib/useQueueAction';
import { BottomSheet } from '../BottomSheet';
import { TryAgain } from '../TryAgain';
import { shakeDrinks, type QueueCardKind } from './QueueOrderCard';

// Take over sheet (11 B4; ux §2e, §0 3, §0 10, §7 queue.takeover; spec AC-16, AC-22; D-48, D-70). Tap 2 of a takeover:
// the host mounts it from a colleague's "Take over" and unmounts it to close it.
// - Exactly one `queue-action` call per confirm: `{action:'takeover', orderId, expectedOwnerId}` with the owner the
//   sheet was opened for (frozen at mount); the key comes from `useQueueAction` (expo `uuid.v4()` on the press).
// - Busy: "Taking over…", every control locked, back does nothing. No answer → error line + Try again (same key and
//   body); Keep, Close and back close without sending (after a no answer: `onClose({ unconfirmed: true })`; the key
//   dies with the sheet). A definite answer drops the key.
// - 200 (noop or not) → `onDone(body)`; the host closes the sheet and runs the card's beat, toast, vibration and focus.
// - Definite refusals: the line above the primary (focus-only, never a live region, nothing announced) and
//   `onRefused(code, body)` (the host re-reads once). Access codes go to the host only. No reason field (owner O-2 (a)).
// - The sheet's copy stays here (errorCopy's `owner_changed` remains the generic line on every surface).

type Props = {
  row: StaffQueueRow;
  kind: QueueCardKind;
  /** The holder's name as the card showed it; null → "another staff member". */
  ownerName: string | null;
  onDone(body: unknown): void;
  /** `unconfirmed`: the sheet closes after a no answer (11 B9 N-6: the host re-reads at once). */
  onClose(r: { unconfirmed: boolean }): void;
  onRefused(code: string, body: unknown): void;
};

const SHEET_KEY = 'takeover';
const NO_ANSWER = "We couldn't confirm this change. Try again to check.";
const ANOTHER = 'another staff member';
const HOST_CODES = new Set(['forbidden', 'center_inactive', 'unauthorized', 'pin_change_required']);

type Phase = 'idle' | 'sending' | 'no_answer' | 'done';
type Problem = { code: string; body: unknown; n: number };

const field = (body: unknown, key: string): unknown =>
  body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;

export function TakeOverSheet({ row, kind, ownerName, onDone, onClose, onRefused }: Props) {
  const actions = useQueueAction();
  const tea = kind === 'tea';
  const orderId = tea ? row.tea_order_id : row.shake_order_id;
  // The owner the sheet was opened for: the compare-and-set value, unchanged by later reads (AC-16).
  const expectedOwnerId = useRef((tea ? row.tea_owner_id : row.shake_owner_id) ?? '').current;
  const [phase, setPhase] = useState<Phase>('idle');
  const [problem, setProblem] = useState<Problem | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const counter = useRef(0);
  const mounted = useRef(true);
  const problemRef = useRef<ComponentRef<typeof Text> | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const refused = useRef(onRefused);
  refused.current = onRefused;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Focus-only: focus moves to the line once per answer.
  useEffect(() => {
    if (!problem) return;
    if (problemRef.current) AccessibilityInfo.sendAccessibilityEvent(problemRef.current, 'focus');
  }, [problem]);

  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };
  const show = (code: string, body: unknown) => {
    counter.current += 1;
    setProblem({ code, body, n: counter.current });
  };

  const handle = (outcome: QueueActionOutcome) => {
    if (!mounted.current) return;
    switch (outcome.kind) {
      case 'ok':
        setPhaseBoth('done');
        done.current(outcome.body);
        return;
      case 'no_answer':
        setPhaseBoth('no_answer');
        show('no_answer', null);
        return;
      case 'idle':
        setPhaseBoth('idle');
        return;
      case 'refused':
        setPhaseBoth('idle');
        if (HOST_CODES.has(outcome.code)) {
          setProblem(null);
        } else {
          show(outcome.code, outcome.body);
        }
        refused.current(outcome.code, outcome.body);
        return;
    }
  };

  const confirm = async () => {
    if (phaseRef.current === 'sending' || phaseRef.current === 'done') return;
    if (phaseRef.current === 'no_answer') {
      void retry();
      return;
    }
    setPhaseBoth('sending');
    setProblem(null);
    handle(await actions.send(SHEET_KEY, { action: 'takeover', orderId, expectedOwnerId }));
  };

  // No answer → the frozen key and body, unchanged (D-48).
  const retry = async () => {
    if (phaseRef.current !== 'no_answer') return;
    setPhaseBoth('sending');
    setProblem(null);
    handle(await actions.retry(SHEET_KEY));
  };

  const keep = () => {
    if (phaseRef.current === 'sending' || phaseRef.current === 'done') return;
    onClose({ unconfirmed: phaseRef.current === 'no_answer' });
  };

  const token = formatToken(row.token_no);
  const name = ownerName ?? ANOTHER;
  const state = tea ? row.tea_state : row.shake_state;
  const pill = staffOrderStateLabel(kind, state)?.label ?? '';
  const drinks = tea ? [row.tea_label, row.temperature_label, row.surprise ? 'surprise' : null].filter(Boolean).join(' · ') : shakeDrinks(row);
  const who = row.visit_kind === 'guest' ? 'Guest' : (row.member_name ?? '');
  const line = [who, drinks, pill].filter(Boolean).join(' · ');
  const next = state === 'ready' ? 'mark it served' : 'mark it ready';
  const sending = phase === 'sending' || phase === 'done';

  const problemText = (p: Problem): string => {
    switch (p.code) {
      case 'no_answer':
        return NO_ANSWER;
      case 'open_token_exists': {
        const n = field(p.body, 'tokenNo');
        return typeof n === 'number' && Number.isInteger(n) && n > 0
          ? `Finish token ${formatToken(n)} first. Nothing was changed.`
          : 'Finish your open token first. Nothing was changed.';
      }
      case 'state_changed':
      case 'visit_not_active':
      case 'not_found':
        return `Token ${token} has already moved on. Nothing was changed.`;
      case 'owner_changed': {
        // The holder from the host's re-read of the row, once it names someone other than the owner that was sent.
        const nowId = tea ? row.tea_owner_id : row.shake_owner_id;
        const nowName = tea ? row.tea_owner_name : row.shake_owner_name;
        const holder = nowId && nowId !== expectedOwnerId && nowName ? nowName : ANOTHER;
        return `Token ${token} was already taken over by ${holder}. Nothing was changed.`;
      }
      default:
        try {
          return errorCopy(p.code as ErrorCode, { surface: 'queue', token }) ?? NO_ANSWER;
        } catch {
          return NO_ANSWER;
        }
    }
  };

  const primaryText = sending ? 'Taking over…' : 'Take over';
  const keepText = `Keep with ${name}`;

  return (
    <BottomSheet visible title={`Take over token ${token} from ${name}?`} titleTestID="takeover-title" onClose={keep} busy={sending}>
      <Text style={s.line}>{line}</Text>
      <Text style={s.consequence}>{`${name}'s phone will stop showing it. You will finish it: ${next}.`}</Text>
      {problem ? (
        <View key={problem.n} style={s.problem}>
          <View style={s.problemRow}>
            <Text style={s.errorGlyph} importantForAccessibility="no" accessibilityElementsHidden {...webHiddenProps()}>
              !
            </Text>
            <Text ref={problemRef} style={s.errorText}>
              {problemText(problem)}
            </Text>
          </View>
          {problem.code === 'no_answer' ? <TryAgain onPress={() => void retry()} /> : null}
        </View>
      ) : null}
      <Pressable
        testID="takeover-confirm"
        accessibilityRole="button"
        accessibilityLabel={primaryText}
        accessibilityState={{ disabled: sending, busy: sending }}
        disabled={sending}
        onPress={() => void confirm()}
        style={s.primary}
      >
        <Text style={s.primaryText}>{primaryText}</Text>
      </Pressable>
      <Pressable
        testID="takeover-keep"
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
    backgroundColor: colors.green,
  },
  primaryText: { fontSize: 16, fontWeight: '700', textAlign: 'center', color: colors.paper },
  secondary: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  secondaryText: { color: colors.green, fontSize: 16, fontWeight: '600' },
  mutedInk: { color: colors.muted },
});

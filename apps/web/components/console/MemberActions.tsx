'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { primaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import { AdjustCreditsDialog } from './AdjustCreditsDialog';
import { EditMemberNameDialog } from './EditMemberNameDialog';
import { MemberStatusAction } from './MemberStatusAction';
import { OpeningBalanceDialog } from './OpeningBalanceDialog';
import { ResetPinDialog } from './PersonRowActions';
import { RecordSubscriptionDialog } from './RecordSubscriptionDialog';

// Member detail action row (spec UX §3, §5–§8). On the viewer's own membership (D-41, UX-AC-33) no control is
// rendered (hidden, not disabled) and the reason is given as text instead; SQL answers `forbidden` anyway. After a
// success the page data is refreshed from the server; focus returns to the trigger (Modal), or, when the trigger is
// gone after the refresh, to "Record subscription" (opening balance, spec UX §6).
// Reset PIN (spec UX §3, §8; O-2, owner Q1/Q4): shown only when the server says the viewer may reset this member
// (`canResetPin`, decided in SQL), for active and paused memberships; otherwise one neutral line that names no center,
// role or person. The reset is sent for this membership's center (D-30); SQL re-checks it.
// Adjust credits (07-A, UX §1, §1a): directly after "Record subscription"; hidden on the viewer's own membership
// (D-41); disabled with a visible reason while the balance is unknown (the check step needs a known "before"). The
// dialog sends this page's center (D-30).

const SELF_LINE = 'This is your own membership. Another admin must record your credits or change your status or name.';
/** spec UX §12 `member.reset.notAllowed` (owner Q1). */
const RESET_NOT_ALLOWED = "To reset this member's PIN, ask a platform admin.";
/** spec UX §1a, copy deck adjust.button. */
const ADJUST_UNAVAILABLE = 'Balance unavailable. Reload the page to adjust credits.';
const RECORD_ID = 'member-action-record';
const ACTION_BUTTON =
  'h-12 rounded-xl border border-line px-5 font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';

type Dialog = 'record' | 'adjust' | 'opening' | 'name' | 'reset' | null;

export function MemberActions({
  membershipId,
  userId,
  maskedPhone,
  name,
  centerId,
  centerName,
  viewer,
  status,
  hasLiveOpeningBalance,
  balance,
  own,
  canResetPin,
}: {
  membershipId: string;
  /** The member's account (Reset PIN target). */
  userId: string;
  /** `maskPhoneIN` of the member's phone, for the one-time PIN panel (never the full number). */
  maskedPhone: string;
  name: string;
  /** The membership's center: a PIN reset is sent for this center (D-30). */
  centerId: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  status: 'active' | 'paused';
  hasLiveOpeningBalance: boolean;
  /** Current balance; null when the history could not be read ("Balance unavailable"). */
  balance: number | null;
  own: boolean;
  /** Server answer (`can_reset_pin`, boolean only): may the viewer reset this member's PIN? */
  canResetPin: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [open, setOpen] = useState<Dialog>(null);
  const [pending, startTransition] = useTransition();
  const focusAfter = useRef<string | null>(null);

  useEffect(() => {
    if (pending || !focusAfter.current) return;
    document.getElementById(focusAfter.current)?.focus();
    focusAfter.current = null;
  }, [pending]);

  if (own) {
    return (
      <p role="status" className="rounded-xl bg-mint px-4 py-3 text-sm text-ink">
        {SELF_LINE}
      </p>
    );
  }

  const refresh = (focusId?: string) => {
    if (focusId) focusAfter.current = focusId;
    startTransition(() => router.refresh());
  };
  const done = (text: string, focusId?: string) => {
    toast(text);
    setOpen(null);
    refresh(focusId);
  };
  const common = {
    membershipId,
    name,
    centerName,
    viewer,
    onClose: () => setOpen(null),
    onRefresh: () => refresh(),
    onReload: () => {
      setOpen(null);
      refresh();
    },
  };

  return (
    <div>
      <div className="flex flex-wrap gap-3">
        <button id={RECORD_ID} type="button" disabled={!online} onClick={() => setOpen('record')} className={primaryButtonClass}>
          Record subscription
        </button>
        <button type="button" disabled={!online || balance === null} onClick={() => setOpen('adjust')} className={ACTION_BUTTON}>
          Adjust credits
        </button>
        {!hasLiveOpeningBalance && (
          <button type="button" disabled={!online} onClick={() => setOpen('opening')} className={ACTION_BUTTON}>
            Add opening balance
          </button>
        )}
        <button type="button" disabled={!online} onClick={() => setOpen('name')} className={ACTION_BUTTON}>
          Edit name
        </button>
        <MemberStatusAction
          membershipId={membershipId}
          name={name}
          centerName={centerName}
          viewer={viewer}
          status={status}
          buttonClass={ACTION_BUTTON}
          onDone={(text) => {
            toast(text);
            refresh();
          }}
          onRefresh={() => refresh()}
        />
        {canResetPin && (
          <button type="button" disabled={!online} onClick={() => setOpen('reset')} className={ACTION_BUTTON}>
            Reset PIN<span className="sr-only"> for {name}</span>
          </button>
        )}

        {open === 'record' && (
          <RecordSubscriptionDialog {...common} balance={balance} paused={status === 'paused'} onDone={(text) => done(text)} />
        )}
        {open === 'adjust' && balance !== null && (
          <AdjustCreditsDialog
            centerId={centerId}
            centerName={centerName}
            membershipId={membershipId}
            memberName={name}
            balance={balance}
            paused={status === 'paused'}
            viewer={viewer}
            linked={null}
            onClose={common.onClose}
          />
        )}
        {open === 'opening' && <OpeningBalanceDialog {...common} balance={balance} onDone={(text) => done(text, RECORD_ID)} />}
        {open === 'name' && <EditMemberNameDialog {...common} onDone={(text) => done(text)} />}
        {open === 'reset' && canResetPin && (
          <ResetPinDialog
            person={{ userId, name, maskedPhone }}
            centerName={centerName}
            centerId={centerId}
            pinScope="member"
            onClose={common.onClose}
            onReload={common.onReload}
          />
        )}
      </div>
      {balance === null && <p className="mt-3 text-sm">{ADJUST_UNAVAILABLE}</p>}
      {!canResetPin && <p className="mt-3 text-sm text-muted">{RESET_NOT_ALLOWED}</p>}
    </div>
  );
}

'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { primaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';
import { EditMemberNameDialog } from './EditMemberNameDialog';
import { MemberStatusAction } from './MemberStatusAction';
import { OpeningBalanceDialog } from './OpeningBalanceDialog';
import { RecordSubscriptionDialog } from './RecordSubscriptionDialog';

// Member detail action row (spec UX §3, §5–§8). On the viewer's own membership (D-41, UX-AC-33) no control is
// rendered (hidden, not disabled) and the reason is given as text instead; SQL answers `forbidden` anyway. After a
// success the page data is refreshed from the server; focus returns to the trigger (Modal), or, when the trigger is
// gone after the refresh, to "Record subscription" (opening balance, spec UX §6). Reset PIN arrives with A14.

const SELF_LINE = 'This is your own membership. Another admin must record your credits or change your status or name.';
const RECORD_ID = 'member-action-record';
const ACTION_BUTTON =
  'h-12 rounded-xl border border-line px-5 font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';

type Dialog = 'record' | 'opening' | 'name' | null;

export function MemberActions({
  membershipId,
  name,
  centerName,
  viewer,
  status,
  hasLiveOpeningBalance,
  balance,
  own,
}: {
  membershipId: string;
  name: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  status: 'active' | 'paused';
  hasLiveOpeningBalance: boolean;
  /** Current balance; null when the history could not be read ("Balance unavailable"). */
  balance: number | null;
  own: boolean;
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
    <div className="flex flex-wrap gap-3">
      <button id={RECORD_ID} type="button" disabled={!online} onClick={() => setOpen('record')} className={primaryButtonClass}>
        Record subscription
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

      {open === 'record' && (
        <RecordSubscriptionDialog {...common} balance={balance} paused={status === 'paused'} onDone={(text) => done(text)} />
      )}
      {open === 'opening' && <OpeningBalanceDialog {...common} balance={balance} onDone={(text) => done(text, RECORD_ID)} />}
      {open === 'name' && <EditMemberNameDialog {...common} onDone={(text) => done(text)} />}
    </div>
  );
}

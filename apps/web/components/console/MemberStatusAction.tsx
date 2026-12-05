'use client';
import { useState } from 'react';
import { type ErrorCopyContext, errorCopy } from '@wp/domain';
import { pauseMember, resumeMember } from '@/app/console/actions';
import { ConfirmWithReasonDialog, type ConfirmOutcome } from '@/components/ui/ConfirmWithReasonDialog';
import { useOnline } from '@/components/ui/OfflineBanner';
import { serverAlert } from './RecordSubscriptionDialog';

// Pause / Resume membership (spec UX §8; AC-7, UX-AC-15; D-17). Both need a reason (3–200, checked in
// ConfirmWithReasonDialog first: nothing is sent otherwise). Pause is destructive (Cancel focused); Resume focuses
// the Reason. `no_change` (already in that state) → info toast + refresh. The reason stays admin-only (D-36).

export function MemberStatusAction({
  membershipId,
  name,
  centerName,
  viewer,
  status,
  buttonClass,
  onDone,
  onRefresh,
}: {
  membershipId: string;
  name: string;
  centerName: string;
  viewer: 'platform_admin' | 'center_admin';
  status: 'active' | 'paused';
  buttonClass: string;
  /** Toast text; the page refreshes from the server. */
  onDone: (toast: string) => void;
  onRefresh: () => void;
}) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const pause = status === 'active';
  const ctx: ErrorCopyContext = { surface: 'member', name, center: centerName, viewer, direction: pause ? 'pause' : 'resume' };

  const confirm = async (reason: string, idempotencyKey: string): Promise<ConfirmOutcome> => {
    const r = await (pause ? pauseMember : resumeMember)({ idempotencyKey, membershipId, reason });
    if (r.ok) {
      onDone(pause ? `${name}'s membership is paused.` : `${name}'s membership is active again.`);
      return { done: true };
    }
    switch (r.code) {
      case 'reason_required':
        return { reasonError: errorCopy('reason_required', ctx) };
      case 'no_change':
        // State already reached: info toast, page refreshes.
        onDone(errorCopy('no_change', ctx));
        return { done: true };
      default: {
        const a = serverAlert(r.code, ctx);
        if (a.refresh) onRefresh();
        return { alert: a.text, reload: a.reload };
      }
    }
  };

  return (
    <>
      <button type="button" disabled={!online} onClick={() => setOpen(true)} className={buttonClass}>
        {pause ? 'Pause membership' : 'Resume membership'}
      </button>
      {open &&
        (pause ? (
          <ConfirmWithReasonDialog
            title={`Pause ${name}'s membership at ${centerName}?`}
            consequence={`They can't order at ${centerName} until you resume it. Their credits stay and never expire. In the app they see “Paused”, not your reason.`}
            confirmLabel="Pause membership"
            busyLabel="Pausing…"
            tone="danger"
            surface="member"
            onConfirm={confirm}
            onClose={() => setOpen(false)}
            onReload={() => {
              setOpen(false);
              onRefresh();
            }}
          />
        ) : (
          <ConfirmWithReasonDialog
            title={`Resume ${name}'s membership at ${centerName}?`}
            consequence={`They can order at ${centerName} again.`}
            confirmLabel="Resume membership"
            busyLabel="Resuming…"
            tone="primary"
            surface="member"
            onConfirm={confirm}
            onClose={() => setOpen(false)}
            onReload={() => {
              setOpen(false);
              onRefresh();
            }}
          />
        ))}
    </>
  );
}

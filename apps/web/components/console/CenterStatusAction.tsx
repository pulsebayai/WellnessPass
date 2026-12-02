'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { errorCopy } from '@wp/domain';
import { deactivateCenter, reactivateCenter } from '@/app/console/actions';
import { ConfirmWithReasonDialog, type ConfirmOutcome } from '@/components/ui/ConfirmWithReasonDialog';
import { dangerButtonClass, primaryButtonClass } from '@/components/ui/Modal';
import { useOnline } from '@/components/ui/OfflineBanner';
import { useToast } from '@/components/ui/Toast';

/**
 * Center detail danger zone (spec UX §3c, platform admin): "Deactivate center" on an active center, "Reactivate
 * center" on an inactive one (R2). Copy for every code from errorCopy (§10).
 */
export function CenterStatusAction({ centerId, name, isActive }: { centerId: string; name: string; isActive: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const kind = isActive ? 'Deactivate' : 'Reactivate';
  const direction = isActive ? 'deactivate' : 'reactivate';

  const confirm = async (reason: string, idempotencyKey: string): Promise<ConfirmOutcome> => {
    const r = await (isActive ? deactivateCenter : reactivateCenter)({ idempotencyKey, centerId, reason });
    if (r.ok) {
      toast(`${name} ${isActive ? 'deactivated' : 'reactivated'}.`);
      router.refresh();
      return { done: true };
    }
    const ctx = { surface: 'center' as const, center: name, direction: direction as 'deactivate' | 'reactivate' };
    switch (r.code) {
      case 'reason_required':
        return { reasonError: errorCopy('reason_required', ctx) };
      case 'no_change':
        // State already reached: info toast, page refreshes.
        toast(errorCopy('no_change', ctx));
        router.refresh();
        return { done: true };
      case 'forbidden':
        return { alert: errorCopy('forbidden', ctx), reload: true };
      case 'not_found':
      case 'rate_limited':
      case 'idempotency_conflict':
      case 'invalid_request':
        return { alert: errorCopy(r.code, ctx) };
      default:
        return { alert: errorCopy('error', ctx) };
    }
  };

  return (
    <>
      <button
        type="button"
        disabled={!online}
        onClick={() => setOpen(true)}
        className={isActive ? dangerButtonClass : primaryButtonClass}
      >
        {kind} center
      </button>
      {open && (
        <ConfirmWithReasonDialog
          title={`${kind} ${name}?`}
          consequence={
            isActive
              ? "Its center admins and staff lose access at once. Nothing is deleted. Members' data stays."
              : 'Its existing center admins and staff get access again at once. No one is re-added.'
          }
          confirmLabel={`${kind} center`}
          tone={isActive ? 'danger' : 'primary'}
          surface="center"
          onConfirm={confirm}
          onClose={() => setOpen(false)}
          onReload={() => {
            setOpen(false);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

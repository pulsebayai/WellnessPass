'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { removePlatformAdmin } from '@/app/console/actions';
import { ConfirmWithReasonDialog, type ConfirmOutcome } from '@/components/ui/ConfirmWithReasonDialog';
import { useOnline } from '@/components/ui/OfflineBanner';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useToast } from '@/components/ui/Toast';
import { platformAdminErrorCopy } from '@/lib/platform-admins';
import { ResetPinDialog, ROW_BUTTON, ROW_DANGER } from './PersonRowActions';

// 12 platform admins table (ux §2a 6, §2b, §4): a table from 768 px, stacked cards below. Rows come from the page
// (server) with the phone already masked (D-27) and "Since" / "Added by" already worded. The viewer's own row has no
// Reset PIN or Remove in the DOM (O-2, O-3; the server refuses both anyway). The dialogs live here, not in a row,
// so a refresh that drops the row (not_found, removed meanwhile) keeps the open dialog and its alert.

export type PlatformAdminTableRow = {
  assignmentId: string;
  userId: string;
  name: string;
  maskedPhone: string;
  mustChangePin: boolean;
  since: string;
  addedBy: string;
  isSelf: boolean;
};

const OWN_ROW = 'Another platform admin can change your access.';
const REMOVE_CONSEQUENCE =
  'They lose platform admin access at once. Their account, their PIN and any roles they have at centers stay as they are. This is recorded in the audit log.';

// Cards (< 768 px, 200 % text): full width, grow in height, wrap rather than overflow.
const CARD_BUTTON = 'min-h-12 w-full rounded-xl border border-line px-3 text-sm font-medium text-ink [overflow-wrap:anywhere] focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';
const CARD_DANGER = 'min-h-12 w-full rounded-xl bg-[#f7e8df] px-3 text-sm font-semibold text-danger [overflow-wrap:anywhere] focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50';

/** Masked phone, read as "phone ending 1 2 3 4". At narrow widths it may break after "+91", never inside
 * "•••••• 1234" (ux §2b). */
function MaskedPhoneText({ masked }: { masked: string }) {
  const last4 = masked.startsWith('+91') ? masked.slice(-4) : '';
  const tail = last4 ? masked.slice(-11) : masked;
  const head = last4 ? masked.slice(0, -11) : '';
  // No phone ending (the '•••' fallback): read as is, like StaffTable's MaskedPhone.
  if (!last4) return <span className="whitespace-nowrap">{tail}</span>;
  return (
    <>
      <span aria-hidden="true">
        {head}
        <span className="whitespace-nowrap">{tail}</span>
      </span>
      <span className="sr-only">phone ending {last4.split('').join(' ')}</span>
    </>
  );
}

function YouTag() {
  return <span className="ml-2 rounded-full bg-mint px-2 py-0.5 text-xs text-green">You</span>;
}

type Open = { kind: 'remove' | 'reset'; row: PlatformAdminTableRow } | null;

export function PlatformAdminsTable({ rows, h1Id }: { rows: PlatformAdminTableRow[]; h1Id: string }) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const [open, setOpen] = useState<Open>(null);
  const focusH1 = useRef(false);

  // After a removal the row and its trigger are gone: focus the page heading (ux §4a) once the dialog has closed.
  useEffect(() => {
    if (open || !focusH1.current) return;
    focusH1.current = false;
    document.getElementById(h1Id)?.focus();
  }, [open, h1Id]);

  const close = () => setOpen(null);
  const reload = () => {
    setOpen(null);
    router.refresh();
  };

  const confirmRemove = (row: PlatformAdminTableRow) => async (reason: string, idempotencyKey: string): Promise<ConfirmOutcome> => {
    const r = await removePlatformAdmin({ idempotencyKey, assignmentId: row.assignmentId, reason });
    const ctx = { name: row.name };
    if (r.ok) {
      toast(`${row.name} is no longer a platform admin.`);
      focusH1.current = true;
      router.refresh();
      return { done: true };
    }
    switch (r.code) {
      case 'reason_required':
        return { reasonError: platformAdminErrorCopy('reason_required', ctx) };
      case 'already_removed':
        toast(platformAdminErrorCopy('already_removed', ctx));
        focusH1.current = true;
        router.refresh();
        return { done: true };
      case 'not_found':
      case 'last_platform_admin':
        router.refresh();
        return { alert: platformAdminErrorCopy(r.code, ctx) };
      case 'forbidden':
        return { alert: platformAdminErrorCopy('forbidden', ctx), reload: true };
      case 'cannot_remove_self':
      case 'rate_limited':
      case 'idempotency_conflict':
      case 'invalid_request':
        return { alert: platformAdminErrorCopy(r.code, ctx) };
      default:
        return { alert: platformAdminErrorCopy('error', ctx) };
    }
  };

  const actions = (row: PlatformAdminTableRow, card: boolean) => (
    <div className={card ? 'flex flex-col gap-2' : 'flex flex-wrap gap-2'}>
      <button type="button" disabled={!online} onClick={() => setOpen({ kind: 'reset', row })} className={card ? CARD_BUTTON : ROW_BUTTON}>
        Reset PIN<span className="sr-only"> for {row.name}</span>
      </button>
      <button type="button" disabled={!online} onClick={() => setOpen({ kind: 'remove', row })} className={card ? CARD_DANGER : ROW_DANGER}>
        Remove<span className="sr-only"> {row.name}</span>
      </button>
    </div>
  );

  return (
    <>
      <div className="hidden rounded-3xl border border-line bg-paper md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Platform admins</caption>
          <thead className="border-b border-line text-xs text-muted">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">Name</th>
              <th scope="col" className="px-4 py-3 font-semibold">Phone</th>
              <th scope="col" className="px-4 py-3 font-semibold">Status</th>
              <th scope="col" className="px-4 py-3 font-semibold">Since</th>
              <th scope="col" className="px-4 py-3 font-semibold">Added by</th>
              <th scope="col" className="px-4 py-3 font-semibold">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.assignmentId} className="border-b border-line last:border-b-0">
                <td className="px-4 py-3 font-medium">
                  {r.name}
                  {r.isSelf && <YouTag />}
                </td>
                <td className="whitespace-nowrap px-4 py-3">
                  <MaskedPhoneText masked={r.maskedPhone} />
                </td>
                <td className="px-4 py-3">
                  <StatusBadge status={r.mustChangePin ? 'must_set_pin' : 'active'} />
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-muted">{r.since}</td>
                <td className="px-4 py-3 text-muted">{r.addedBy}</td>
                <td className="px-4 py-3">{r.isSelf ? <span className="text-sm text-muted">{OWN_ROW}</span> : actions(r, false)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-3 md:hidden">
        {rows.map((r) => (
          <li key={r.assignmentId} data-testid="platform-admin-card" className="rounded-3xl border border-line bg-paper p-3 text-sm [overflow-wrap:anywhere]">
            <p className="font-medium">
              {r.name}
              {r.isSelf && <YouTag />}
            </p>
            <dl className="mt-2 flex flex-col gap-2">
              <div>
                <dt className="text-xs font-semibold text-muted">Phone</dt>
                <dd>
                  <MaskedPhoneText masked={r.maskedPhone} />
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-muted">Status</dt>
                <dd>
                  <StatusBadge status={r.mustChangePin ? 'must_set_pin' : 'active'} />
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-muted">Since</dt>
                <dd>{r.since}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-muted">Added by</dt>
                <dd>{r.addedBy}</dd>
              </div>
            </dl>
            <div className="mt-3">{r.isSelf ? <p className="text-muted">{OWN_ROW}</p> : actions(r, true)}</div>
          </li>
        ))}
      </ul>

      {open?.kind === 'remove' && (
        <ConfirmWithReasonDialog
          title={`Remove ${open.row.name} as a platform admin?`}
          summary={
            <p className="mt-2 text-sm text-muted">
              <MaskedPhoneText masked={open.row.maskedPhone} />
            </p>
          }
          consequence={REMOVE_CONSEQUENCE}
          confirmLabel="Remove"
          busyLabel="Removing…"
          tone="danger"
          surface="person"
          onConfirm={confirmRemove(open.row)}
          onClose={close}
          onReload={reload}
        />
      )}
      {open?.kind === 'reset' && (
        <ResetPinDialog
          person={{ userId: open.row.userId, name: open.row.name, maskedPhone: open.row.maskedPhone }}
          pinScope="platform_admin"
          onClose={close}
          onReload={reload}
        />
      )}
    </>
  );
}

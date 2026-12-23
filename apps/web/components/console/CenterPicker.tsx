'use client';
import { useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { ConsoleCenter } from '@wp/domain';
import { switchCenter } from '@/app/login/actions';

/**
 * "Active center" select, rendered only when the viewer has more than one eligible center (AC-25, UX-AC-4).
 * Disabled while the server confirms the change (and offline); the page re-renders from the server afterwards.
 * On `/console/audit` the switch also drops the paging cursor (`before`/`after`) and keeps the other params, so the new
 * center opens on its first page (UX-AC-21, plan D-4); every other page refreshes its same URL.
 */

const AUDIT_PATH = '/console/audit';

/** The audit URL without its paging cursor, or null when there was none to drop. */
function auditUrlWithoutCursor(): string | null {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('before') && !params.has('after')) return null;
  params.delete('before');
  params.delete('after');
  const search = params.toString();
  return search ? `${AUDIT_PATH}?${search}` : AUDIT_PATH;
}

export function CenterPicker({ centers, activeId, disabled }: { centers: ConsoleCenter[]; activeId: string; disabled: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(activeId);
  const [pending, startTransition] = useTransition();

  const onChange = (id: string) => {
    setValue(id);
    startTransition(async () => {
      const r = await switchCenter(id);
      if (!r.ok) setValue(activeId);
      const url = r.ok && pathname === AUDIT_PATH ? auditUrlWithoutCursor() : null;
      if (url !== null) router.replace(url);
      router.refresh();
    });
  };

  return (
    <label className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="text-muted">Active center</span>
      <select
        className="h-10 min-w-0 max-w-full rounded-xl border border-line bg-paper px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-green disabled:opacity-60"
        value={value}
        disabled={disabled || pending}
        aria-busy={pending || undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        {centers.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}

'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { ConsoleCenter } from '@wp/domain';
import { switchCenter } from '@/app/login/actions';

/**
 * "Active center" select, rendered only when the viewer has more than one eligible center (AC-25, UX-AC-4).
 * Disabled while the server confirms the change (and offline); the page re-renders from the server afterwards.
 */
export function CenterPicker({ centers, activeId, disabled }: { centers: ConsoleCenter[]; activeId: string; disabled: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(activeId);
  const [pending, startTransition] = useTransition();

  const onChange = (id: string) => {
    setValue(id);
    startTransition(async () => {
      const r = await switchCenter(id);
      if (!r.ok) setValue(activeId);
      router.refresh();
    });
  };

  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted">Active center</span>
      <select
        className="h-10 rounded-xl border border-line bg-paper px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-green disabled:opacity-60"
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

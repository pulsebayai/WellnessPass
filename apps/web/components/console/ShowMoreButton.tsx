'use client';
import { useEffect, useRef, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useOnline } from '@/components/ui/OfflineBanner';
import { ROSTER_PAGE_SIZE } from '@/lib/member-roster-query';

// "Show more members" / "Show older entries" (plan P-2 as accepted by the designer). A real <button> that widens the
// cumulative window (`?page=n`, every other param kept) with router.replace inside a transition. While pending: label
// "Loading…", disabled, region aria-busy. Afterwards focus moves to the first new row (`#<focusIdPrefix><index>`);
// no live-region text is added. Rendered by the page only when showMoreState is `more`.

export function ShowMoreButton({
  label,
  nextPage,
  regionId,
  focusIdPrefix,
}: {
  label: string;
  nextPage: number;
  regionId: string;
  focusIdPrefix: string;
}) {
  const router = useRouter();
  const online = useOnline();
  const [pending, startTransition] = useTransition();
  const focusTarget = useRef<string | null>(null);

  const focusFirstNew = () => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    document.getElementById(target)?.focus();
  };

  useEffect(() => {
    const region = document.getElementById(regionId);
    if (pending) region?.setAttribute('aria-busy', 'true');
    else region?.removeAttribute('aria-busy');
    if (!pending) focusFirstNew();
  }, [pending, regionId]);

  // At the last page (or the end) the page stops rendering this button: focus the first new row on the way out.
  useEffect(
    () => () => {
      document.getElementById(regionId)?.removeAttribute('aria-busy');
      if (focusTarget.current) requestAnimationFrame(focusFirstNew);
    },
    // Unmount only.
    [],
  );

  const showMore = () => {
    if (pending) return;
    const url = new URL(window.location.href);
    url.searchParams.set('page', String(nextPage));
    focusTarget.current = `${focusIdPrefix}${ROSTER_PAGE_SIZE * (nextPage - 1)}`;
    startTransition(() => {
      router.replace(`${url.pathname}${url.search}`, { scroll: false });
    });
  };

  return (
    <button
      type="button"
      disabled={pending || !online}
      onClick={showMore}
      className="mt-4 h-12 rounded-xl border border-line px-5 font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50"
    >
      {pending ? 'Loading…' : label}
    </button>
  );
}

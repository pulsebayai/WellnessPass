'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { errorCopy } from '@wp/domain';
import { switchCenter } from '@/app/login/actions';

/**
 * Name link to person detail (spec UX §4b, §3c → §4c). Person detail requires the assignment's center to be the
 * server-side active center (API → Reads), so from a center's detail page (`switchCenterId`) the link first makes that
 * center active through `switchCenter`, then navigates. Opening the URL directly never changes the active center.
 */
export function PersonLink({ href, name, switchCenterId }: { href: string; name: string; switchCenterId?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  const className = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

  if (!switchCenterId) {
    return (
      <Link href={href} className={className}>
        {name}
      </Link>
    );
  }

  const open = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (pending) return;
    setFailed(false);
    startTransition(async () => {
      let ok = false;
      try {
        ok = (await switchCenter(switchCenterId)).ok;
      } catch {
        ok = false;
      }
      if (ok) router.push(href);
      else setFailed(true);
    });
  };

  return (
    <>
      <a href={href} onClick={open} aria-busy={pending || undefined} className={className}>
        {name}
      </a>
      {failed && (
        <span role="alert" className="mt-1 block text-sm font-medium text-danger">
          <span aria-hidden="true">! </span>
          {errorCopy('error', { surface: 'console' })}
        </span>
      )}
    </>
  );
}

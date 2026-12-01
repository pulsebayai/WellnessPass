'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useTransition } from 'react';
import { signOut } from '@/app/login/actions';
import { OfflineBanner, useOnline } from '@/components/ui/OfflineBanner';

/**
 * "Access check error" (spec UX §2 (a), UX-AC-27; A-30): the admission read failed without a definite answer.
 * Role and centers are unknown, so no shell; nobody is signed out and every cookie is kept.
 */
export function ConsoleUnavailable() {
  const router = useRouter();
  const online = useOnline();
  const [pending, startTransition] = useTransition();
  const retryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    retryRef.current?.focus();
  }, []);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-line bg-paper px-6 py-3 md:px-8">
        <p className="text-sm font-semibold uppercase tracking-widest text-green">Wellness Pass</p>
      </header>
      <main className="flex flex-1 flex-col gap-4 p-6 md:p-8">
        <OfflineBanner online={online} />
        <div role="alert" className="flex max-w-xl items-start gap-3">
          <span aria-hidden="true" className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-danger font-bold text-paper">
            !
          </span>
          <div>
            <h1 className="text-2xl font-semibold text-ink">Something went wrong</h1>
            <p className="mt-1 text-ink">We couldn&apos;t load the console. Your access hasn&apos;t changed. Try again.</p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <button
            ref={retryRef}
            type="button"
            disabled={pending}
            onClick={() => startTransition(() => router.refresh())}
            className="h-12 min-w-12 rounded-xl bg-green px-5 font-semibold text-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {pending ? 'Trying again…' : 'Try again'}
          </button>
          <form action={signOut}>
            <button className="h-12 px-2 font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
              Sign out
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}

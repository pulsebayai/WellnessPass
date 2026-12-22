'use client';
import { useId, type MouseEvent } from 'react';
import { useOnline } from '@/components/ui/OfflineBanner';

// Check-in poster actions (13 P4/P5; spec API §5; ux.md §2a 3, §2d "Offline", §3 3, copy C-9..C-12, C-20, C-31..C-34).
// Both URLs name the center explicitly (D-30): the page passes its rendered active center, the center detail page its
// own center id; the poster routes alone decide allowed / refused. Read-only links, no write.
// Page variant: offline (as 08-B) → both links aria-disabled, still focusable, presses do nothing, and they are also
// described by the offline line (`PosterOfflineLine`, rendered by the page under the intro). Detail variant: no offline
// handling (ux §3 defines none).

export const POSTER_OFFLINE_LINE_ID = 'poster-offline-line';
const OFFLINE_LINE = 'Connect to the internet to download or print the poster.';

const pngHref = (centerId: string) => `/console/poster/png?center=${encodeURIComponent(centerId)}`;
const printHref = (centerId: string) => `/console/poster/print?center=${encodeURIComponent(centerId)}`;

const base =
  'inline-flex min-h-12 w-full flex-col items-center justify-center rounded-xl px-5 py-2 text-center font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 md:w-auto md:min-w-[200px]';
const primary = `${base} bg-green text-paper`;
const secondary = `${base} border border-green bg-paper text-green hover:bg-mint`;
const blocked = `${base} cursor-not-allowed border border-line bg-line text-ink`;

/** The offline line under the poster page intro (C-20); shown only while the browser is offline. */
export function PosterOfflineLine() {
  const online = useOnline();
  if (online) return null;
  return (
    <p id={POSTER_OFFLINE_LINE_ID} className="mt-2 text-sm text-muted">
      {OFFLINE_LINE}
    </p>
  );
}

function PrintLabel() {
  return (
    <>
      <span className="block">Open print page</span> <span className="block text-sm font-medium">(opens in a new tab)</span>
    </>
  );
}

export function PosterActions({ variant, centerId, slug }: { variant: 'page' | 'detail'; centerId: string; slug: string }) {
  const online = useOnline();
  const printHintId = useId();
  const pngHintId = useId();

  if (variant === 'detail') {
    return (
      <div className="flex flex-col gap-4 md:flex-row md:flex-wrap md:items-start">
        <div>
          <a href={pngHref(centerId)} download className={secondary} aria-describedby={pngHintId}>
            Download QR poster
          </a>
          <p id={pngHintId} className="mt-1 text-xs text-muted">
            {`Image file ${slug}.png.`}
          </p>
        </div>
        <div>
          <a href={printHref(centerId)} target="_blank" rel="noopener" className={secondary} aria-describedby={printHintId}>
            <PrintLabel />
          </a>
          <p id={printHintId} className="mt-1 text-xs text-muted">
            A5 poster. Print at 100% scale on A5 paper.
          </p>
        </div>
      </div>
    );
  }

  const offline = !online;
  const describe = (hintId: string) => (offline ? `${hintId} ${POSTER_OFFLINE_LINE_ID}` : hintId);
  const stop = (e: MouseEvent<HTMLAnchorElement>) => {
    if (offline) e.preventDefault();
  };
  return (
    <div className="flex flex-col gap-4">
      <div>
        <a
          href={printHref(centerId)}
          target="_blank"
          rel="noopener"
          className={offline ? blocked : primary}
          aria-describedby={describe(printHintId)}
          aria-disabled={offline ? 'true' : undefined}
          onClick={stop}
        >
          <PrintLabel />
        </a>
        <p id={printHintId} className="mt-1 text-xs text-muted">
          A5 poster, ready to print.
        </p>
      </div>
      <div>
        <a
          href={pngHref(centerId)}
          download
          className={offline ? blocked : secondary}
          aria-describedby={describe(pngHintId)}
          aria-disabled={offline ? 'true' : undefined}
          onClick={stop}
        >
          Download PNG
        </a>
        <p id={pngHintId} className="mt-1 text-xs text-muted">
          {`Image file ${slug}.png (1024 × 1024 px), for sharing or your own design.`}
        </p>
      </div>
    </div>
  );
}

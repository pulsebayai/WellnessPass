'use client';
import { useEffect, useRef, useState } from 'react';

// Check-in code preview (13 P4; ux.md §2a 3, §2d "Loading (preview)" / "Preview failed", copy C-6, C-7, C-21, C-22).
// Shows the real PNG from the poster route for the rendered center (D-30); the box keeps its size before the image
// arrives. If the image fails (network, refusal, 5xx) the box holds an alert card with "Try again" (reloads the page).

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

export function PosterPreview({ centerId, name, slug }: { centerId: string; name: string; slug: string }) {
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null);

  // An image that failed before hydration fires no React onError: check its state once on mount.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, []);

  return (
    <div className="flex flex-col items-center">
      <div
        data-testid="poster-preview"
        className="flex aspect-square w-[200px] max-w-full items-center justify-center border border-line bg-white min-[400px]:w-[240px]"
      >
        {failed ? (
          <div role="alert" className="p-4 text-center text-sm">
            <p className="font-medium text-danger">
              <span aria-hidden="true">!</span> We couldn&apos;t load the code preview.
            </p>
            <a href="/console/poster" className={`mt-2 inline-block ${linkClass}`}>
              Try again
            </a>
          </div>
        ) : (
          <img
            ref={img}
            src={`/console/poster/png?center=${encodeURIComponent(centerId)}`}
            alt={`Check-in code for ${name}`}
            width={240}
            height={240}
            className="block h-full w-full [image-rendering:pixelated]"
            onError={() => setFailed(true)}
          />
        )}
      </div>
      <p className="mt-2 text-center text-xs text-muted">{`Code for ${name} · Center code: ${slug}`}</p>
    </div>
  );
}

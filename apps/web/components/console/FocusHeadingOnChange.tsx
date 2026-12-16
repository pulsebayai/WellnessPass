'use client';

import { useEffect, useRef } from 'react';

// Focus after an in-app view change (08-A, ux-08a.md §2b 2, §4 and §14 1): moves focus to the page h1 when `value`
// changes while this instance stays mounted (a day link on Daily counts, the inactive toggle on Centers, or back/forward
// between two URLs of the same page). The previous value lives in a ref of this instance, set to the value at mount, so
// the first render never moves focus and an arrival from another page (a new instance) is always a first load. Next keeps
// the page mounted on a search-param change (the browser segment key has no search params), so the ref survives the
// toggle; nothing is kept at module level, so unmounting clears it. `scope` is kept for the call sites. Renders nothing;
// no ARIA.

export function FocusHeadingOnChange({ value, headingId }: { scope: string; value: string; headingId: string }) {
  const previous = useRef(value);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    document.getElementById(headingId)?.focus();
  }, [value, headingId]);
  return null;
}

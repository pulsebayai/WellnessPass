'use client';

import { useEffect } from 'react';

// Focus after an in-app view change (08-A, ux-08a.md §2b 2 and §4): moves focus to the page h1 when `value` differs from
// the value this browser tab last rendered for the same `scope` (a day change on Daily counts, the inactive toggle on
// Centers), never on the first load of a document. The last value is kept at module level, so it survives the page
// subtree remounting on a search-param navigation and is reset by a full page load. Renders nothing; no ARIA.

const lastSeen = new Map<string, string>();

export function FocusHeadingOnChange({ scope, value, headingId }: { scope: string; value: string; headingId: string }) {
  useEffect(() => {
    const previous = lastSeen.get(scope);
    lastSeen.set(scope, value);
    if (previous !== undefined && previous !== value) document.getElementById(headingId)?.focus();
  }, [scope, value, headingId]);
  return null;
}

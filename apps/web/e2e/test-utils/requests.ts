// Owner-approved test change #21 (5 Dec): the e2e request watchers ("nothing sent", request counts) count only
// requests to our app and to Supabase, the same allow-list as #18 in members-errors.spec.ts (which keeps its own
// copy). Third-party traffic (hosted Sentry envelopes, any other beacon) is ignored; every app or Supabase request
// still counts.

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';

/** Origin of `u`, or null when it is not an http(s) URL. */
export function originOf(u: string | undefined): string | null {
  if (!u) return null;
  try {
    const { protocol, origin } = new URL(u);
    return protocol === 'http:' || protocol === 'https:' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * True when `url` goes to our app (same origin as the page / WP_BASE_URL, server actions included) or to Supabase
 * (SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL).
 */
export function isOurRequest(url: string, pageUrl: string): boolean {
  const target = originOf(url);
  if (!target) return false;
  const ours = [pageUrl, BASE_URL, process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL].map(originOf);
  return ours.includes(target);
}

/** Identifiers that would clash with routes; mirrored exactly by the M1 `centers.slug` check. */
export const RESERVED_SLUGS = ['demo', 'admin', 'api', 'console', 'login', 'tv', 'new'] as const;

const SLUG_MAX = 40;

/** Center slug: 3–40 chars, lowercase letters/digits in hyphen-separated runs, not reserved (same rule as the DB check). */
export function isValidCenterSlug(s: string): boolean {
  return (
    s.length >= 3 &&
    s.length <= SLUG_MAX &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s) &&
    !(RESERVED_SLUGS as readonly string[]).includes(s)
  );
}

/** Suggests a slug from a center name: strips diacritics, lowercases, collapses other runs to one '-', cuts to 40. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

import { isValidCenterSlug } from './slug';

/** Base URL encoded in center QR codes: the prod web domain, final domain set by the owner on 18 Dec 2026 (D-47). */
export const QR_BASE_URL = 'https://wellness-pass-india.vercel.app';

/** true → posters are final (no DRAFT name or line in center-qr.ts); the final domain was set by the owner on 18 Dec 2026 (D-47). */
export const QR_BASE_URL_FINAL = true;

/**
 * Hosts whose `https://<host>/c/<slug>` links are accepted as Wellness Pass center codes: the prod domain
 * (owner 18 Dec 2026, D-47) and the dev host, kept so dev/staging test posters keep scanning.
 */
export const QR_HOSTS: readonly string[] = ['wellness-pass-india.vercel.app', 'wellnesspass-dev.vercel.app'];

/** The exact link a center's QR encodes. */
export function centerQrUrl(slug: string): string {
  return `${QR_BASE_URL}/c/${slug}`;
}

/**
 * Scanned text → center slug, or null for anything that is not exactly `https://<host in QR_HOSTS>/c/<slug>`
 * (one trailing '/' allowed; no port, userinfo, query, fragment, extra path or encoding; D-25 slug rule).
 */
export function parseCenterQr(text: string): string | null {
  if (typeof text !== 'string') return null;
  for (const host of QR_HOSTS) {
    const prefix = `https://${host}/c/`;
    if (!text.startsWith(prefix)) continue;
    let slug = text.slice(prefix.length);
    if (slug.endsWith('/')) slug = slug.slice(0, -1);
    return isValidCenterSlug(slug) ? slug : null;
  }
  return null;
}

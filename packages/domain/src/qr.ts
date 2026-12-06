import { isValidCenterSlug } from './slug';

/** Base URL encoded in center QR codes. Placeholder until the owner fixes the final web domain (O-6). */
export const QR_BASE_URL = 'https://wellnesspass-dev.vercel.app';

/** false → posters are named and marked DRAFT (center-qr.ts); set true on main only with the final domain. */
export const QR_BASE_URL_FINAL = false;

/** Hosts whose `https://<host>/c/<slug>` links are accepted as Wellness Pass center codes. */
export const QR_HOSTS: readonly string[] = ['wellnesspass-dev.vercel.app'];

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

// 14 S7 (tester-owned): the web-app hosting contract, typed out once from spec §4.2a, §4.3, §4.4 and ux §3, shared by
// web-app-build.test.ts and web-app-serve.test.ts. Nothing here is imported from product code (the tests must not
// agree with the code by construction). `build/config.json` in this folder is exactly `expectedConfig(LOCAL_URL)`,
// pinned by web-app-build.test.ts.

export const LOCAL_URL = 'http://127.0.0.1:54321';
/** dev ref (architecture.md); a public project URL, no key. */
export const DEV_URL = 'https://ywubiirafqprhipoihak.supabase.co';

// ux §3 (S2 alignment, designer 23 Dec): fixed copy; straight apostrophe as in ux.md.
export const NOSCRIPT_TEXT = 'Turn on JavaScript to use Wellness Pass.';
export const NOSCRIPT_TAG = `<noscript>${NOSCRIPT_TEXT}</noscript>`;
export const UNSUPPORTED_H1 = "This browser can't run Wellness Pass";
export const UNSUPPORTED_BODY =
  'Open this page in Chrome on Android, Safari on iPhone or iPad (iOS 17 or later), or Chrome or Edge on a computer.';

// spec §4.2a: classic external script, first element of <head>; no defer/async/module.
export const WATCHDOG_TAG = '<script src="/wp-watchdog.js"></script>';

export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()';
export const HSTS = 'max-age=63072000; includeSubDomains';

/** spec §4.4 Content-Security-Policy, byte for byte; `upgrade-insecure-requests` only for an https Supabase URL. */
export function expectedCsp(supabaseOrigin: string): string {
  const base =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
    `font-src 'self' data:; connect-src ${supabaseOrigin} https://*.ingest.sentry.io https://*.ingest.us.sentry.io ` +
    "https://*.ingest.de.sentry.io; manifest-src 'self'; base-uri 'none'; form-action 'none'; " +
    "frame-ancestors 'none'; object-src 'none'; worker-src 'none'";
  return supabaseOrigin.startsWith('https://') ? `${base}; upgrade-insecure-requests` : base;
}

/** spec §4.4 security headers (route 2 of §4.3); HSTS only for an https Supabase URL. */
export function expectedSecurityHeaders(supabaseOrigin: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Security-Policy': expectedCsp(supabaseOrigin),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (supabaseOrigin.startsWith('https://')) h['Strict-Transport-Security'] = HSTS;
  return h;
}

/**
 * spec §4.3 routes, in this order: immutable `_expo/static` → security headers → `index.html` no-cache →
 * `/wp-watchdog.js` no-cache → `favicon.ico` 1 h → filesystem → `/_expo` 404 → SPA fallback (no-cache).
 * The favicon route's place (with the other `continue` header routes, before `filesystem`) and form are the tester's
 * reading of "favicon.ico: public, max-age=3600" (§4.3 gives the value, not the route).
 */
export function expectedRoutes(supabaseOrigin: string): object[] {
  return [
    { src: '^/_expo/static/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/(.*)$', headers: expectedSecurityHeaders(supabaseOrigin), continue: true },
    { src: '^/(index\\.html)?$', headers: { 'Cache-Control': 'no-cache' }, continue: true },
    { src: '^/wp-watchdog\\.js$', headers: { 'Cache-Control': 'no-cache' }, continue: true },
    { src: '^/favicon\\.ico$', headers: { 'Cache-Control': 'public, max-age=3600' }, continue: true },
    { handle: 'filesystem' },
    { src: '^/_expo/.*$', status: 404 },
    { src: '^/(.*)$', dest: '/index.html', headers: { 'Cache-Control': 'no-cache' } },
  ];
}

export function expectedConfig(supabaseOrigin: string): { version: 3; routes: object[] } {
  return { version: 3, routes: expectedRoutes(supabaseOrigin) };
}

// 14 pw-web AC-7 (spec §4.3, §4.4, §6.5, T5): the header contract on the real build, every target (@smoke, read-only).
// The expected values are typed here from spec §4.4, never imported from scripts/web-app-build.ts (author ≠ checker).
// Stand-in before the job exists (T11): scripts/tests/web-app-serve.test.ts / web-app-build.test.ts pin the same strings.
import { test, expect } from './test-utils/guard';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const SUPABASE_ORIGIN = new URL(SUPABASE_URL).origin;
const HTTPS = SUPABASE_ORIGIN.startsWith('https://');

/** spec §4.4, `<SUPABASE>` = the target's Supabase origin; `upgrade-insecure-requests` only for an https target. */
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  `font-src 'self' data:; connect-src ${SUPABASE_ORIGIN} https://*.ingest.sentry.io https://*.ingest.us.sentry.io ` +
  "https://*.ingest.de.sentry.io; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
  "object-src 'none'; worker-src 'none'" +
  (HTTPS ? '; upgrade-insecure-requests' : '');

const SECURITY: Record<string, string> = {
  'content-security-policy': CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'cross-origin-opener-policy': 'same-origin',
};
const HSTS = 'max-age=63072000; includeSubDomains';
const NO_CACHE = 'no-cache';
const IMMUTABLE = 'public, max-age=31536000, immutable';

function expectSecurityHeaders(headers: Record<string, string>, what: string) {
  for (const [name, value] of Object.entries(SECURITY)) {
    expect(headers[name], `${what}: ${name}`).toBe(value);
  }
  if (HTTPS) expect(headers['strict-transport-security'], `${what}: HSTS on an https target`).toBe(HSTS);
  else expect(headers['strict-transport-security'], `${what}: no HSTS on an http target`).toBeUndefined();
}

test.describe('web app headers (AC-7) @smoke @hosted', () => {
  test('the CSP is exactly §4.4: script-src self only, no self or * in connect-src, frame-ancestors none', () => {
    // Non-vacuity of the typed contract itself (R3: the CSP is never loosened to absorb a violation).
    expect(CSP).toContain("script-src 'self';");
    expect(CSP).toContain("frame-ancestors 'none'");
    const connect = /connect-src ([^;]*)/.exec(CSP)?.[1] ?? '';
    expect(connect.split(' ')).not.toContain("'self'");
    expect(connect.split(' ')).not.toContain('*');
    expect(connect.split(' ')[0]).toBe(SUPABASE_ORIGIN);
  });

  for (const route of ['/', '/checkin/e2e-center']) {
    test(`${route} answers 200 index.html, no-cache, every security header`, async ({ request }) => {
      const res = await request.get(route);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type'] ?? '').toMatch(/^text\/html/);
      expect(await res.text()).toContain('<noscript>Turn on JavaScript to use Wellness Pass.</noscript>');
      expect(res.headers()['cache-control']).toBe(NO_CACHE);
      expectSecurityHeaders(res.headers(), route);
    });
  }

  test('/wp-watchdog.js is no-cache JavaScript with the security headers', async ({ request }) => {
    const res = await request.get('/wp-watchdog.js');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type'] ?? '').toMatch(/javascript/);
    expect(res.headers()['cache-control']).toBe(NO_CACHE);
    expectSecurityHeaders(res.headers(), '/wp-watchdog.js');
  });

  test('hashed bundles are immutable; a missing /_expo file is 404, never HTML', async ({ request }) => {
    const html = await (await request.get('/')).text();
    const srcs = [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/gi)].map((m) => m[1] ?? '').filter((s) => s.startsWith('/_expo/static/js/web/'));
    expect(srcs.length, 'index.html loads at least one /_expo/static/js/web bundle').toBeGreaterThanOrEqual(1);
    for (const src of srcs) {
      const res = await request.get(src);
      expect(res.status(), src).toBe(200);
      expect(res.headers()['cache-control'], src).toBe(IMMUTABLE);
      expectSecurityHeaders(res.headers(), src);
    }
    const missing = await request.get('/_expo/static/js/web/missing-14-s8.js');
    expect(missing.status()).toBe(404);
    const body = await missing.text();
    expect(body, 'a missing hashed file never becomes the app index.html').not.toContain('Turn on JavaScript to use Wellness Pass.');
    expect(body).not.toContain('/_expo/static/js/web/');
  });

  test('framing: a page on another origin cannot show the app (frame-ancestors none, XFO DENY)', async ({ browser, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== 'web-app-chromium', 'spec T5: the framing check runs in web-app-chromium');
    // Own context: the block is provoked on purpose, so it is not the guarded test context.
    const ctx = await browser.newContext({ baseURL });
    try {
      const page = await ctx.newPage();
      // Non-vacuity: unframed, the sign-in screen renders its phone input.
      await page.goto('/');
      await expect(page.getByTestId('phone-input')).toBeVisible();

      const refusals: string[] = [];
      const framer = await ctx.newPage();
      framer.on('console', (m) => {
        if (/frame-ancestors|X-Frame-Options|Refused to (frame|display)/.test(m.text())) refusals.push(m.text());
      });
      await framer.setContent(`<iframe id="wp" src="${baseURL}/" width="400" height="600"></iframe>`);
      await expect.poll(() => refusals.length, { message: 'Chromium reports the blocked frame' }).toBeGreaterThan(0);
      const frame = framer.frames().find((f) => f !== framer.mainFrame());
      expect(frame, 'the iframe exists').toBeTruthy();
      await expect.poll(() => frame!.url(), { message: 'the blocked frame shows the browser error page' }).toMatch(/^chrome-error:/);
      await expect(frame!.getByTestId('phone-input')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });
});

// 14 pw-web AC-8 (spec T5, ruling R3): every route of the web app loads with 0 CSP violations of any directive and
// 0 page errors, in Chromium and WebKit. No allow-list, no CSP change: the guard fixture (test-utils/guard.ts) fails the
// test on any violation, `Refused to` console line or page error. Signed out, read-only.
// A1 saw 2 connect-src violations per route (NetInfo's probe); S6's useOnline.web.ts removed NetInfo, so 0 is expected.
// A violation left here → `Blocked - needs architect` (never a CSP or test change).
import { test, expect } from './test-utils/guard';

const ROUTES = ['/', '/checkin/e2e-center', '/visit', '/scan', '/_sitemap', '/nope'];

test.describe('web app CSP (AC-8) @hosted', () => {
  for (const route of ROUTES) {
    test(`${route}: 0 CSP violations, 0 page errors, app booted`, async ({ page }) => {
      const res = await page.goto(route);
      expect(res?.status(), `${route} status`).toBe(200);
      // Non-vacuity: the document is under the §4.4 CSP …
      expect(res?.headers()['content-security-policy'] ?? '').toContain("script-src 'self';");
      await page.waitForLoadState('networkidle');
      // … the guard's collector is installed …
      expect(await page.evaluate(() => Array.isArray((window as unknown as { __wpCsp?: unknown }).__wpCsp))).toBe(true);
      // … and the app's JavaScript actually ran (installWebPlatform sets the boot flag), so lazy route chunks loaded.
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __wpBooted?: boolean }).__wpBooted === true))
        .toBe(true);
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => (window as unknown as { __wpCsp: string[] }).__wpCsp)).toEqual([]);
    });
  }

  test('canary: this browser enforces the served CSP and reports violations (detector non-vacuity)', async ({ browser, baseURL }) => {
    // Own, unguarded context: the violation is provoked on purpose to prove the event the guard listens for fires.
    const ctx = await browser.newContext({ baseURL });
    try {
      const page = await ctx.newPage();
      await page.goto('/nope');
      const directive = await page.evaluate(
        () =>
          new Promise<string>((resolve) => {
            document.addEventListener('securitypolicyviolation', (e) => resolve(e.effectiveDirective || e.violatedDirective), {
              once: true,
            });
            const img = document.createElement('img');
            img.src = 'https://example.invalid/wp-csp-canary.png';
            document.body.appendChild(img);
            setTimeout(() => resolve('none reported'), 10_000);
          }),
      );
      expect(directive).toMatch(/^img-src/);
    } finally {
      await ctx.close();
    }
  });
});

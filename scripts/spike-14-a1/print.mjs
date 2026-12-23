// SPIKE 14-A1 (never merged): open the web export in Chromium and WebKit under the CSP and print what happened.
// Usage (from apps/web so @playwright/test resolves): node ../../scripts/spike-14-a1/print.mjs http://127.0.0.1:8081
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/package.json');
const { chromium, webkit } = require('@playwright/test');

const base = process.argv[2] ?? 'http://127.0.0.1:8081';
const ROUTES = ['/', '/checkin/e2e-center', '/scan', '/nope'];
const INIT = () => {
  window.__cspv = [];
  document.addEventListener('securitypolicyviolation', (e) =>
    window.__cspv.push(`${e.violatedDirective} blocked=${e.blockedURI} src=${e.sourceFile}:${e.lineNumber}`),
  );
};
for (const [name, type] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await type.launch();
  for (const route of ROUTES) {
    const ctx = await browser.newContext();
    let sentryReqs = 0;
    await ctx.route(/ingest\.(us\.|de\.)?sentry\.io/, (r) => { sentryReqs++; return r.fulfill({ status: 200, body: '{}' }); });
    await ctx.addInitScript(INIT);
    const page = await ctx.newPage();
    const errors = [];
    const consoleErr = [];
    const scripts = [];
    page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}`.slice(0, 300)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErr.push(m.text().slice(0, 300)); });
    page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/_expo/')) scripts.push(u.pathname.split('/').pop()); });
    const resp = await page.goto(base + route, { waitUntil: 'load' });
    await page.waitForTimeout(5000);
    const r = await page.evaluate(() => ({
      booted: window.__wpBooted === true,
      cspv: window.__cspv,
      sentry: window.__wpSentryInit ?? 'not-called',
      url: location.pathname,
      text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 160),
    }));
    console.log(JSON.stringify({ browser: name, route, status: resp.status(), csp: resp.headers()['content-security-policy'] ? 'present' : 'MISSING', finalPath: r.url, wpBooted: r.booted, cspViolations: r.cspv.length, violations: r.cspv, pageErrors: errors, consoleErrors: consoleErr, sentryInit: r.sentry, sentryRequests: sentryReqs, scanChunks: scripts.filter((s) => s.startsWith('scan-')), text: r.text }));
    await ctx.close();
  }
  await browser.close();
}

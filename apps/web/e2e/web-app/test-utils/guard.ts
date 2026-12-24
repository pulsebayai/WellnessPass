// 14 pw-web auto-fixture (spec T1, AC-8 ruling R3, AC-5): every pw-web spec imports `test`/`expect` from here.
// For the test's own browser context it records
//   - every `securitypolicyviolation` (an init script pushes it to window.__wpCsp and reports it to the runner through
//     a binding, so a navigation cannot lose it),
//   - every page error and every console message matching `Refused to` or `violates the following Content Security
//     Policy` (newer Chromium wording),
//   - every request URL that carries a JWT (`eyJ`) or `access_token`,
// and fails the test at teardown if anything was recorded. No allow-list (R3): any directive, any route, any browser.
// Findings carry origin + path only (no query, no fragment, JWT-shaped text masked), so no token reaches a report.
import { test as base, expect, type Page } from '@playwright/test';

export const CSP_BINDING = '__wpCspReport';

const JWT_RE = /eyJ[A-Za-z0-9_-]*(\.[A-Za-z0-9_-]*){0,2}/g;
export function mask(text: string): string {
  return text.replace(JWT_RE, '<jwt>').replace(/access_token=[^&\s'"]*/g, 'access_token=<masked>');
}
function urlShape(url: string): string {
  try {
    const u = new URL(url);
    return mask(`${u.origin}${u.pathname}`);
  } catch {
    return '<unparsable url>';
  }
}

export const test = base.extend<{ wpGuard: void }>({
  wpGuard: [
    async ({ context, page }, use) => {
      const findings: string[] = [];
      await context.exposeBinding(CSP_BINDING, (_source, line: string) => {
        findings.push(`csp: ${mask(String(line))}`);
      });
      await context.addInitScript((binding: string) => {
        const w = window as unknown as Record<string, unknown> & { __wpCsp: string[] };
        w.__wpCsp = [];
        document.addEventListener(
          'securitypolicyviolation',
          (e: SecurityPolicyViolationEvent) => {
            let blocked = e.blockedURI || '(none)';
            try {
              const u = new URL(blocked);
              blocked = u.origin + u.pathname;
            } catch {
              /* 'inline', 'eval', … stay as they are */
            }
            const line = `${e.effectiveDirective || e.violatedDirective} blocked ${blocked} on ${location.pathname}`;
            w.__wpCsp.push(line);
            const report = w[binding];
            if (typeof report === 'function') {
              try {
                void (report as (l: string) => unknown)(line);
              } catch {
                /* the window.__wpCsp copy is read at teardown */
              }
            }
          },
          true,
        );
      }, CSP_BINDING);

      const wire = (p: Page) => {
        p.on('pageerror', (e) => findings.push(`pageerror on ${urlShape(p.url())}: ${mask(`${e.name}: ${e.message}`)}`));
        p.on('console', (m) => {
          const text = m.text();
          if (/Refused to|violates the following Content Security Policy/.test(text)) findings.push(`console: ${mask(text)}`);
        });
        p.on('request', (r) => {
          const url = r.url();
          if (url.includes('eyJ') || url.includes('access_token')) {
            findings.push(`token in a request URL (AC-5): ${urlShape(url)}`);
          }
        });
      };
      wire(page);
      context.on('page', wire);

      await use();

      // Belt and braces: violations still sitting in open pages (in case a binding call was lost).
      for (const p of context.pages()) {
        if (p.isClosed()) continue;
        const inPage = await p
          .evaluate(() => (window as unknown as { __wpCsp?: string[] }).__wpCsp ?? [])
          .catch(() => [] as string[]);
        for (const line of inPage) {
          const f = `csp: ${mask(line)}`;
          if (!findings.includes(f)) findings.push(f);
        }
      }
      expect(findings, 'pw-web guard (AC-8 CSP violations / page errors, AC-5 tokens in URLs) must record nothing').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

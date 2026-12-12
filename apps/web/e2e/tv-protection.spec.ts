// 06 AC-14 Vercel protection (plan step 5, batch W2; spec Security → "Vercel protection", Test strategy §2).
// A fresh request context (no storageState, so no bypass cookie; maxRedirects 0) opens /tv/e2e-center.
//   - "open"      : the resolved base URL is localhost (PR CI leaves WP_BASE_URL unset), or TARGET=prod →
//                   200 and the board marker with no cookie or header (a real TV can open it).
//   - "protected" : hosted with TARGET=dev or staging → refused (status ≠ 200, no board marker); then the same request
//                   with `x-vercel-protection-bypass` → 200 and the marker.
// The branch comes from TARGET and the base URL, never from the response. The bypass secret is never printed or put in
// a message. Read-only, no sign-in, no service key: prod-safe (@smoke).
// Expected first result (RED on PR, CI `web e2e`): the "open" branch's first assertion, the raw-GET guard
// `06 TV board not built` (the 01 placeholder has no data-state="starting").
import { expect, test } from '@playwright/test';

const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const PATH = '/tv/e2e-center';
const MARKER = 'data-testid="tv-board"';

test('@smoke AC-14 Vercel protection: open on localhost and prod, protected then bypassed on dev/staging', async ({ playwright }) => {
  const target = process.env.TARGET;
  const mode = LOCAL || target === 'prod' ? 'open' : target === 'dev' || target === 'staging' ? 'protected' : 'unknown';
  const ctx = await playwright.request.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] }, maxRedirects: 0 });
  try {
    if (mode === 'open') {
      const res = await ctx.get(PATH, { headers: { accept: 'text/html' } });
      const body = await res.text();
      expect(body, '06 TV board not built').toContain('data-state="starting"');
      expect(res.status(), `open (${LOCAL ? 'localhost' : 'prod'}): 200 with no cookie or header`).toBe(200);
      expect(body, 'open: board marker').toContain(MARKER);
      return;
    }
    expect(mode, 'hosted run: TARGET must be dev, staging or prod').toBe('protected');
    const refused = await ctx.get(PATH, { headers: { accept: 'text/html' } });
    const refusedBody = await refused.text();
    expect(refused.status(), `protected (${target}): refused without the bypass`).not.toBe(200);
    expect(refusedBody.includes(MARKER), `protected (${target}): no board marker without the bypass`).toBe(false);

    const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    expect(Boolean(secret), 'VERCEL_AUTOMATION_BYPASS_SECRET is set for a protected target').toBe(true);
    const bypassed = await ctx.get(PATH, { headers: { accept: 'text/html', 'x-vercel-protection-bypass': secret! } });
    const bypassedBody = await bypassed.text();
    expect(bypassed.status(), `protected (${target}): 200 with the bypass header`).toBe(200);
    expect(bypassedBody.includes(MARKER), `protected (${target}): board marker with the bypass header`).toBe(true);
  } finally {
    await ctx.dispose();
  }
});

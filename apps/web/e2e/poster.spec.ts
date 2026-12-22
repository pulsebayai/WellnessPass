// 13 P2 — T5 route cases (spec Test strategy §2 rows AC-1, 2, 3, 4, 5, 7, 9 (routes), 10, 11, 12 (escaping), 15;
// architect rulings Q-T1..Q-T5; plan P2). P3 appends the CSP cases, P4/P5 the page cases.
// Routes: GET /console/poster/png?center=<uuid> and /console/poster/print?center=<uuid> (spec API §3).
// N = also on the hosted nightly, read-only (fixture CA …0003 / PA …0004 storage states, fixture centers e2e-center
// and e2e-center-b; center ids read with the service key, so runs without one skip with a reason).
// L = local ephemeral stack only (skipped hosted, with reason): throwaway e2e-tmp-* centers (inactive, hostile name),
// the 401 throwaway sign-in, memberWriteCounts, byte equality with the script (R-1, decision 6).
// No fixture center is ever deactivated; no member, wallet, ledger or audit row is written by these cases.
// Red at the test commit: both routes 404 (no route modules yet).
import fs from 'node:fs';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { signInPaced, storageFor } from './helpers';
import {
  adminDb,
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  fixtureCenterId,
  hasServiceKey,
  memberWriteCounts,
  pinLoginBudget,
  revokeRole,
  runId,
  setCenterActive,
  trackCenterBySlug,
} from './test-utils/admin-db';
import { isLocalStack } from './test-utils/local-sql';
import {
  PCOPY,
  PNG_PATH,
  PRINT_PATH,
  centerLink,
  checkQrPng,
  dataUrls,
  decodePng,
  isPng,
  pngPixels,
  pngUrl,
  printUrl,
  runScript,
  stripDataUrl,
  tagTexts,
  visibleText,
  UCOPY,
  actionLink,
  consoleNav,
  openCenterDetail,
  openPosterPage,
  posterMain,
  previewBox,
} from './test-utils/poster';
import { setActiveCenter } from './test-utils/ops';

const LOCAL_ONLY = 'local stack only: throwaway centers / sign-ins / byte equality (spec Test strategy §4, R-1)';
const NEEDS_KEY = 'needs a service key to read the fixture center ids (local stack or hosted dev)';
const E2E = { slug: 'e2e-center', name: 'E2E Center' } as const;
const E2E_B = { slug: 'e2e-center-b', name: 'E2E Center B' } as const;
const RANDOM_V4 = '5d9b1f2e-8c4a-4e7b-9f61-3a2c0b8d7e45';

function needKey() {
  test.skip(!hasServiceKey(), NEEDS_KEY);
}
function localOnly() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

test.afterAll(async () => {
  if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
});

type Refusal = 400 | 401 | 403 | 503;
type Route = 'png' | 'print';
const ROUTES: Array<[Route, (id: string) => string, string]> = [
  ['png', pngUrl, PNG_PATH],
  ['print', printUrl, PRINT_PATH],
];

const get = (page: Page, url: string) => page.request.get(url, { maxRedirects: 0 });

/** Refusal shape per route (Q-T1); returns the body. No poster bytes, no center name/slug/id, no-store. */
async function expectRefusal(res: APIResponse, route: Route, status: Refusal, what: string, forbidden: string[]): Promise<string> {
  expect(res.status(), `${what}: status`).toBe(status);
  const h = res.headers();
  expect(h['cache-control'], `${what}: Cache-Control`).toBe('no-store');
  expect(h['content-disposition'], `${what}: no attachment`).toBeUndefined();
  const buf = await res.body();
  expect(isPng(buf), `${what}: no PNG bytes`).toBe(false);
  const body = buf.toString('utf8');
  expect(body.includes('WELLNESS PASS'), `${what}: no poster`).toBe(false);
  expect(body.includes('data:image'), `${what}: no image data`).toBe(false);
  expect(body.includes('Check-in code for'), `${what}: no poster alt`).toBe(false);
  expect(body.trimStart().startsWith('{'), `${what}: never JSON`).toBe(false);
  const headerText = Object.entries(h).filter(([k]) => k !== 'set-cookie').map(([k, v]) => `${k}: ${v}`).join('\n');
  for (const s of forbidden) {
    expect(body.includes(s), `${what}: body names "${s}"`).toBe(false);
    expect(headerText.includes(s), `${what}: headers name "${s}"`).toBe(false);
  }
  const copy = PCOPY.refusal[status];
  if (route === 'png') {
    expect(h['content-type'], `${what}: content-type`).toBe('text/plain; charset=utf-8');
    expect(body, `${what}: the h1 sentence only`).toBe(copy.h1);
  } else {
    expect(h['content-type'], `${what}: content-type`).toBe('text/html; charset=utf-8');
    expect(body.trimStart().toLowerCase().startsWith('<!doctype html>'), `${what}: <!doctype html>`).toBe(true);
    expect(body, `${what}: lang="en"`).toMatch(/<html[^>]*\blang="en"/i);
    expect(tagTexts(body, 'title'), `${what}: title`).toEqual([PCOPY.refusalTitle]);
    expect(tagTexts(body, 'h1'), `${what}: one h1`).toEqual([copy.h1]);
    expect(visibleText(body), `${what}: the line`).toContain(copy.line);
    const links = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
    expect(links.length, `${what}: one link`).toBe(1);
    expect(links[0]![1], `${what}: link → /console`).toMatch(/\bhref="\/console"/);
    expect(visibleText(links[0]![2]!), `${what}: link text`).toBe(PCOPY.refusalLink);
    expect(body, `${what}: no script`).not.toMatch(/<script/i);
    expect(body, `${what}: no image`).not.toMatch(/<img/i);
  }
  return body;
}

/** AC-4 / AC-5 on console print HTML for (slug, name). */
function expectPosterParts(html: string, slug: string, name: string, what: string) {
  const text = visibleText(html);
  expect(text, `${what}: credit line`).toContain(PCOPY.creditLine);
  for (const ch of PCOPY.creditLine) expect(ch.charCodeAt(0), `${what}: credit line ASCII`).toBeLessThan(128);
  expect(text, `${what}: no "free"`).not.toMatch(/free/i);
  expect(text, `${what}: old credit line gone`).not.toContain(PCOPY.oldCreditLine);
  expect(text, `${what}: brand line`).toContain(PCOPY.brand);
  expect(tagTexts(html, 'h1'), `${what}: one h1 = the name`).toEqual([name]);
  let from = 0;
  for (const s of PCOPY.steps) {
    const at = text.indexOf(s, from);
    expect(at, `${what}: step "${s}" in order`).toBeGreaterThanOrEqual(0);
    from = at + s.length;
  }
  expect(text, `${what}: center code`).toContain(PCOPY.centerCode(slug));
  expect(html, `${what}: @page A5 portrait`).toMatch(/@page\s*\{\s*size:\s*A5 portrait/);
  expect(dataUrls(html).length, `${what}: exactly one data URL image`).toBe(1);
  expect(html, `${what}: no DRAFT`).not.toMatch(/DRAFT/);
  expect(html, `${what}: no script`).not.toMatch(/<script/i);
  expect(html, `${what}: lang="en"`).toMatch(/<html lang="en">/);
  expect(tagTexts(html, 'title'), `${what}: title`).toEqual([PCOPY.posterTitle(name)]);
  const markup = stripDataUrl(html);
  for (const [label, s] of [['text', text], ['markup', markup]] as const) {
    expect(s, `${what} ${label}: phone-like digits`).not.toMatch(/90000|\+91/);
    expect(s, `${what} ${label}: person name`).not.toMatch(/E2E (Tmp )?Member|E2E Admin|E2E Staff/);
    expect(s, `${what} ${label}: balance`).not.toMatch(/balance|credits left|shakes left/i);
  }
  expect(text, `${what}: no date`).not.toMatch(/\b20\d{2}\b|\b\d{4}-\d{2}-\d{2}\b/);
}

// =====================================================================================================================
// Fixture center admin …0003 (holds e2e-center only)
// =====================================================================================================================
test.describe('13 poster routes: center admin (fixture …0003)', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-1 / AC-15 (N): PNG of own center → 200 image/png attachment e2e-center.png, no-store; 1024 px, ECC M, quiet zone, decodes to the center link', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    const res = await get(page, pngUrl(id));
    expect(res.status(), 'status').toBe(200);
    const h = res.headers();
    expect(h['content-type']).toBe('image/png');
    expect(h['content-disposition']).toBe('attachment; filename="e2e-center.png"');
    expect(h['cache-control']).toBe('no-store');
    const check = await checkQrPng(await res.body());
    expect(check.problems, 'QR checks').toEqual([]);
    expect(check.payload, 'decodes to exactly the center link (literal)').toBe('https://wellness-pass-india.vercel.app/c/e2e-center');
  });

  test('AC-3 / AC-4 / AC-5 / AC-15 (N): print page of own center → 200 text/html inline, no-store; poster parts; embedded PNG = PNG route bytes and decodes to the link', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    const res = await get(page, printUrl(id));
    expect(res.status(), 'status').toBe(200);
    const h = res.headers();
    expect(h['content-type']).toBe('text/html; charset=utf-8');
    expect(h['content-disposition'], 'inline').toBeUndefined();
    expect(h['cache-control']).toBe('no-store');
    const html = (await res.body()).toString('utf8');
    expectPosterParts(html, E2E.slug, E2E.name, 'console print');
    expect(visibleText(html)).not.toContain('Tea is free');
    expect(html, 'alt text').toContain(`alt="${PCOPY.alt(E2E.name)}"`);
    const embedded = Buffer.from(dataUrls(html)[0]!, 'base64');
    const png = await (await get(page, pngUrl(id))).body();
    expect(embedded.equals(png), 'embedded PNG bytes = PNG route bytes (same server)').toBe(true);
    const { qr } = await decodePng(embedded);
    expect(qr?.data).toBe(centerLink(E2E.slug));
  });

  test('AC-2 / AC-3 (L bytes, N pixels/placeholder): console PNG and print page = scripts/center-qr.ts output for e2e-center / "E2E Center"', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    const script = runScript(E2E.slug, E2E.name);
    const png = await (await get(page, pngUrl(id))).body();
    const html = (await (await get(page, printUrl(id))).body()).toString('utf8');
    if (isLocalStack()) {
      expect(png.equals(script.png), 'PNG byte-identical to the script (same runner)').toBe(true);
      expect(html === script.html, 'print page byte-identical to the script HTML').toBe(true);
    } else {
      test.info().annotations.push({ type: 'note', description: 'byte check PR CI only (R-1, decision 6); hosted compares pixels and HTML outside the data URL' });
      const a = await pngPixels(png);
      const b = await pngPixels(script.png);
      expect([a.width, a.height], 'same size').toEqual([b.width, b.height]);
      expect(a.data.equals(b.data), 'same decoded pixels').toBe(true);
      expect(stripDataUrl(html), 'same HTML outside the data URL').toBe(stripDataUrl(script.html));
    }
    expect((await decodePng(png)).qr?.data).toBe(centerLink(E2E.slug));
  });

  test('AC-7 (N): another active center (e2e-center-b) and a random UUID → 403, one body per route, no poster, no center data', async ({ page }) => {
    needKey();
    const own = await fixtureCenterId('e2e-center');
    const other = await fixtureCenterId('e2e-center-b');
    const forbidden = [own, other, RANDOM_V4, E2E.name, E2E_B.name, E2E.slug, E2E_B.slug];
    for (const [route, url] of ROUTES) {
      const b1 = await expectRefusal(await get(page, url(other)), route, 403, `${route} other center`, forbidden);
      const b2 = await expectRefusal(await get(page, url(RANDOM_V4)), route, 403, `${route} random id`, forbidden);
      expect(b2, `${route}: random id body = other-center body`).toBe(b1);
    }
  });

  test('AC-7 / AC-9 (L): an inactive center → the same 403 body as another center', async ({ page }) => {
    localOnly();
    const other = await fixtureCenterId('e2e-center-b');
    const tmp = await createThrowawayCenter();
    await setCenterActive(tmp.id, false);
    const forbidden = [tmp.id, tmp.name, tmp.slug, other, E2E_B.name, E2E_B.slug];
    for (const [route, url] of ROUTES) {
      const b1 = await expectRefusal(await get(page, url(other)), route, 403, `${route} other center`, forbidden);
      const b2 = await expectRefusal(await get(page, url(tmp.id)), route, 403, `${route} inactive center`, forbidden);
      expect(b2, `${route}: inactive body = other-center body`).toBe(b1);
    }
  });

  test('AC-11 (N): missing, empty, malformed or repeated-invalid center → 400; uppercase id → 200', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    const BAD: Array<[string, string]> = [
      ['no center', ''],
      ['center empty', '?center='],
      ['center=abc', '?center=abc'],
      ['UUID minus one char', `?center=${id.slice(0, -1)}`],
      ['repeated, first invalid', `?center=abc&center=${id}`],
    ];
    for (const [route, , path] of ROUTES) {
      for (const [what, search] of BAD) {
        await expectRefusal(await get(page, `${path}${search}`), route, 400, `${route} ${what}`, [E2E.name, E2E.slug]);
      }
      const up = await get(page, `${path}?center=${id.toUpperCase()}`);
      expect(up.status(), `${route}: uppercase id → 200`).toBe(200);
      expect(up.headers()['cache-control']).toBe('no-store');
    }
  });

  test('AC-15 (L): 200s and refusals on both routes write nothing (memberships, ledger, audit counts unchanged)', async ({ page }) => {
    localOnly();
    const id = await fixtureCenterId('e2e-center');
    const other = await fixtureCenterId('e2e-center-b');
    const before = await memberWriteCounts();
    for (const [, url, path] of ROUTES) {
      expect((await get(page, url(id))).status()).toBe(200);
      expect((await get(page, url(id))).status(), 'twice is harmless').toBe(200);
      expect((await get(page, url(other))).status()).toBe(403);
      expect((await get(page, url(RANDOM_V4))).status()).toBe(403);
      expect((await get(page, `${path}?center=abc`)).status()).toBe(400);
    }
    expect(await memberWriteCounts(), 'no membership, ledger or audit row written').toEqual(before);
  });
});

// =====================================================================================================================
// Fixture platform admin …0004
// =====================================================================================================================
test.describe('13 poster routes: platform admin (fixture …0004)', () => {
  test.use({ storageState: storageFor('pa') });

  test('AC-9 route half (L): a throwaway center answers 200 while active and the shared 403 once inactive', async ({ page, browser }) => {
    localOnly();
    const other = await fixtureCenterId('e2e-center-b');
    const tmp = await createThrowawayCenter();
    for (const [, url] of ROUTES) expect((await get(page, url(tmp.id))).status(), 'active throwaway center → 200 (control)').toBe(200);
    await setCenterActive(tmp.id, false);
    for (const [route, url] of ROUTES) {
      await expectRefusal(await get(page, url(tmp.id)), route, 403, `${route} PA inactive`, [tmp.id, tmp.name, tmp.slug]);
    }
    // Same body as the center admin's other-center refusal (one body for every 403).
    const caCtx = await browser.newContext({ storageState: storageFor('ca') });
    try {
      const ca = await caCtx.newPage();
      for (const [route, url] of ROUTES) {
        const caBody = (await (await get(ca, url(other))).body()).toString('utf8');
        const paBody = (await (await get(page, url(tmp.id))).body()).toString('utf8');
        expect(paBody, `${route}: PA inactive body = CA other-center body`).toBe(caBody);
      }
    } finally {
      await caCtx.close();
    }
  });

  test('AC-12 escaping half (L): a center named with < > & " \' → print page escapes it in title, h1 and alt; no markup runs; = script output', async ({ page }) => {
    localOnly();
    const n = `${Math.floor(Math.random() * 9000) + 1000}`;
    const slug = `e2e-tmp-${runId()}-h${n}`;
    const name = `E2E Tmp ${runId()} ${n} <b>&"' x`;
    expect(name.length, 'name fits the DB CHECK (2..80)').toBeLessThanOrEqual(80);
    const { error } = await adminDb().from('centers').insert({ slug, name, is_active: true });
    expect(error?.message ?? null, 'insert hostile-name center').toBeNull();
    const center = await trackCenterBySlug(slug);

    const res = await get(page, printUrl(center.id));
    expect(res.status()).toBe(200);
    const html = (await res.body()).toString('utf8');
    const escaped = `E2E Tmp ${runId()} ${n} &lt;b&gt;&amp;&quot;&#39; x`;
    expect(html.split(escaped).length - 1, 'escaped name in title, h1 and alt').toBe(3);
    expect(html, 'no raw <b> from the name').not.toContain('<b>');
    expect(html).not.toMatch(/<script/i);
    expect(html === runScript(slug, name).html, 'same as the script for the same slug and name').toBe(true);

    const dialogs: string[] = [];
    page.on('dialog', (d) => {
      dialogs.push(d.type());
      void d.dismiss();
    });
    await page.goto(printUrl(center.id));
    await expect(page.locator('h1')).toHaveText(name);
    expect(await page.locator('b').count(), 'no <b> element').toBe(0);
    expect(await page.locator('script').count(), 'no script element').toBe(0);
    expect(await page.title()).toBe(PCOPY.posterTitle(name));
    expect(await page.locator('img').getAttribute('alt')).toBe(PCOPY.alt(name));
    expect(dialogs, 'no dialog opened').toEqual([]);
  });
});

// =====================================================================================================================
// Not signed in / not admitted (AC-10)
// =====================================================================================================================
test.describe('13 poster routes: not signed in / not admitted', () => {
  test('AC-10 (N): signed out, both routes → redirect to /login, no poster bytes', async ({ page }) => {
    for (const [, url] of ROUTES) {
      const res = await get(page, url(RANDOM_V4));
      expect([302, 303, 307, 308], `${url}: redirect`).toContain(res.status());
      expect(new URL(res.headers()['location'] ?? '', 'http://x').pathname, `${url}: → /login`).toBe('/login');
      const body = await res.body();
      expect(isPng(body), 'no PNG').toBe(false);
      expect(body.toString('utf8').includes('WELLNESS PASS'), 'no poster').toBe(false);
    }
  });

  test('AC-10 (L): a signed-in account that is no longer a console admin → 401 on both routes, no poster bytes', async ({ page }) => {
    localOnly();
    test.setTimeout(90_000);
    const tmp = await createThrowawayCenter();
    const user = await createThrowawayUser();
    const assignment = await assignRole(user.id, 'center_admin', tmp.id);
    expect(await signInPaced(page, user.local, pinLoginBudget), 'throwaway center admin signs in').toBe('console');
    expect((await get(page, pngUrl(tmp.id))).status(), 'admitted control → 200').toBe(200);
    await revokeRole(assignment);
    for (const [route, url] of ROUTES) {
      await expectRefusal(await get(page, url(tmp.id)), route, 401, `${route} not admitted`, [tmp.id, tmp.name, tmp.slug, user.local]);
    }
  });
});

// =====================================================================================================================
// 13 P3 — print-path CSP (AC-12 CSP half, N; spec API §4, NFR Security; plan P3). Read-only, fixture CA …0003.
// The print path (200 and every refusal) carries exactly one Content-Security-Policy value equal to the strict
// policy; the PNG route, the console and /console/poster keep the global one (the path entry must not leak).
// Red at the P3 test commit: the print path still carries the global CSP (string mismatch).
// =====================================================================================================================
const STRICT_PRINT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function cspValues(res: APIResponse): string[] {
  return res.headersArray().filter((x) => x.name.toLowerCase() === 'content-security-policy').map((x) => x.value);
}

function expectStrictCsp(res: APIResponse, what: string) {
  expect(cspValues(res), `${what}: exactly one CSP header, equal to the strict print policy`).toEqual([STRICT_PRINT_CSP]);
}

function expectGlobalCsp(res: APIResponse, what: string) {
  const v = cspValues(res);
  expect(v.length, `${what}: exactly one CSP header`).toBe(1);
  expect(v[0], `${what}: not the strict print policy`).not.toBe(STRICT_PRINT_CSP);
  expect(v[0], `${what}: global default-src`).toContain("default-src 'self'");
  expect(v[0], `${what}: global script-src`).toContain("script-src 'self' 'unsafe-inline'");
  expect(v[0], `${what}: global frame-ancestors`).toContain("frame-ancestors 'none'");
}

test.describe('13 P3 print-path CSP: center admin (fixture …0003)', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-12 CSP (N): print 200 carries exactly the strict CSP', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    const res = await get(page, printUrl(id));
    expect(res.status(), 'status').toBe(200);
    expectStrictCsp(res, 'print 200');
  });

  test('AC-12 CSP (N): print refusals (R-403 other center, R-403 random id, R-400) carry exactly the strict CSP', async ({ page }) => {
    needKey();
    const other = await fixtureCenterId('e2e-center-b');
    const r403 = await get(page, printUrl(other));
    expect(r403.status(), 'other center → 403').toBe(403);
    expectStrictCsp(r403, 'print R-403 (other center)');
    const rRandom = await get(page, printUrl(RANDOM_V4));
    expect(rRandom.status(), 'random id → 403').toBe(403);
    expectStrictCsp(rRandom, 'print R-403 (random id)');
    const r400 = await get(page, `${PRINT_PATH}?center=abc`);
    expect(r400.status(), 'malformed id → 400').toBe(400);
    expectStrictCsp(r400, 'print R-400');
  });

  test('AC-12 CSP (N): the PNG route, /console and /console/poster keep the global CSP (path entry does not leak)', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    const png = await get(page, pngUrl(id));
    expect(png.status(), 'PNG 200').toBe(200);
    expectGlobalCsp(png, 'PNG 200');
    expectGlobalCsp(await get(page, `${PNG_PATH}?center=abc`), 'PNG R-400');
    // /console/poster (the page, P4) shares the print path's prefix; whatever its status, the global CSP applies.
    expectGlobalCsp(await get(page, '/console/poster'), '/console/poster');
    expectGlobalCsp(await page.request.get('/console'), '/console');
  });
});

// =====================================================================================================================
// 13 W (P4 + P5) — the console page /console/poster, the nav entry and the platform admin's center-detail section
// (spec AC-6, AC-8, AC-9 detail half, AC-14; ux.md §1a, §2a, §3; plan P4/P5). N = read-only, also hosted (fixture CA
// …0003 / PA …0004; fixture centers read with the service key). L = local only: a throwaway e2e-tmp-* center is
// created and deactivated (never a fixture center).
// Every case asserts its page first (h1 "Check-in poster" on /console/poster; the center name on the detail page).
// Red at the W test commit: /console/poster is a 404 (no h1), there is no "Check-in poster" nav link and the detail
// page has no poster section.
// =====================================================================================================================
const navLinkTexts = async (page: Page) => (await consoleNav(page).getByRole('link').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());

test.describe('13 W poster page: center admin (fixture …0003)', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-6 / AC-14 (N): nav "Check-in poster" (aria-current) directly after "Drinks menu"; the page names E2E Center; both actions name its id', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    await openPosterPage(page);
    expect(await page.title()).toBe(UCOPY.title);
    const link = consoleNav(page).getByRole('link', { name: UCOPY.nav, exact: true });
    await expect(link).toHaveAttribute('href', '/console/poster');
    await expect(link).toHaveAttribute('aria-current', 'page');
    const links = await navLinkTexts(page);
    expect(links.filter((t) => t === UCOPY.nav), 'one "Check-in poster" link').toHaveLength(1);
    expect(links.indexOf(UCOPY.nav), 'directly after "Drinks menu"').toBe(links.indexOf('Drinks menu') + 1);
    await expect(posterMain(page).getByText(UCOPY.intro(E2E.name), { exact: true })).toBeVisible();
    await expect(posterMain(page).getByText(UCOPY.caption(E2E.name, E2E.slug), { exact: true })).toBeVisible();
    await expect(actionLink(posterMain(page), UCOPY.openPrint)).toHaveAttribute('href', printUrl(id));
    await expect(actionLink(posterMain(page), UCOPY.downloadPng)).toHaveAttribute('href', pngUrl(id));
  });

  test('AC-6 / UX-AC-7 (N): "Download PNG" saves e2e-center.png without leaving the page; the file decodes to the center link', async ({ page }) => {
    needKey();
    await openPosterPage(page);
    const before = page.url();
    const link = actionLink(posterMain(page), UCOPY.downloadPng);
    await expect(link).toHaveAttribute('download', /.*/);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe('e2e-center.png');
    expect(page.url(), 'no navigation away from the console page').toBe(before);
    const file = await download.path();
    const check = await checkQrPng(fs.readFileSync(file));
    expect(check.problems, 'QR checks').toEqual([]);
    expect(check.payload).toBe('https://wellness-pass-india.vercel.app/c/e2e-center');
  });

  test('AC-6 (N): "Open print page" opens the print page for E2E Center in a new tab (200, the poster)', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    await openPosterPage(page);
    const link = actionLink(posterMain(page), UCOPY.openPrint);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /(^|\s)noopener(\s|$)/);
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await popup.waitForLoadState();
    const u = new URL(popup.url());
    expect(`${u.pathname}${u.search}`, 'popup URL').toBe(printUrl(id));
    expect((await page.request.get(popup.url(), { maxRedirects: 0 })).status(), 'print page 200').toBe(200);
    expect(await popup.title()).toBe(PCOPY.posterTitle(E2E.name));
    await expect(popup.locator('h1')).toHaveText(E2E.name);
    await expect(popup.locator('img')).toHaveAttribute('alt', PCOPY.alt(E2E.name));
    expect(page.url(), 'the console tab stays on the poster page').toMatch(/\/console\/poster$/);
    await popup.close();
  });

  test('AC-6 (N): the preview box is 240 × 240 at desktop width and shows the real PNG (loaded, alt "Check-in code for E2E Center")', async ({ page }) => {
    needKey();
    const id = await fixtureCenterId('e2e-center');
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPosterPage(page);
    const box = await previewBox(page).boundingBox();
    expect(box, 'preview box rendered').not.toBeNull();
    expect(Math.round(box!.width), 'preview width').toBe(240);
    expect(Math.round(box!.height), 'preview height').toBe(240);
    const img = previewBox(page).getByRole('img', { name: UCOPY.alt(E2E.name), exact: true });
    await expect(img).toHaveAttribute('src', pngUrl(id));
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth), 'the PNG loaded').toBe(1024);
  });
});

test.describe('13 W poster page + detail section: platform admin (fixture …0004)', () => {
  test.use({ storageState: storageFor('pa') });

  test('AC-14 (N): PA nav "Check-in poster" link directly after "Drinks menu"', async ({ page }) => {
    await openPosterPage(page);
    const links = await navLinkTexts(page);
    expect(links.indexOf(UCOPY.nav), 'directly after "Drinks menu"').toBe(links.indexOf('Drinks menu') + 1);
    await expect(consoleNav(page).getByRole('link', { name: UCOPY.nav, exact: true })).toHaveAttribute('aria-current', 'page');
  });

  test('AC-8 (N): active center E2E Center B → the poster page names B and both actions carry B\'s id', async ({ page, context }) => {
    needKey();
    const b = await fixtureCenterId('e2e-center-b');
    await setActiveCenter(context, b);
    await openPosterPage(page);
    await expect(posterMain(page).getByText(UCOPY.intro(E2E_B.name), { exact: true })).toBeVisible();
    await expect(actionLink(posterMain(page), UCOPY.openPrint)).toHaveAttribute('href', printUrl(b));
    await expect(actionLink(posterMain(page), UCOPY.downloadPng)).toHaveAttribute('href', pngUrl(b));
  });

  test('AC-8 / UX-AC-12 (N): cookie = E2E Center B, detail page of E2E Center → poster section between the details and "Center admins"; both actions name E2E Center\'s id; routes 200; PNG decodes to e2e-center', async ({ page, context }) => {
    needKey();
    const a = await fixtureCenterId('e2e-center');
    const b = await fixtureCenterId('e2e-center-b');
    await setActiveCenter(context, b);
    await openCenterDetail(page, E2E.slug, E2E.name);
    const m = posterMain(page);
    const h2 = m.getByRole('heading', { level: 2, name: UCOPY.detailH2, exact: true });
    await expect(h2).toBeVisible();
    const admins = m.getByRole('heading', { level: 2, name: 'Center admins', exact: true });
    const [hy, ay, dly] = [(await h2.boundingBox())!.y, (await admins.boundingBox())!.y, (await m.locator('dl').first().boundingBox())!.y];
    expect(dly, 'details list above the section').toBeLessThan(hy);
    expect(hy, 'section above "Center admins"').toBeLessThan(ay);
    await expect(m.getByText(UCOPY.detailLine(E2E.name), { exact: true })).toBeVisible();
    const png = actionLink(m, UCOPY.detailPng);
    const print = actionLink(m, UCOPY.detailPrint);
    await expect(png).toHaveAttribute('href', pngUrl(a));
    await expect(print).toHaveAttribute('href', printUrl(a));
    await expect(print).toHaveAttribute('target', '_blank');
    for (const l of [png, print]) expect(await l.getAttribute('href'), 'never the cookie\'s center').not.toContain(b);
    expect(await m.getByTestId('poster-preview').count(), 'no preview on the detail page').toBe(0);
    const pngRes = await get(page, pngUrl(a));
    expect(pngRes.status()).toBe(200);
    expect((await decodePng(await pngRes.body())).qr?.data).toBe(centerLink(E2E.slug));
    const printRes = await get(page, printUrl(a));
    expect(printRes.status()).toBe(200);
    expect(tagTexts((await printRes.body()).toString('utf8'), 'h1')).toEqual([E2E.name]);
  });

  test('AC-9 / UX-AC-12 detail half (L): a throwaway center shows the section while active and none of it once inactive', async ({ page }) => {
    localOnly();
    const tmp = await createThrowawayCenter();
    await openCenterDetail(page, tmp.slug, tmp.name);
    const m = posterMain(page);
    await expect(m.getByRole('heading', { level: 2, name: UCOPY.detailH2, exact: true }), 'control: active → section').toBeVisible();
    await expect(actionLink(m, UCOPY.detailPng)).toHaveAttribute('href', pngUrl(tmp.id));
    await setCenterActive(tmp.id, false);
    await openCenterDetail(page, tmp.slug, tmp.name);
    await expect(m.getByText("This center is inactive. Its staff and admins can't use it.")).toBeVisible();
    await expect(m.getByRole('heading', { name: UCOPY.detailH2, exact: true })).toHaveCount(0);
    await expect(m.getByRole('link', { name: UCOPY.detailPng })).toHaveCount(0);
    await expect(m.getByRole('link', { name: /Open print page/ })).toHaveCount(0);
    await expect(m.locator('a[href^="/console/poster"]')).toHaveCount(0);
  });
});

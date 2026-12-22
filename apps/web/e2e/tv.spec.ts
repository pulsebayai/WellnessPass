// 06 TV board, prod-safe smoke (existing-test change #5, owner O-11; plan step 5, batch W2; spec AC-3, AC-4, AC-4b,
// UX-AC-1, 2, 21/27 (prod-safe parts), 25, 33; Test strategy §2 "tv.spec.ts").
// Replaces the 01 placeholder test on /tv/demo (`demo` is a reserved slug and is now a 404). Every old assertion is
// kept, on the valid unknown slug /tv/zz-smoke-06: heading "Queue" (09; was "Token board"), "Wellness Pass" (now exact), tv-clock
// HH:MM (now anchored, once started), no phone in the body text (kept, plus the stricter outerHTML check), no console
// errors.
// Read-only and prod-safe: no sign-in, no service key, no data written; an unknown slug, so no member data exists to
// show (`--grep @smoke --no-deps`). The live check reads the real stack as anon (06-M1).
// Expected first result (RED, CI `web e2e`): the named guards — raw-GET tests `06 TV board not built` (no
// `data-state="starting"` in the 01 placeholder), page tests `06 TV board not built` (no tv-board), 404 tests
// `06 slug check not built` (today /tv/BAD_, /tv/demo … are 200).
import { expect, test, type Page } from '@playwright/test';
import { collectConsoleErrors } from './helpers';
import { COPY, FALLBACK_BLOCK, PRIVACY, board, guardBoard, visibleFallback } from './test-utils/tv';

const SLUG = 'zz-smoke-06';
const PATH = `/tv/${SLUG}`;
const SECURITY_HEADERS = [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'x-frame-options',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'cross-origin-embedder-policy',
];

const styles = (html: string) => [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
const inlineScripts = (html: string) => [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test.describe('no JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('@smoke AC-3 server HTML (raw GET): shell, TV_CSS, TV_WATCHDOG_JS, two tv-fallback, no tokens or personal data', async ({ page, request }) => {
    const res = await request.get(PATH, { headers: { accept: 'text/html' } });
    const html = await res.text();
    expect(html, '06 TV board not built').toContain('data-state="starting"');
    const { TV_CSS, TV_NOSCRIPT_CSS, TV_WATCHDOG_JS } = await import('../lib/tv-labels');

    expect(res.status(), 'HTTP 200').toBe(200);
    expect(html.trimStart(), '<!doctype html>').toMatch(/^<!doctype html>/i);
    expect(html, '<html lang="en">').toMatch(/<html\b[^>]*\blang="en"/);
    expect(html, 'title').toContain(`<title>${COPY.title}</title>`);
    expect(html, 'meta robots noindex, nofollow').toMatch(/<meta\b[^>]*\bname="robots"[^>]*\bcontent="noindex, nofollow"/);
    expect(styles(html), 'a <style> whose text equals TV_CSS').toContain(TV_CSS);
    expect(styles(html), 'a <style> (in <noscript>) whose text equals TV_NOSCRIPT_CSS').toContain(TV_NOSCRIPT_CSS);
    expect(inlineScripts(html).filter((s) => s === TV_WATCHDOG_JS).length, 'exactly one inline <script> = TV_WATCHDOG_JS').toBe(1);
    expect(html.match(/data-testid="tv-fallback"/g)?.length ?? 0, 'exactly two tv-fallback').toBe(2);
    for (const id of ['tv-row-', 'tv-empty-', 'tv-overflow-']) expect(html, `no ${id} test id`).not.toContain(`data-testid="${id}`);
    expect(html, 'no +91').not.toMatch(PRIVACY.plus91);
    expect(html, 'no 10-digit run starting 6–9').not.toMatch(PRIVACY.phone);
    expect(html, 'no UUID').not.toMatch(PRIVACY.uuid);
    expect(/<title>([^<]*)<\/title>/.exec(html)?.[1], 'slug not in <title>').not.toContain(SLUG);
    // 09 (UX-AC-18, AC-11, AC-13): the header's name and date elements are in the server HTML, both empty.
    expect(html, '09: tv-center-name present and empty in the server HTML').toMatch(/<p\b[^>]*\bdata-testid="tv-center-name"[^>]*><\/p>/);
    expect(html, '09: tv-date present and empty in the server HTML').toMatch(/<p\b[^>]*\bdata-testid="tv-date"[^>]*><\/p>/);

    // Same document parsed with scripting off (noscript content is markup): structure and class rules.
    await page.goto(PATH);
    const b = board(page);
    await expect(b, 'one tv-board').toHaveCount(1);
    expect(await b.evaluate((e) => e.tagName.toLowerCase()), 'tv-board is main').toBe('main');
    await expect(b).toHaveAttribute('id', 'tv-board');
    await expect(b).toHaveAttribute('data-state', 'starting');
    await expect(page.getByTestId('tv-clock')).toHaveText(COPY.clockPlaceholder);
    // 09 (UX-AC-18): one empty tv-center-name and one empty tv-date in the parsed server document
    for (const id of ['tv-center-name', 'tv-date']) {
      await expect(page.getByTestId(id), `09: one ${id}`).toHaveCount(1);
      await expect(page.getByTestId(id), `09: ${id} empty before the client runs`).toHaveText('');
    }
    for (const id of ['tv-column-tea', 'tv-column-shake', 'tv-panel-starting']) await expect(page.getByTestId(id), id).toHaveCount(1);
    await expect(page.getByTestId('tv-connection')).toHaveText(COPY.connecting);
    await expect(page.getByTestId('tv-fallback'), 'two tv-fallback').toHaveCount(2);
    await expect(page.locator('noscript [data-testid="tv-fallback"]'), 'one tv-fallback inside <noscript>').toHaveCount(1);
    await expect(b.locator('[data-testid="tv-fallback"]'), 'one tv-fallback inside tv-board').toHaveCount(1);
    expect(await page.locator('body').innerText(), 'slug not in visible text').not.toContain(SLUG);

    const css = TV_CSS + '\n' + TV_NOSCRIPT_CSS;
    const classed = await page.locator('[data-testid="tv-board"], [data-testid="tv-board"] [class], noscript [class]').all();
    const classes = new Set<string>();
    for (const el of classed) for (const c of ((await el.getAttribute('class')) ?? '').split(/\s+/).filter(Boolean)) classes.add(c);
    expect(classes.size, 'classes found inside tv-board and <noscript>').toBeGreaterThan(0);
    for (const c of classes) {
      expect(c, `class "${c}" starts with tv-`).toMatch(/^tv-/);
      expect(new RegExp(`\\.${escRe(c)}(?![\\w-])`).test(css), `class "${c}" has a selector in TV_CSS or TV_NOSCRIPT_CSS`).toBe(true);
    }
  });

  test('@smoke UX-AC-25 no-JS fallback', async ({ page }) => {
    await page.goto(PATH);
    await guardBoard(page);
    await expect(visibleFallback(page), 'one visible tv-fallback').toHaveCount(1);
    await expect(visibleFallback(page)).toHaveText(FALLBACK_BLOCK);
    await expect(page.getByTestId('tv-panel-starting')).toBeHidden();
    await expect(page.getByTestId('tv-connection')).toBeHidden();
    expect(await page.locator('body').innerText(), 'no token digits on the page').not.toMatch(/\b\d{3,4}\b/);
  });
});

test('@smoke AC-4 headers equal /c/<slug>\'s security headers, no-store, no Set-Cookie', async ({ request }) => {
  const res = await request.get(PATH, { headers: { accept: 'text/html' } });
  expect(await res.text(), '06 TV board not built').toContain('data-state="starting"');
  expect(res.status(), 'HTTP 200').toBe(200);
  const h = res.headers();
  expect(h['content-type'], 'Content-Type').toBe('text/html; charset=utf-8');
  expect(h['cache-control'], 'Cache-Control contains no-store').toContain('no-store');
  expect(res.headersArray().filter((x) => x.name.toLowerCase() === 'set-cookie'), 'no Set-Cookie').toEqual([]);
  expect(h['x-wp-release'], 'no x-wp-release').toBeUndefined();
  expect(h['x-robots-tag'], 'no X-Robots-Tag').toBeUndefined();

  const c = await request.get(`/c/${SLUG}`, { headers: { accept: 'text/html' } });
  expect(c.status(), '/c/<slug> status').toBe(200);
  const ch = c.headers();
  expect(ch['content-security-policy'], '/c/<slug> carries a CSP (not vacuous)').toBeTruthy();
  for (const name of SECURITY_HEADERS) {
    if (ch[name] !== undefined) expect(h[name], `${name} equals /c/<slug>'s`).toBe(ch[name]);
  }
});

test('@smoke UX-AC-1 title and lang', async ({ page }) => {
  await page.goto(PATH);
  await guardBoard(page);
  await expect(page).toHaveTitle(COPY.title);
  expect(await page.title(), 'title has no slug').not.toContain(SLUG);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('@smoke UX-AC-2 header, tv-clock, Tea left of Shake, live within 2 × 2000 + 1000 ms, no console errors', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto(PATH);
  await guardBoard(page);
  await expect(board(page), 'live within 2 × 2000 + 1000 ms').toHaveAttribute('data-state', 'live', { timeout: 5000 });
  await expect(page.getByRole('heading', { name: 'Queue' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: COPY.heading, exact: true })).toBeVisible();
  await expect(page.getByText(COPY.eyebrow, { exact: true })).toBeVisible();
  await expect(page.getByTestId('tv-clock')).toHaveText(/^\d{1,2}:\d{2}$/);
  // 09 (AC-13, UX-AC-16): IST date beside the clock once live; an unknown slug shows no center name (UX-AC-21)
  await expect(page.getByTestId('tv-date'), '09: tv-date is Ddd D Mon').toHaveText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/);
  await expect(page.getByTestId('tv-center-name'), '09: unknown slug → no center name').toHaveText('');
  const tea = (await page.getByRole('heading', { level: 2, name: COPY.tea, exact: true }).boundingBox())!;
  const shake = (await page.getByRole('heading', { level: 2, name: COPY.shake, exact: true }).boundingBox())!;
  expect(tea.x, 'Tea left of Shake').toBeLessThan(shake.x);
  const body = await page.locator('body').innerText();
  expect(body).not.toMatch(/(\+91|\b[6-9]\d{9}\b)/);
  expect(errors).toEqual([]);
});

test('@smoke UX-AC-21/27 (prod-safe part): outerHTML without +91, 10-digit 6–9 run, UUID or tv-row-', async ({ page }) => {
  await page.goto(PATH);
  await guardBoard(page);
  await expect(board(page)).toHaveAttribute('data-state', 'live', { timeout: 5000 });
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  expect(html, 'no +91').not.toMatch(PRIVACY.plus91);
  expect(html, 'no 10-digit run starting 6–9').not.toMatch(PRIVACY.phone);
  expect(html, 'no UUID').not.toMatch(PRIVACY.uuid);
  expect(html, 'no tv-row- (unknown slug: no rows)').not.toContain('tv-row-');
});

test('@smoke AC-4b/UX-AC-33 invalid or reserved slug → 404 like /c/BAD_', async ({ page, request }) => {
  const supabase: string[] = [];
  page.on('request', (r) => {
    if (/\/(rest|auth|functions|realtime|storage)\/v1\//.test(new URL(r.url()).pathname)) supabase.push(r.url());
  });
  const visible = async (p: Page) => (await p.locator('body').innerText()).replace(/\s+/g, ' ').trim();
  // The anon key is set for every run of this spec (ci.yml web e2e: "Export local keys"; regression.yml: job env
  // SUPABASE_ANON_KEY for dev, staging and prod smoke), so a missing key is a set-up error, never a silent skip.
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  expect(anonKey, 'SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY) must be set: the "anon key not in the 404 body" check needs it').toBeTruthy();
  const reference = await page.goto('/c/BAD_');
  const referenceStatus = reference?.status();
  const referenceText = await visible(page);

  for (const slug of ['BAD_', 'a', 'a'.repeat(41), 'demo', 'tv', 'admin']) {
    const res = await page.goto(`/tv/${slug}`);
    expect(res?.status(), '06 slug check not built').toBe(404);
    expect(referenceStatus, 'reference /c/BAD_ is a 404').toBe(404);
    expect(await visible(page), `/tv/${slug.slice(0, 12)}…: body text = /c/BAD_'s`).toBe(referenceText);
    await expect(board(page), `/tv/${slug.slice(0, 12)}…: no tv-board`).toHaveCount(0);
    await expect(page.getByTestId('tv-fallback'), `/tv/${slug.slice(0, 12)}…: no tv-fallback`).toHaveCount(0);
    const raw = await request.get(`/tv/${slug}`, { headers: { accept: 'text/html' } });
    expect(raw.status(), `/tv/${slug.slice(0, 12)}… raw GET: 404`).toBe(404);
    expect((await raw.text()).includes(anonKey!),`/tv/${slug.slice(0, 12)}…: anon key not in the body`).toBe(false);
  }
  await page.waitForTimeout(500);
  expect(supabase, 'no request to the Supabase API').toEqual([]);
});

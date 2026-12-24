// 14 pw-con S11 (batch W-MEMBER-A; moved from S12 by I-5): the `/c/<slug>` landing links to the web app (AC-9, OD-4,
// D-47 amended by D-71; ux §1, UX-AC-W11 console half). The page keeps its h1 and both sentences word for word
// (checkin-landing.spec.ts and smoke.spec.ts:68 stay unedited) and adds one link "Check in in your browser" below them,
// href exactly `${NEXT_PUBLIC_WP_WEB_APP_URL}/checkin/<slug>`, `data-testid="c-checkin-link"`, button style ≥ 48 px.
// Text is identical for every valid slug (no centre name, no existence oracle); the page makes no network read (no
// Supabase call, nothing from the web-app origin). Read-only, no sign-in: safe for prod (`--grep @smoke --no-deps`).
// Expected web-app origin: NEXT_PUBLIC_WP_WEB_APP_URL or WEB_APP_ORIGIN from the environment; on the local/CI stack the
// pinned C-3 origin http://127.0.0.1:8081 (the console job builds with it; scripts/tests/web-app-wiring.test.sh pins
// it). A hosted run without either variable fails loudly (spec T8: never skipped).
// Red at the test commit: no `c-checkin-link` on the page.
import { expect, test, type Page, type Request } from '@playwright/test';

const LOCAL_WEB_APP_ORIGIN = 'http://127.0.0.1:8081';
const LINK_TEXT = 'Check in in your browser';
const BODY = 'To check in, open the Wellness Pass app and tap Check in.';
const CAMERA_NOTE = /Scanning this code with your phone camera doesn['’]t check you in\./;

function expectedOrigin(baseURL: string | undefined): string {
  const fromEnv = process.env.NEXT_PUBLIC_WP_WEB_APP_URL || process.env.WEB_APP_ORIGIN;
  if (fromEnv) return fromEnv;
  const local = !baseURL || baseURL.startsWith('http://localhost') || baseURL.startsWith('http://127.0.0.1');
  if (local) return LOCAL_WEB_APP_ORIGIN;
  throw new Error('hosted run: set WEB_APP_ORIGIN (the web-app origin of this environment) for the /c link check');
}

/** Opens /c/<slug>, checks the unchanged copy and the link, returns the body text and every request URL of the load. */
async function landing(page: Page, slug: string, origin: string): Promise<{ text: string; requests: string[] }> {
  const requests: string[] = [];
  const onRequest = (r: Request) => requests.push(r.url());
  page.on('request', onRequest);
  const res = await page.goto(`/c/${slug}`);
  expect(res?.status(), `/c/${slug} status`).toBe(200);
  await page.waitForLoadState('networkidle');
  page.off('request', onRequest);
  expect(requests.length, 'the request log saw the page load').toBeGreaterThan(0);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Wellness Pass');
  const body = page.getByText(BODY, { exact: true });
  const note = page.getByText(CAMERA_NOTE);
  await expect(body).toBeVisible();
  await expect(note).toBeVisible();

  const link = page.getByTestId('c-checkin-link');
  await expect(link, 'one web check-in link').toHaveCount(1);
  await expect(link).toBeVisible();
  expect(await link.evaluate((el) => el.tagName.toLowerCase()), 'a real link (<a>)').toBe('a');
  await expect(link).toHaveText(LINK_TEXT);
  await expect(link).toHaveAccessibleName(LINK_TEXT);
  await expect(page.getByRole('link', { name: LINK_TEXT, exact: true })).toHaveCount(1);
  await expect(link).toHaveAttribute('href', `${origin}/checkin/${slug}`);

  // Below the two sentences, button style: ≥ 48 px high (ux §1: 52 px, full width).
  const [lb, nb] = [await link.boundingBox(), await note.boundingBox()];
  expect(lb && nb && lb.y >= nb.y + nb.height - 1, 'the link sits below the two sentences').toBe(true);
  expect(lb && lb.height >= 47.5, `link target ≥ 48 px high (got ${lb?.height})`).toBe(true);

  return { text: await page.locator('body').innerText(), requests };
}

test('@smoke /c/<slug>: "Check in in your browser" → <web-app>/checkin/<slug>; same text for two slugs; both sentences kept; no network read', async ({
  page,
  baseURL,
}) => {
  const origin = expectedOrigin(baseURL);
  const a = await landing(page, 'smoke-check', origin);
  const b = await landing(page, 'valid-unknown', origin);
  expect(b.text, 'identical visible text for every valid slug (no existence oracle, D-47)').toBe(a.text);
  expect(a.text).not.toMatch(/E2E Center|smoke-check|valid-unknown/);

  for (const { requests } of [a, b]) {
    for (const url of requests) {
      const u = new URL(url);
      expect(u.origin, `no request to the web-app origin (${u.pathname})`).not.toBe(new URL(origin).origin);
      expect(u.pathname, 'no Supabase read').not.toMatch(/\/(rest|auth|functions|realtime|storage)\/v1\//);
      expect(u.hostname, 'no Supabase host').not.toMatch(/\.supabase\.co$/);
    }
  }
});

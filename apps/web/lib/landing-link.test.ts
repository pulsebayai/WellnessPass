// 14 S11 (batch W-MEMBER-A; AC-9, OD-4, D-47 amended by D-71; spec API §4, plan S11): the `/c/<slug>` page shows one
// link "Check in in your browser" to `${NEXT_PUBLIC_WP_WEB_APP_URL}/checkin/<slug>` only when that variable is an
// origin matching `^https://[a-z0-9-]+(\.[a-z0-9-]+)+$|^http://(localhost|127\.0\.0\.1):[0-9]{2,5}$` (checked at module
// load); unset or anything else → no link, and the page is exactly the link-less page (h1 + the two sentences, word for
// word). Text is the same for every valid slug; an invalid slug is still notFound(). The rendered page in a browser
// (and with the CI origin) is proven by e2e/checkin-landing-web-app.spec.ts; "reads nothing" by landing-no-db.test.ts.
// Harness (as poster-pages.test.ts): the server page is called as an async function and rendered with react-dom/server;
// the module is re-imported per value (vi.resetModules), so a module-load check sees the value under test.
// Red at the test commit: no link is rendered for a valid origin (the page has no link yet).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

const VAR = 'NEXT_PUBLIC_WP_WEB_APP_URL';
const LINK_TEXT = 'Check in in your browser';
const BODY = 'To check in, open the Wellness Pass app and tap Check in.';
const CAMERA_NOTE = 'Scanning this code with your phone camera doesn’t check you in.';

type PageFn = (p: { params: Promise<{ slug: string }> }) => Promise<ReactElement>;

let saved: string | undefined;
beforeEach(() => {
  saved = process.env[VAR];
});
afterEach(() => {
  if (saved === undefined) delete process.env[VAR];
  else process.env[VAR] = saved;
  vi.resetModules();
});

/** Renders /c/<slug> with the variable set to `value` (undefined = unset) before the page module loads. */
async function render(value: string | undefined, slug = 'e2e-center'): Promise<string> {
  if (value === undefined) delete process.env[VAR];
  else process.env[VAR] = value;
  vi.resetModules();
  const mod = (await import('../app/c/[slug]/page')) as unknown as { default: PageFn };
  const el = await mod.default({ params: Promise.resolve({ slug }) });
  return renderToStaticMarkup(el);
}

const anchors = (html: string) => [...html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g)].map((m) => m[0]);
const hrefOf = (a: string) => /\bhref="([^"]*)"/.exec(a)?.[1] ?? null;
const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

describe('/c/<slug> web check-in link (14 S11, AC-9)', () => {
  it('valid origins: exactly one <a>, href = origin + /checkin/<slug>, text "Check in in your browser", data-testid c-checkin-link; both sentences kept', async () => {
    for (const origin of [
      'https://wellnesspass-app-dev.vercel.app',
      'https://wellnesspass-app-staging.vercel.app',
      'https://wellness-pass-app.vercel.app',
      'http://127.0.0.1:8081',
      'http://localhost:8081',
    ]) {
      const html = await render(origin);
      const as = anchors(html);
      expect(as, `${origin}: one link`).toHaveLength(1);
      const a = as[0]!;
      expect(hrefOf(a), `${origin}: href`).toBe(`${origin}/checkin/e2e-center`);
      expect(textOf(a), `${origin}: link text`).toBe(LINK_TEXT);
      expect(a, `${origin}: test id`).toMatch(/\bdata-testid="c-checkin-link"/);
      const text = textOf(html);
      expect(text).toContain('Wellness Pass');
      expect(text).toContain(BODY);
      expect(text).toContain(CAMERA_NOTE);
      // Below the two sentences in document order.
      expect(html.indexOf(LINK_TEXT), `${origin}: link after the camera note`).toBeGreaterThan(html.indexOf('Scanning this code'));
    }
  });

  it('unset or not an origin → no link, the page is exactly the link-less page', async () => {
    const plain = await render(undefined);
    expect(anchors(plain), 'unset: no link').toEqual([]);
    expect(textOf(plain)).toContain(BODY);
    expect(textOf(plain)).toContain(CAMERA_NOTE);
    for (const bad of [
      '',
      ' ',
      'https://wellnesspass-app-dev.vercel.app/',
      'https://wellnesspass-app-dev.vercel.app/x',
      'https://wellnesspass-app-dev.vercel.app?x=1',
      'https://wellnesspass-app-dev.vercel.app#x',
      'http://wellnesspass-app-dev.vercel.app',
      'https://Wellnesspass-App-Dev.vercel.app',
      ' https://wellnesspass-app-dev.vercel.app',
      'https://wellnesspass-app-dev.vercel.app ',
      'https://user@wellnesspass-app-dev.vercel.app',
      'https://wellnesspass-app-dev.vercel.app:443',
      'https://localhost',
      'https://*.vercel.app',
      'https://a..b',
      'http://127.0.0.1',
      'http://127.0.0.1:8081/',
      'http://localhost:1',
      'http://localhost:123456',
      'http://10.0.0.1:8081',
      'javascript:alert(1)',
      'data:text/html,x',
      '//wellnesspass-app-dev.vercel.app',
      'https://wellnesspass-app-dev.vercel.app,https://evil.example',
    ]) {
      const html = await render(bad);
      expect(anchors(html), `${JSON.stringify(bad)}: no link`).toEqual([]);
      expect(html, `${JSON.stringify(bad)}: same page as unset`).toBe(plain);
    }
  });

  it('same text for every valid slug; only the href carries the slug; an invalid slug is notFound()', async () => {
    const origin = 'https://wellnesspass-app-dev.vercel.app';
    const a = await render(origin, 'e2e-center');
    const b = await render(origin, 'valid-unknown');
    expect(textOf(a), 'identical visible text').toBe(textOf(b));
    expect(textOf(a)).not.toContain('e2e-center');
    expect(hrefOf(anchors(b)[0] ?? '')).toBe(`${origin}/checkin/valid-unknown`);
    await expect(render(origin, 'BAD_slug')).rejects.toThrow('NEXT_NOT_FOUND');
  });
});

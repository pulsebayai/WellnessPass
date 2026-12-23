// 14 pw-web S11 (batch W-MEMBER-A): deep links on the web app, where every route is a public URL (D-51 amended by
// D-71). AC-10: params stay ids, flags or numbers checked against the screen's own read; no screen renders param text;
// `/_sitemap` and unknown paths show the fixed not-found screen (which never renders the link); `e2e-scan` is absent.
// AC-11 / C-1 / UX-AC-W13: `/scan` on web is the static "No camera in the browser" screen (not the not-found screen),
// asks for no camera, reads nothing, and "Back to home" goes to `/`. ux §0.9 titles: `/scan` "Check in · Wellness
// Pass", not found "Not found · Wellness Pass", visit status "Your visit · Wellness Pass" (never a param, name or token).
// Replaces Maestro `checkin-permission` on web (spec T7: Android-only flow).
// Data (spec T9): the fixture member (…0001) signs in and reads only; it has no active visit, so `/visit` with any
// centre id shows the ended state from its own read. pin-login paced per IP (pinLoginBudget).
// Red at the test commit: the titles (`/scan`, not found, `/_sitemap`, `/visit` keep the last title set, e.g.
// "Sign in · Wellness Pass"). The screens themselves exist since S6 (scan.web.tsx) and #69 (NotFoundScreen).
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { pinLoginBudget } from '../test-utils/admin-db';
import { phoneInput } from './test-utils/signin';
import { NOT_FOUND_TITLE, SCAN_BODY, SCAN_TITLE, TITLES, hero, isRest, record, signInFixtureMember } from './test-utils/member';

/** Text that must never reach the screen or the title: typed so any part of it is recognisable. */
const PROBE = 'WPPROBE7';
const PAYLOAD = `${PROBE} <b>injected</b> Order placed`;
const enc = encodeURIComponent;

const scanScreen = (page: Page) => page.getByTestId('scan-web');
const notFound = (page: Page) => page.getByTestId('not-found-screen');

/** Counts camera requests from the page (getUserMedia, camera permission queries) from document start. */
async function spyCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __wpCamera: string[] };
    w.__wpCamera = [];
    const md = navigator.mediaDevices as MediaDevices | undefined;
    if (md && typeof md.getUserMedia === 'function') {
      md.getUserMedia = (c?: MediaStreamConstraints) => {
        w.__wpCamera.push(`getUserMedia ${JSON.stringify(c ?? {})}`);
        return Promise.reject(new DOMException('blocked by test', 'NotAllowedError'));
      };
    }
    const perms = navigator.permissions as Permissions | undefined;
    if (perms && typeof perms.query === 'function') {
      const q = perms.query.bind(perms);
      perms.query = (d: PermissionDescriptor) => {
        if ((d as { name?: string }).name === 'camera') w.__wpCamera.push('permissions.query camera');
        return q(d);
      };
    }
  });
}
const cameraCalls = (page: Page) => page.evaluate(() => (window as unknown as { __wpCamera?: string[] }).__wpCamera ?? []);

/** Neither the body text nor the title carries the probe (or any part of the payload). */
async function expectNoParamText(page: Page): Promise<void> {
  await page.waitForTimeout(1_500); // the screen's first read has answered
  const text = await page.locator('body').innerText();
  expect(text, 'no param text on screen (D-51)').not.toContain(PROBE);
  expect(text).not.toContain('injected');
  expect(text, 'no success notice from a param').not.toContain('Order placed');
  expect(await page.title(), 'no param text in the title').not.toContain(PROBE);
}

async function expectScanScreen(page: Page): Promise<void> {
  await expect(scanScreen(page)).toBeVisible({ timeout: 20_000 });
  await expect(scanScreen(page).getByText(SCAN_TITLE, { exact: true })).toBeVisible();
  await expect(scanScreen(page).getByText(SCAN_BODY, { exact: true })).toBeVisible();
  await expect(scanScreen(page).getByText('Back to home', { exact: true })).toBeVisible();
  await expect(notFound(page), '/scan is not the not-found screen (C-1)').toHaveCount(0);
  await expect(page).toHaveTitle(TITLES.checkIn);
}

async function expectNotFound(page: Page): Promise<void> {
  await expect(notFound(page)).toBeVisible({ timeout: 20_000 });
  await expect(notFound(page).getByText(NOT_FOUND_TITLE, { exact: true })).toBeVisible();
  await expect(page).toHaveTitle(TITLES.notFound);
}

test.describe('web deep links (S11; AC-10, AC-11, C-1; ux §0.9, §0.10, §3; UX-AC-W13)', () => {
  test.beforeAll(async () => {
    // Per project: /scan signed in 1 + visit params 1.
    await pinLoginBudget.prepare(2);
  });

  test('signed out /scan: static no-camera screen, title "Check in · Wellness Pass", no camera request, no server read; Back to home → Sign in', async ({ page }) => {
    await spyCamera(page);
    const reads = record(page, (r) => isRest(r) || new URL(r.url()).pathname.includes('/functions/v1/'));
    await page.goto('/scan');
    await expectScanScreen(page);
    await page.waitForTimeout(1_000);
    expect(await cameraCalls(page), 'no camera request on web').toEqual([]);
    expect(reads.list.map((r) => r.path), '/scan reads nothing').toEqual([]);

    await scanScreen(page).getByText('Back to home', { exact: true }).click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(page).toHaveTitle(TITLES.signIn);
  });

  test('signed in /scan: the same static screen; Back to home → the wallet with "Wellness Pass"', async ({ page }) => {
    await spyCamera(page);
    await signInFixtureMember(page);
    await page.goto('/scan');
    await expectScanScreen(page);
    expect(await cameraCalls(page)).toEqual([]);
    await scanScreen(page).getByText('Back to home', { exact: true }).click();
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(page).toHaveTitle(TITLES.home);
  });

  test('/_sitemap: the fixed not-found screen (no route list), title "Not found · Wellness Pass"', async ({ page }) => {
    await page.goto('/_sitemap');
    await expectNotFound(page);
    const text = await page.locator('body').innerText();
    for (const route of ['sitemap', 'e2e-scan', 'checkin', 'visit', 'queue', '[slug]']) {
      expect(text.toLowerCase(), `no route "${route}" listed`).not.toContain(route);
    }
    await notFound(page).getByTestId('not-found-home').click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('unknown path with markup and a query: not-found screen, nothing of the link shown, title "Not found · Wellness Pass"', async ({ page }) => {
    const res = await page.goto(`/nope-${PROBE}/${enc('<script>alert(1)</script>')}?q=${enc(PAYLOAD)}#${PROBE}`);
    expect(res?.status(), 'the SPA fallback serves index.html').toBe(200);
    await expectNotFound(page);
    await expectNoParamText(page);
    const text = await page.locator('body').innerText();
    expect(text).not.toContain('nope');
    expect(text).not.toContain('alert');
  });

  test('e2e-scan is absent on web: /e2e-scan?url=… shows the not-found screen and no link text', async ({ page }) => {
    await page.goto(`/e2e-scan?url=${enc(`https://wellnesspass-dev.vercel.app/c/e2e-center?x=${PROBE}`)}`);
    await expectNotFound(page);
    await expectNoParamText(page);
    const text = await page.locator('body').innerText();
    expect(text).not.toContain('wellnesspass-dev');
    expect(text).not.toContain('e2e-center');
  });

  test('signed in /visit?centerId&notice&placed: no param text, no "Order placed", title "Your visit · Wellness Pass"; no centerId → home', async ({ page }) => {
    await signInFixtureMember(page);
    // A centre id the member has no visit at: the screen's own read decides (ended state), never the params.
    await page.goto(`/visit?centerId=${randomUUID()}&notice=${enc(PAYLOAD)}&placed=7`);
    await expect(page.getByText("This visit has ended. Ask at the counter if something's wrong.", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expectNoParamText(page);
    await expect(page).toHaveTitle(TITLES.visit);

    // Garbage in the id itself: still nothing of it on screen or in the title.
    await page.goto(`/visit?centerId=${enc(PAYLOAD)}&placed=${enc(PROBE)}`);
    await expectNoParamText(page);
    expect(await page.title()).not.toContain(PROBE);

    // No centre: the route sends the member home (wallet, home title).
    await page.goto('/visit');
    await expect(hero(page, '10 shakes left at E2E Center')).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/');
    await expect(page).toHaveTitle(TITLES.home);
  });
});

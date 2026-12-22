// 13 W (P4 + P5) — T6: accessibility of the check-in poster (ux.md §6 UX-AC-1..10, 12..16; spec Test strategy §2
// UX-AC table; plan P4/P5). UX-AC-8 (print page = script) is T5 (poster.spec.ts AC-2/AC-3); UX-AC-11 (no active center)
// is unit-only (lib/poster-pages.test.ts: e2e would have to deactivate fixture centers); UX-AC-17 is manual.
// N = read-only, PR CI and the hosted nightly: fixture center admin …0003 at E2E Center and platform admin …0004
// (storageState, 0 pin-login). Nothing is written: offline presses send nothing, the download and the popup only read.
// L = local only: a throwaway e2e-tmp-* center (created, deactivated; never a fixture center) for UX-AC-13's inactive id.
// Every case asserts its page first (h1 "Check-in poster" via openPosterPage, the center h1 on the detail page, the
// refusal h1 on the print route), so axe never scans a 404. Axe = WCAG 2.1 A/AA rules, 0 violations of any impact
// (UX-AC-16); colour contrast (UX-AC-14) is axe's `color-contrast` rule.
// Red at the W test commit: /console/poster is a 404 (page guard), the detail page has no poster section.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { storageFor } from './helpers';
import { createThrowawayCenter, deactivateThrowawayCenters, fixtureCenterId, hasServiceKey, setCenterActive } from './test-utils/admin-db';
import { isLocalStack } from './test-utils/local-sql';
import {
  PCOPY,
  UCOPY,
  actionLink,
  consoleNav,
  expectNoWcagViolations,
  focusRingOfActive,
  openCenterDetail,
  openPosterPage,
  posterMain,
  previewBox,
  printUrl,
  watchPosterTraffic,
} from './test-utils/poster';

const NEEDS_KEY = 'needs a service key to read the fixture center ids (local stack or hosted dev)';
const LOCAL_ONLY = 'local stack only: throwaway centers (spec Test strategy §4)';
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

const printLink = (page: Page) => actionLink(posterMain(page), UCOPY.openPrint);
const pngLink = (page: Page) => actionLink(posterMain(page), UCOPY.downloadPng);
const h1 = (page: Page) => page.getByRole('heading', { level: 1, name: UCOPY.h1, exact: true });

/** Tab from the h1 until `target` is focused (≤ max presses); returns the number of presses. */
async function tabTo(page: Page, target: Locator, max = 12): Promise<number> {
  await h1(page).focus();
  for (let i = 1; i <= max; i++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return i;
  }
  return -1;
}

async function expectTarget48(loc: Locator, what: string) {
  const box = await loc.boundingBox();
  expect(box, `${what}: rendered`).not.toBeNull();
  expect(box!.height, `${what}: ≥ 48 px high`).toBeGreaterThanOrEqual(48);
  expect(box!.width, `${what}: ≥ 48 px wide`).toBeGreaterThanOrEqual(48);
}

// =====================================================================================================================
// Center admin, E2E Center (N)
// =====================================================================================================================
test.describe('13 W poster a11y: center admin, E2E Center (N)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-1: h1 → Tab → "Open print page (opens in a new tab)" → Tab → "Download PNG"; 2 px green ring on each; Enter on "Download PNG" downloads', async ({ page }) => {
    await openPosterPage(page);
    await h1(page).focus();
    await page.keyboard.press('Tab');
    await expect(printLink(page), 'first Tab stop after the h1').toBeFocused();
    const r1 = await focusRingOfActive(page);
    await page.keyboard.press('Tab');
    await expect(pngLink(page), 'second Tab stop').toBeFocused();
    const r2 = await focusRingOfActive(page);
    expect([r1, r2].filter((r) => r.width !== 2).map((r) => `${r.who}: ${r.width}px (${r.detail})`), '2 px green focus ring').toEqual([]);
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    expect(download.suggestedFilename()).toBe('e2e-center.png');
    await expect(h1(page), 'still on the poster page').toBeVisible();
  });

  test('UX-AC-2: the two links by exact name with their hints as accessible descriptions; nav "Check-in poster" aria-current', async ({ page }) => {
    await openPosterPage(page);
    await expect(printLink(page)).toHaveAccessibleDescription(UCOPY.openPrintHint);
    await expect(pngLink(page)).toHaveAccessibleDescription(UCOPY.downloadPngHint(E2E.slug));
    await expect(consoleNav(page).getByRole('link', { name: UCOPY.nav, exact: true })).toHaveAttribute('aria-current', 'page');
  });

  test('UX-AC-3: the code image alt is exactly "Check-in code for E2E Center" on the page and on the print page; no image without alt', async ({ page }) => {
    needKey();
    await openPosterPage(page);
    await expect(posterMain(page).getByRole('img')).toHaveCount(1);
    await expect(previewBox(page).locator('img')).toHaveAttribute('alt', UCOPY.alt(E2E.name));
    await expect(page.locator('img:not([alt])'), 'page: every img has alt').toHaveCount(0);
    await page.goto(printUrl(await fixtureCenterId('e2e-center')));
    await expect(page.locator('h1')).toHaveText(E2E.name);
    await expect(page.locator('img')).toHaveAttribute('alt', PCOPY.alt(E2E.name));
    await expect(page.locator('img:not([alt])'), 'print page: every img has alt').toHaveCount(0);
  });

  test('UX-AC-4: exactly one h1 "Check-in poster", tabindex -1, the first heading of main; title "Check-in poster · Wellness Pass"', async ({ page }) => {
    await openPosterPage(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(h1(page)).toHaveAttribute('tabindex', '-1');
    await expect(posterMain(page).getByRole('heading').first()).toHaveText(UCOPY.h1);
    await expect(page).toHaveTitle(UCOPY.title);
  });

  test('UX-AC-5: "opens in a new tab" is visible link text (part of the name); target _blank, rel noopener', async ({ page }) => {
    await openPosterPage(page);
    const link = printLink(page);
    expect((await link.innerText()).replace(/\s+/g, ' ').trim(), 'visible text').toContain('opens in a new tab');
    expect(await link.getAttribute('aria-label'), 'name from the visible text, not aria-label').toBeNull();
    expect(await link.getAttribute('title'), 'not only a title').toBeNull();
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /(^|\s)noopener(\s|$)/);
  });

  test('UX-AC-6: Enter on "Open print page" opens the new tab; closing it leaves focus on the link (no reload)', async ({ page }) => {
    await openPosterPage(page);
    await printLink(page).focus();
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
    await popup.waitForLoadState();
    await popup.close();
    await page.bringToFront();
    await expect(printLink(page), 'focus kept on the link').toBeFocused();
  });

  test('UX-AC-9 / UX-AC-16: preview request fails → role="alert" "! We couldn\'t load the code preview." ("!" aria-hidden) + Tab-reachable "Try again"; both actions still enabled; axe 0', async ({ page }) => {
    await page.route('**/console/poster/png*', (r) => r.abort());
    await openPosterPage(page);
    const alert = previewBox(page).getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(UCOPY.previewError);
    expect((await alert.innerText()).replace(/\s+/g, ' ').trim(), 'starts with a visible "!"').toMatch(/^!\s*We couldn't load the code preview\./);
    const bang = alert.locator('[aria-hidden="true"]').first();
    expect((await bang.innerText()).trim(), 'the "!" is aria-hidden').toBe('!');
    const tryAgain = alert.getByRole('link', { name: UCOPY.tryAgain, exact: true });
    await expect(tryAgain).toHaveAttribute('href', '/console/poster');
    expect(await tabTo(page, tryAgain), '"Try again" reachable by Tab').toBeGreaterThan(0);
    for (const l of [printLink(page), pngLink(page)]) {
      await expect(l).toBeVisible();
      expect(await l.getAttribute('aria-disabled'), 'action still enabled').not.toBe('true');
    }
    await expectNoWcagViolations(page, 'poster page, preview error');
  });

  test('UX-AC-10 / UX-AC-16: offline → the offline line once under the intro, both actions aria-disabled, focusable, described by it, pressing sends nothing; axe 0; online → enabled without reload', async ({ page, context }) => {
    await openPosterPage(page);
    const m = posterMain(page);
    // The preview has loaded before the watch starts, so any poster request seen below comes from a press.
    await expect.poll(() => previewBox(page).locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth), 'preview loaded').toBeGreaterThan(0);
    const traffic = watchPosterTraffic(page);
    const navigations: string[] = [];
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) navigations.push(f.url());
    });
    await context.setOffline(true);
    try {
      const line = m.getByText(UCOPY.offline, { exact: true });
      await expect(line).toHaveCount(1);
      await expect(line).toBeVisible();
      const introY = (await m.getByText(UCOPY.intro(E2E.name), { exact: true }).boundingBox())!.y;
      const lineY = (await line.boundingBox())!.y;
      const previewY = (await previewBox(page).boundingBox())!.y;
      expect(lineY, 'under the intro').toBeGreaterThan(introY);
      expect(lineY, 'above the poster card').toBeLessThan(previewY);
      for (const [l, hint] of [
        [printLink(page), UCOPY.openPrintHint],
        [pngLink(page), UCOPY.downloadPngHint(E2E.slug)],
      ] as const) {
        await expect(l).toHaveAttribute('aria-disabled', 'true');
        await expect(l).toHaveAccessibleDescription(new RegExp(`${UCOPY.offline.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
        await expect(l).toHaveAccessibleDescription(new RegExp(hint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        expect(await tabTo(page, l), 'still in the Tab order').toBeGreaterThan(0);
        await page.keyboard.press('Enter');
        await l.click({ force: true }); // force: Playwright treats aria-disabled as not actionable; the press must still do nothing
      }
      await page.waitForTimeout(1000);
      expect(traffic, 'no poster request, popup or download while offline').toEqual({ requests: [], popups: 0, downloads: 0 });
      await expectNoWcagViolations(page, 'poster page, offline');
    } finally {
      await context.setOffline(false);
    }
    await expect(m.getByText(UCOPY.offline, { exact: true })).toHaveCount(0);
    for (const l of [printLink(page), pngLink(page)]) await expect(l).not.toHaveAttribute('aria-disabled', 'true');
    expect(navigations, 'no navigation or reload while offline and back online').toEqual([]);
  });

  test('UX-AC-13 / UX-AC-16 (N): print route for another center and an unknown id → the same refusal page (title, h1, "Open the console"), no center name or slug; axe 0', async ({ page }) => {
    needKey();
    const other = await fixtureCenterId('e2e-center-b');
    const bodies: string[] = [];
    for (const id of [other, RANDOM_V4]) {
      await page.goto(printUrl(id));
      await expect(page.getByRole('heading', { level: 1, name: PCOPY.refusal[403].h1, exact: true })).toBeVisible();
      await expect(page).toHaveTitle(PCOPY.refusalTitle);
      await expect(page.getByRole('link', { name: PCOPY.refusalLink, exact: true })).toHaveAttribute('href', '/console');
      const html = await page.content();
      for (const s of [E2E.name, E2E_B.name, E2E.slug, E2E_B.slug, other]) expect(html.includes(s), `no "${s}"`).toBe(false);
      bodies.push(await page.locator('body').innerText());
      if (id === other) await expectNoWcagViolations(page, 'print refusal page (R-403)');
    }
    expect(bodies[1], 'unknown id page = other-center page').toBe(bodies[0]);
  });

  test('UX-AC-14 (N): both actions ≥ 48 × 48 CSS px at 1024 px and at 360 px wide', async ({ page }) => {
    for (const width of [1024, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await openPosterPage(page);
      await expectTarget48(printLink(page), `${width}px Open print page`);
      await expectTarget48(pngLink(page), `${width}px Download PNG`);
    }
  });

  test('UX-AC-15 (N): 320 px wide at 200 % text → no horizontal scroll; preview → Open print page → Download PNG → How to print → note, stacked; no truncated label', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await openPosterPage(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    const m = posterMain(page);
    const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    expect(overflow.sw, 'no horizontal scroll').toBeLessThanOrEqual(overflow.cw);
    const ys: Array<[string, number]> = [];
    for (const [what, loc] of [
      ['preview', previewBox(page)],
      ['Open print page', printLink(page)],
      ['Download PNG', pngLink(page)],
      ['How to print', m.getByRole('heading', { level: 2, name: UCOPY.howTo, exact: true })],
      ['note', m.getByText(UCOPY.note(E2E.name), { exact: true })],
    ] as const) {
      const box = await loc.boundingBox();
      expect(box, `${what} rendered`).not.toBeNull();
      ys.push([what, box!.y]);
    }
    expect([...ys].sort((a, b) => a[1] - b[1]).map(([w]) => w), 'stacked in this order').toEqual(ys.map(([w]) => w));
    for (const l of [printLink(page), pngLink(page)]) {
      const t = await l.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { overflowX: el.scrollWidth - el.clientWidth, ellipsis: cs.textOverflow === 'ellipsis', nowrap: cs.whiteSpace === 'nowrap' };
      });
      expect(t.overflowX, 'label not cut off').toBeLessThanOrEqual(1);
      expect(t.ellipsis && t.nowrap, 'no ellipsis truncation').toBe(false);
    }
  });

  test('UX-AC-16 (N): axe 0 on the poster page (success, preview loaded)', async ({ page }) => {
    await openPosterPage(page);
    await expect.poll(() => previewBox(page).locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth), 'preview loaded').toBeGreaterThan(0);
    await expectNoWcagViolations(page, 'poster page, success');
  });

  test('UX-AC-13 (L): an inactive center\'s id → the same refusal page as another center', async ({ page }) => {
    localOnly();
    const other = await fixtureCenterId('e2e-center-b');
    const tmp = await createThrowawayCenter();
    await setCenterActive(tmp.id, false);
    const texts: string[] = [];
    for (const id of [other, tmp.id]) {
      await page.goto(printUrl(id));
      await expect(page.getByRole('heading', { level: 1, name: PCOPY.refusal[403].h1, exact: true })).toBeVisible();
      const html = await page.content();
      for (const s of [tmp.name, tmp.slug, tmp.id]) expect(html.includes(s), `no "${s}"`).toBe(false);
      texts.push(await page.locator('body').innerText());
    }
    expect(texts[1], 'inactive page = other-center page').toBe(texts[0]);
  });
});

// =====================================================================================================================
// Platform admin: the center-detail poster section (N)
// =====================================================================================================================
test.describe('13 W poster a11y: platform admin, center detail section (N)', () => {
  test.use({ storageState: storageFor('pa') });

  test('UX-AC-2 / UX-AC-5 (detail): "Download QR poster" and "Open print page (opens in a new tab)" with their hints; new tab, noopener', async ({ page }) => {
    await openCenterDetail(page, E2E.slug, E2E.name);
    const m = posterMain(page);
    await expect(m.getByRole('heading', { level: 2, name: UCOPY.detailH2, exact: true })).toBeVisible();
    const png = actionLink(m, UCOPY.detailPng);
    const print = actionLink(m, UCOPY.detailPrint);
    await expect(png).toHaveAccessibleDescription(UCOPY.detailPngHint(E2E.slug));
    await expect(print).toHaveAccessibleDescription(UCOPY.detailPrintHint);
    await expect(png).toHaveAttribute('download', /.*/);
    await expect(print).toHaveAttribute('target', '_blank');
    await expect(print).toHaveAttribute('rel', /(^|\s)noopener(\s|$)/);
  });

  test('UX-AC-14 (detail): both actions ≥ 48 × 48 CSS px at 1024 px and at 360 px wide', async ({ page }) => {
    for (const width of [1024, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await openCenterDetail(page, E2E.slug, E2E.name);
      const m = posterMain(page);
      await expect(m.getByRole('heading', { level: 2, name: UCOPY.detailH2, exact: true })).toBeVisible();
      await expectTarget48(actionLink(m, UCOPY.detailPng), `${width}px Download QR poster`);
      await expectTarget48(actionLink(m, UCOPY.detailPrint), `${width}px Open print page`);
    }
  });

  test('UX-AC-16 (detail): axe 0 on the detail page of E2E Center with the poster section', async ({ page }) => {
    await openCenterDetail(page, E2E.slug, E2E.name);
    await expect(posterMain(page).getByRole('heading', { level: 2, name: UCOPY.detailH2, exact: true })).toBeVisible();
    await expectNoWcagViolations(page, 'center detail page with the poster section');
  });
});

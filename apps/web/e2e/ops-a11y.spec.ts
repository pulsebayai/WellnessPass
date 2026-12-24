// 08-A accessibility of the ops pages (spec-08a.md Test strategy §3a UX-AC-A14, A21, A26; plan A10, appended by A11
// (counts: N on E2E Center as it stands, L success / empty / 800 px scroll region at throwaway centers) and A13
// (settings, L only)). A10 part: the console Queue monitor `/console/queue` in its success, empty,
// failed-refresh, stale and offline states, and the web Guest tag contrast (UX §1b: border ≥ 3:1 on paper, text ≥ 4.5:1).
// N: read-only, runs on PR CI and the hosted nightly. Later refreshes are answered by MonitorMock (test-utils/ops.ts)
// with test-made token numbers; page.clock steps time. Viewer: fixture center admin …0003 (storageState, 0 pin-login).
// Each test asserts the page guard "08 queue page not built" first (h1 "Queue"), so axe never scans a 404; until A10's
// code every test is red on that guard. Axe: 0 serious/critical violations (console-a11y.spec.ts rule).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';
import { adminDb, createGuestVisit, deactivateThrowawayCenters, endGuestVisit, hasServiceKey } from './test-utils/admin-db';
import { checkinCenter } from './test-utils/checkin';
import { isLocalStack } from './test-utils/local-sql';
import { contrastRatio } from './test-utils/tv';
import {
  MonitorMock,
  QCOPY,
  QUEUE_PATH,
  REFRESH_FAILED_LINE,
  STALE_LINE,
  addLiveProbe,
  emptyOf,
  guardQueue,
  isoShift,
  liveError,
  liveProbe,
  main,
  mrow,
  nextLiveRead,
  pauseLive,
  refreshButton,
  refreshLine,
  snapshot,
  stepLive,
  type SnapshotSpec,
  CCOPY,
  COUNTS_PATH,
  advance,
  guardCounts,
  opsReason,
  setActiveCenter,
  spokenText,
} from './test-utils/ops';
import { freshPoolStaff } from './test-utils/queue-action';

async function expectNoSeriousAxeViolations(page: Page, what: string) {
  // axe-core schedules its checks with setTimeout, which a paused page.clock never fires (run 49763770624: analyze()
  // timed out in every clock-paused case). The state under test is asserted before this call; the clock is resumed only
  // for the scan, and every mock's fallback keeps that state if a refresh happens meanwhile.
  await page.clock.resume();
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${what}: axe serious/critical`).toEqual([]);
}

function board(serverNow: string): SnapshotSpec {
  return {
    serverNow,
    // 11 E-13 (A9): a `ready` row joins the scanned success state (11 AC-33, "● Ready").
    tea: [mrow('tea', 15, 'queued', isoShift(serverNow, -6 * 60_000), 'guest'), mrow('tea', 12, 'preparing', isoShift(serverNow, -2 * 60_000)), mrow('tea', 11, 'ready', isoShift(serverNow, -60_000))],
    shake: [mrow('shake', 10, 'queued', isoShift(serverNow, -30_000), 'guest')],
    context: { teaServed: 2, shakeLocked: 1 },
  };
}

async function openMocked(page: Page, mock: MonitorMock): Promise<void> {
  await mock.install(page);
  await page.clock.install();
  await addLiveProbe(page);
  await page.goto(QUEUE_PATH);
  await guardQueue(page);
  await pauseLive(page);
  await nextLiveRead(page, mock, 'the first refresh');
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.describe('08 ops a11y (N): Queue monitor', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-A14: success state (rows incl. guest rows, context lines) → 0 serious/critical', async ({ page }) => {
    const b = board(new Date().toISOString());
    const mock = new MonitorMock({ replies: [snapshot(b)], fallback: snapshot(b) });
    await openMocked(page, mock);
    await expect(page.getByTestId('queue-row-tea-015')).toBeVisible();
    await expectNoSeriousAxeViolations(page, 'success');
  });

  test('UX-AC-A14: empty state (both dashed cards) → 0 serious/critical', async ({ page }) => {
    const empty = { serverNow: new Date().toISOString() };
    const mock = new MonitorMock({ replies: [snapshot(empty)], fallback: snapshot(empty) });
    await openMocked(page, mock);
    await expect(emptyOf(page, 'tea')).toHaveText(QCOPY.empty.tea);
    await expectNoSeriousAxeViolations(page, 'empty');
  });

  test('UX-AC-A14: failed refresh line and stale line (ink on lime) → 0 serious/critical', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(board(new Date().toISOString()))], fallback: liveError(503) });
    await openMocked(page, mock);
    await nextLiveRead(page, mock, 'the failing refresh');
    await expect(refreshLine(page)).toHaveText(REFRESH_FAILED_LINE);
    await expectNoSeriousAxeViolations(page, 'failed refresh');
    const p = await liveProbe(page);
    const now = await page.evaluate(() => Date.now());
    await stepLive(page, mock, Math.max(0, p.answers[0]! + 60_000 - now));
    await expect(refreshLine(page)).toHaveText(STALE_LINE);
    await expectNoSeriousAxeViolations(page, 'stale');
  });

  test('UX-AC-A14: offline (disabled "Refresh now" + reason) → 0 serious/critical', async ({ page, context }) => {
    const mock = new MonitorMock({ replies: [snapshot(board(new Date().toISOString()))] });
    await openMocked(page, mock);
    await context.setOffline(true);
    try {
      await expect(refreshButton(page)).toBeDisabled();
      await expect(main(page).getByText(QCOPY.offlineHelp, { exact: true })).toBeVisible();
      await expectNoSeriousAxeViolations(page, 'offline');
    } finally {
      await context.setOffline(false);
    }
  });

  test('UX-AC-A14: the web Guest tag is text + glyph, border ≥ 3:1 against its background, text ≥ 4.5:1; member rows carry no tag', async ({ page }) => {
    const mock = new MonitorMock({ replies: [snapshot(board(new Date().toISOString()))] });
    await openMocked(page, mock);
    const cell = page.getByTestId('queue-row-tea-015').getByRole('rowheader');
    await expect(cell).toContainText(/◇\s*Guest/);
    await expect(page.getByTestId('queue-row-tea-012')).not.toContainText('Guest');
    const tag = await cell.evaluate((th) => {
      const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
      let textEl: Element | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? '').trim() === 'Guest') textEl = n.parentElement;
      if (!textEl) return null;
      let chip: Element | null = textEl;
      while (chip && chip !== th) {
        const s = getComputedStyle(chip);
        if (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none') break;
        chip = chip.parentElement;
      }
      if (!chip || chip === th) return { found: false } as const;
      let bgEl: Element | null = chip;
      let background = 'rgb(255, 255, 255)';
      while (bgEl) {
        const bg = getComputedStyle(bgEl).backgroundColor;
        if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) {
          background = bg;
          break;
        }
        bgEl = bgEl.parentElement;
      }
      return { found: true, border: getComputedStyle(chip).borderTopColor, color: getComputedStyle(textEl).color, background } as const;
    });
    expect(tag, 'a "Guest" text node in the token cell').not.toBeNull();
    expect(tag!.found, 'the Guest tag is an outlined chip (border)').toBe(true);
    if (tag && tag.found) {
      expect(contrastRatio(tag.border, tag.background), 'Guest tag border ≥ 3:1').toBeGreaterThanOrEqual(3);
      expect(contrastRatio(tag.color, tag.background), 'Guest tag text ≥ 4.5:1').toBeGreaterThanOrEqual(4.5);
    }
  });
});

// =====================================================================================================================
// A11: Daily counts `/console/queue/counts` (UX-AC-A14 counts part, UX-AC-A21). Guard "08 counts page not built" first.
// =====================================================================================================================
test.describe('08 ops a11y (N): Daily counts on E2E Center', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-A21: today at E2E Center (success or empty, as it stands) → 0 serious/critical', async ({ page }) => {
    await page.goto(COUNTS_PATH);
    await guardCounts(page);
    await expect(page.getByTestId('counts-empty').or(page.getByTestId('counts-tile-visits'))).toBeVisible();
    await expectNoSeriousAxeViolations(page, 'counts today');
  });
});

test.describe('08 ops a11y (L): Daily counts at throwaway centers', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  function skipUnlessLocal() {
    test.skip(!isLocalStack(), 'local stack only (writes visits; spec Test strategy L)');
    test.skip(!hasServiceKey(), 'needs a service key (local stack)');
  }

  test('UX-AC-A21: success state → captions, scope="col"/"row", totals in <tfoot>, "—" cells = aria-hidden "—" + sr-only "no data", no aria-label (UX §13 6); 0 serious/critical; the hourly table sits in a focusable labelled region that overflows and scrolls with the arrow keys at 800 px and fits at 1280 px (UX §13 7)', async ({ page, context }) => {
    skipUnlessLocal();
    test.setTimeout(120_000);
    await page.goto(COUNTS_PATH);
    await guardCounts(page); // page guard first: fail fast before any write
    const c = await checkinCenter();
    const staff = await freshPoolStaff(c);
    const g = await createGuestVisit(c.id, staff.id);
    try {
      await advance(staff, g.visitId, 'tea', 'queued');
      await advance(staff, g.visitId, 'tea', 'preparing');
      await advance(staff, g.visitId, 'tea', 'ready'); // tea served (11 A5): one tea wait sample; no shake sample → "—" cells
      await setActiveCenter(context, c.id);
      await page.goto(COUNTS_PATH);
      await guardCounts(page);
      for (const caption of [CCOPY.outcomeCaption, CCOPY.hoursCaption]) {
        const table = page.getByRole('main').getByRole('table', { name: caption });
        await expect(table).toHaveCount(1);
        await expect(table.locator('caption')).toHaveCount(1);
        expect(await table.locator('thead th').evaluateAll((ths) => ths.every((th) => th.getAttribute('scope') === 'col')), `${caption}: every header scope="col"`).toBe(true);
        expect(await table.locator('tbody tr, tfoot tr').evaluateAll((trs) => trs.every((tr) => tr.querySelector(':scope > th[scope="row"]') !== null)), `${caption}: every row has a th scope="row"`).toBe(true);
        await expect(table.locator('tfoot tr'), `${caption}: totals in <tfoot>`).toHaveCount(1);
      }
      const hours = page.getByRole('main').getByRole('table', { name: CCOPY.hoursCaption });
      const dashCells = hours.locator('td').filter({ hasText: CCOPY.noData });
      expect(await dashCells.count(), 'shake waits are "—"').toBeGreaterThan(0);
      for (let i = 0; i < (await dashCells.count()); i++) {
        const cell = dashCells.nth(i);
        expect(await cell.getAttribute('aria-label'), `"—" cell ${i}: no aria-label on the cell (UX §13 6)`).toBeNull();
        await expect(cell.locator('[aria-label]'), `"—" cell ${i}: no aria-label inside`).toHaveCount(0);
        await expect(cell.locator('span[aria-hidden="true"]'), `"—" cell ${i}: "—" in an aria-hidden span`).toHaveText(CCOPY.noData);
        await expect(cell.locator('span.sr-only'), `"—" cell ${i}: sr-only "no data"`).toHaveText('no data');
        expect(await spokenText(cell), `"—" cell ${i}: accessible text "no data"`).toBe('no data');
      }
      await expectNoSeriousAxeViolations(page, 'counts success');

      const region = page.getByRole('region', { name: CCOPY.region, exact: true });
      await expect(region.getByRole('table', { name: CCOPY.hoursCaption }), 'the hourly table sits inside the region (UX §13 7: always)').toHaveCount(1);

      await page.setViewportSize({ width: 1280, height: 900 });
      await expect(region).toBeVisible();
      expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth), 'at 1280 px the hourly table fits its region (no overflow, UX §13 7)').toBe(false);

      await page.setViewportSize({ width: 800, height: 900 });
      await expect(region).toBeVisible();
      await expect(region).toHaveAttribute('tabindex', '0');
      await region.focus();
      await expect(region).toBeFocused();
      const overflow = await region.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(overflow, 'at 800 px the hourly table is wider than its region (min-width 56rem, UX §13 7)').toBe(true);
      const before = await region.evaluate((el) => el.scrollLeft);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => region.evaluate((el) => el.scrollLeft), { message: 'the region scrolls with the arrow keys' }).toBeGreaterThan(before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal page scroll').toBe(true);
      await expectNoSeriousAxeViolations(page, 'counts success at 800 px');
    } finally {
      await endGuestVisit({ visitId: g.visitId, actorId: staff.id, reason: opsReason() });
    }
  });

  test('UX-AC-A14/A21: empty day (fresh center) → dashed card only; 0 serious/critical', async ({ page, context }) => {
    skipUnlessLocal();
    const c = await checkinCenter();
    await setActiveCenter(context, c.id);
    await page.goto(COUNTS_PATH);
    await guardCounts(page);
    await expect(page.getByTestId('counts-empty')).toHaveText(CCOPY.emptyToday(c.name));
    await expectNoSeriousAxeViolations(page, 'counts empty');
  });
});

// =====================================================================================================================
// A13 — Settings page and its confirm dialog (UX-AC-A26; Test strategy §3a A14/A21/A26 "Settings axe … L only", T-A6
// owner default). LOCAL ONLY even though it writes nothing: the dialog is opened with a changed value and closed with
// Cancel; the shared platform_settings row is read before and after (service role) and must be unchanged. Viewer:
// fixture platform admin …0004. First assertion after the skip: the page guard "08 settings page not built".
// =====================================================================================================================
test.describe('08 ops a11y (L): Settings', () => {
  test.use({ storageState: storageFor('pa') });

  const SETTINGS_PATH = '/console/settings';
  const readSettingsRow = async () => {
    const { data, error } = await adminDb().from('platform_settings').select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s').single();
    if (error || !data) throw new Error(`ops-a11y: read platform_settings failed: ${error?.message ?? 'no row'}`);
    return data;
  };

  test('UX-AC-A26: page and open dialog → 0 serious/critical; labels + visible unit "seconds"; dialog focus starts on the title, TAB "Save settings" → "Cancel", trapped; Esc closes and focus returns to "Review changes"; Cancel writes nothing', async ({ page }) => {
    test.skip(!isLocalStack(), 'local stack only (settings e2e never runs on hosted dev; T-A6 owner default)');
    test.skip(!hasServiceKey(), 'needs a service key (local stack)');
    const before = await readSettingsRow();
    await page.goto(SETTINGS_PATH);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true }), '08 settings page not built').toBeVisible();
    // 11 B6 (E-15, D-59 amended; aligned edit, owner default under the owner's 23 Dec rule): two fields, no linger field.
    for (const label of ['Staff refresh', 'TV refresh']) {
      await expect(main(page).getByLabel(label, { exact: true }), `${label}: a labelled field`).toBeVisible();
    }
    await expect(main(page).getByLabel('TV keeps served orders', { exact: true }), '11 B6: no linger field').toHaveCount(0);
    await expect(main(page).getByText('seconds', { exact: true })).toHaveCount(2);
    await expectNoSeriousAxeViolations(page, 'settings page');

    const review = main(page).getByRole('button', { name: 'Review changes', exact: true });
    await main(page).getByLabel('Staff refresh', { exact: true }).fill(before.staff_poll_interval_ms === 3000 ? '4' : '3');
    await review.focus();
    await page.keyboard.press('Enter');
    const d = page.getByRole('dialog', { name: 'Save settings?' });
    await expect(d).toBeVisible();
    await expect(d.getByText('Save settings?', { exact: true }), 'initial focus on the title').toBeFocused();
    await page.keyboard.press('Tab');
    await expect(d.getByRole('button', { name: 'Save settings', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(d.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await d.evaluate((el) => el.contains(document.activeElement)), 'focus stays trapped in the dialog').toBe(true);
    await expectNoSeriousAxeViolations(page, 'settings dialog open');
    await page.keyboard.press('Escape');
    await expect(d).toHaveCount(0);
    await expect(review, 'focus returns to "Review changes"').toBeFocused();

    await review.click();
    await expect(d).toBeVisible();
    await d.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(d).toHaveCount(0);
    expect(await readSettingsRow(), 'Cancel and Esc write nothing').toEqual(before);
  });
});

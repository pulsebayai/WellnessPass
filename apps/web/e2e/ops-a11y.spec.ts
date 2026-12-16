// 08-A accessibility of the ops pages (spec-08a.md Test strategy §3a UX-AC-A14, A21, A26; plan A10, appended by A11
// (counts) and A13 (settings, L only)). A10 part: the console Queue monitor `/console/queue` in its success, empty,
// failed-refresh, stale and offline states, and the web Guest tag contrast (UX §1b: border ≥ 3:1 on paper, text ≥ 4.5:1).
// N: read-only, runs on PR CI and the hosted nightly. Later refreshes are answered by MonitorMock (test-utils/ops.ts)
// with test-made token numbers; page.clock steps time. Viewer: fixture center admin …0003 (storageState, 0 pin-login).
// Each test asserts the page guard "08 queue page not built" first (h1 "Queue"), so axe never scans a 404; until A10's
// code every test is red on that guard. Axe: 0 serious/critical violations (console-a11y.spec.ts rule).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';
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
} from './test-utils/ops';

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
    tea: [mrow('tea', 15, 'queued', isoShift(serverNow, -6 * 60_000), 'guest'), mrow('tea', 12, 'preparing', isoShift(serverNow, -2 * 60_000))],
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

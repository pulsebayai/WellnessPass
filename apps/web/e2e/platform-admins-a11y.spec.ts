// 12 plan S7 (W-PAGE): accessibility of `/console/platform-admins` and its dialogs (ux.md §2b, §3e, §8: UX-AC-2, 3,
// 8, 9, 10, 12, 13, 15, 16, 17, 20; spec Test strategy §7 "platform-admins-a11y.spec.ts (L)").
// Every case is LOCAL-ONLY (L): `test.skip(!isLocalStack())` first. Viewers: the fixture platform admin …0004 only for
// the read-only "only you" state (no write, no dialog); everything else as a throwaway platform admin V signed in by
// the test (1 paced pin-login call). Writes (one add, one reset) touch +91 90000 5xxxx throwaways only; the active set
// is restored after each case (test-utils/platform-admins.ts). The fixture …0004 is never changed.
// Axe = WCAG 2.1 A/AA tags, 0 violations of any impact (UX-AC-20), always after the page guard (no axe on a 404).
// Red until S7's code: each case fails the page guard "12 platform-admins page not built" (404, no h1).
// testID used: `platform-admin-card` (one per admin in the < 768 px stacked layout; see the S7 tester handoff).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { storageFor } from './helpers';
import { deleteThrowawayUsers, hasServiceKey, pinLoginBudget, runId, throwawayPhone, trackUserByPhone } from './test-utils/admin-db';
import { isLocalStack, localSql } from './test-utils/local-sql';
import {
  activePlatformAdmins,
  addButton,
  AUDIT_HREF,
  COPY,
  expectFixtureOnlyBaseline,
  FIXTURE_PA_NAME,
  fillAddStep1,
  guardPage,
  h1,
  LOCAL_ONLY,
  main,
  openDialog,
  openPage,
  overflowCulprits,
  PAGE,
  paReason,
  restorePlatformAdmins,
  rowOf,
  signedInThrowawayPa,
  table,
  throwawayPa,
  type Viewer,
} from './test-utils/platform-admins';
import { expectNoWcagViolations, focusRingOfActive } from './test-utils/poster';

function skipUnlessLocal() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), 'needs a service key (local stack)');
}

async function expectRing(page: Page, what: string): Promise<void> {
  const ring = await focusRingOfActive(page);
  expect(ring.width, `${what}: 2 px green focus ring (${ring.who}; ${ring.detail})`).toBe(2);
}

async function expectTarget(loc: Locator, what: string): Promise<void> {
  const box = await loc.boundingBox();
  expect(box, `${what}: rendered`).not.toBeNull();
  expect(box!.height, `${what}: ≥ 48 px high`).toBeGreaterThanOrEqual(48);
  expect(box!.width, `${what}: ≥ 48 px wide`).toBeGreaterThanOrEqual(48);
}

async function expectFocusedName(page: Page, name: string, what: string): Promise<void> {
  const got = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
  });
  expect(got, what).toBe(name);
}

// =====================================================================================================================
// Only you (fixture …0004, read-only)
// =====================================================================================================================
test.describe('12 platform admins a11y (L): only you (fixture …0004, storageState, read-only)', () => {
  test.use({ storageState: storageFor('pa') });

  test('UX-AC-20 (1 admin with the note): axe 0', async ({ page }) => {
    skipUnlessLocal();
    await expectFixtureOnlyBaseline();
    await openPage(page);
    await expect(main(page).getByText(COPY.onlyYou, { exact: true })).toBeVisible();
    await expectNoWcagViolations(page, 'only you');
  });
});

// =====================================================================================================================
// Throwaway viewer V
// =====================================================================================================================
test.describe('12 platform admins a11y (L): throwaway platform admin viewer', () => {
  let viewer: Viewer | null = null;

  test.beforeAll(async ({ browser }) => {
    if (!isLocalStack() || !hasServiceKey()) return;
    await pinLoginBudget.prepare(2);
    await expectFixtureOnlyBaseline();
    viewer = await signedInThrowawayPa(browser);
  });

  test.afterEach(async () => {
    if (!isLocalStack() || !hasServiceKey() || !viewer) return;
    await restorePlatformAdmins([viewer.user.assignmentId]);
  });

  test.afterAll(async () => {
    if (!isLocalStack() || !hasServiceKey()) return;
    await viewer?.context.close();
    await restorePlatformAdmins();
    await deleteThrowawayUsers();
  });

  const vPage = async () => {
    if (!viewer) throw new Error('viewer not signed in (beforeAll)');
    return viewer.context.newPage();
  };

  test('UX-AC-20 (2 admins) / UX-AC-2 / UX-AC-3 / UX-AC-15 / UX-AC-16: axe 0; sr-only "Actions" header; Tab path Add → Reset PIN → Remove (other admin) → Audit link with 2 px rings; own row has no focusable control; "● Active" glyph aria-hidden; targets ≥ 48 px at 1024 px', async () => {
    skipUnlessLocal();
    const page = await vPage();
    try {
      await page.setViewportSize({ width: 1024, height: 900 });
      await openPage(page);
      await expectNoWcagViolations(page, '2 admins');

      const actionsHeader = table(page).getByRole('columnheader', { name: 'Actions', exact: true });
      await expect(actionsHeader).toHaveCount(1);
      const box = await actionsHeader.evaluate((th) => {
        const inner = th.querySelector('.sr-only') ?? th;
        const r = inner.getBoundingClientRect();
        return { w: r.width, h: r.height };
      });
      expect(box.w <= 1 && box.h <= 1, '"Actions" header is visually hidden (sr-only)').toBe(true);

      await h1(page).focus();
      const path = [COPY.add, COPY.resetFor(FIXTURE_PA_NAME), COPY.removeFor(FIXTURE_PA_NAME), COPY.auditLink];
      for (const name of path) {
        await page.keyboard.press('Tab');
        await expectFocusedName(page, name, `Tab stop "${name}"`);
        await expectRing(page, name);
      }
      const ownRow = rowOf(page, viewer!.user.name);
      await expect(ownRow.locator('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')).toHaveCount(0);
      await expect(main(page).getByRole('link', { name: COPY.auditLink, exact: true })).toHaveAttribute('href', AUDIT_HREF);

      const activeBadge = rowOf(page, FIXTURE_PA_NAME).getByText('Active', { exact: false });
      await expect(activeBadge.first()).toBeVisible();
      await expect(rowOf(page, FIXTURE_PA_NAME).locator('[aria-hidden="true"]').filter({ hasText: /^●$/ })).toHaveCount(1);
      await expect(ownRow).toContainText(COPY.you);

      await expectTarget(addButton(page), COPY.add);
      await expectTarget(main(page).getByRole('button', { name: COPY.resetFor(FIXTURE_PA_NAME), exact: true }), 'Reset PIN');
      await expectTarget(main(page).getByRole('button', { name: COPY.removeFor(FIXTURE_PA_NAME), exact: true }), 'Remove');
    } finally {
      await page.close();
    }
  });

  test('UX-AC-20 (3 at cap, one pending) / UX-AC-15: axe 0; "! Must set PIN" with the "!" aria-hidden', async () => {
    skipUnlessLocal();
    const w = await throwawayPa({ pending: true });
    const page = await vPage();
    try {
      await openPage(page);
      await expect(main(page).getByText(COPY.count(3), { exact: true })).toBeVisible();
      await expect(addButton(page)).toHaveAttribute('aria-disabled', 'true');
      await expectNoWcagViolations(page, '3 at cap');
      const row = rowOf(page, w.name);
      await expect(row).toContainText('Must set PIN');
      await expect(row.locator('[aria-hidden="true"]').filter({ hasText: /^!$/ })).toHaveCount(1);
    } finally {
      await page.close();
    }
  });

  test('UX-AC-20 (read error): axe 0 on the "couldn\'t load" state', async () => {
    skipUnlessLocal();
    const page = await vPage();
    try {
      localSql('revoke select (user_id, must_change_pin) on public.auth_pins from authenticated');
      await page.goto(PAGE);
      await guardPage(page);
      await expect(main(page).getByRole('alert').filter({ hasText: COPY.readError })).toBeVisible();
      await expectNoWcagViolations(page, 'read error');
    } finally {
      localSql('grant select (user_id, must_change_pin) on public.auth_pins to authenticated');
      await page.close();
    }
  });

  test('UX-AC-8 / UX-AC-9 / UX-AC-10 / UX-AC-20 / §3e: Add dialog — focus starts in Full name, trapped, Esc returns focus to Add; step 1 with errors, step 2 and the success panel axe 0; panel heading focused, PIN read once as digits, visual digits aria-hidden; Done at the cap → focus on the aria-disabled Add', async () => {
    skipUnlessLocal();
    test.setTimeout(90_000);
    const page = await vPage();
    try {
      await openPage(page);
      await addButton(page).click();
      const d = openDialog(page);
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      expect(await d.evaluate((el) => el.contains(document.activeElement)), 'Shift+Tab from the first field stays in the dialog').toBe(true);
      await page.keyboard.press('Tab');
      await expect(d.getByLabel(COPY.nameLabel, { exact: true }), 'Tab from the last control wraps to Full name').toBeFocused();
      await page.keyboard.press('Escape');
      await expect(openDialog(page)).toHaveCount(0);
      await expect(addButton(page)).toBeFocused();

      await page.keyboard.press('Enter');
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toBeFocused();
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill('ab');
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(d.getByRole('alert').filter({ hasText: COPY.fix(3) })).toBeVisible();
      await expectNoWcagViolations(page, 'Add step 1 with errors');
      // The "New suggestion" link-button (ux §3a) is a text link, not a dialog button; the 02 dialogs size it the same.
      for (const b of await d.getByRole('button').filter({ hasNotText: COPY.newSuggestion }).all()) await expectTarget(b, `step 1 button "${(await b.innerText()).trim()}"`);

      const name = `E2E Tmp PA A11y ${runId()}`;
      const phone = throwawayPhone();
      const pin = await fillAddStep1(page, { name, local: phone.slice(3), reason: paReason('a11y add') });
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(d.getByRole('heading', { name: COPY.confirmTitle(name), exact: true })).toBeFocused();
      await expectNoWcagViolations(page, 'Add step 2');
      await page.keyboard.press('Tab');
      await expectFocusedName(page, COPY.make, 'step 2 first Tab stop after the title');
      await page.keyboard.press('Tab');
      await expectFocusedName(page, COPY.back, 'then Back');
      await page.keyboard.press('Tab');
      await expectFocusedName(page, COPY.cancel, 'then Cancel');

      await d.getByRole('button', { name: COPY.make, exact: true }).click();
      const panelH = d.getByRole('heading', { name: COPY.successNew(name), exact: true });
      await expect(panelH).toBeFocused();
      const spaced = pin.split('').join(' ');
      await expect(d.locator('.sr-only').filter({ hasText: `Temporary PIN ${spaced}. Hand it over in person. It won't be shown again.` })).toHaveCount(1);
      await expect(d.locator('[aria-hidden="true"]').filter({ hasText: spaced })).toHaveCount(1);
      await expectNoWcagViolations(page, 'Add success panel');
      await d.getByRole('button', { name: COPY.done, exact: true }).click();
      await trackUserByPhone(phone);
      await expect(openDialog(page)).toHaveCount(0);
      await expect(addButton(page), '§3e: focus returns to Add, now disabled at the cap').toBeFocused();
      await expect(addButton(page)).toHaveAttribute('aria-disabled', 'true');
    } finally {
      await page.close();
    }
  });

  test('UX-AC-12 / UX-AC-13 / UX-AC-20: Remove dialog axe 0, Cancel focused, Esc returns focus to the trigger; Reset PIN dialog axe 0, Reason focused; reset panel axe 0, heading focused, Done → focus on that row\'s Reset PIN', async () => {
    skipUnlessLocal();
    test.setTimeout(60_000);
    const t = await throwawayPa();
    const page = await vPage();
    try {
      await openPage(page);
      const removeBtn = main(page).getByRole('button', { name: COPY.removeFor(t.name), exact: true });
      await removeBtn.click();
      const rd = page.getByRole('dialog', { name: COPY.removeTitle(t.name), exact: true });
      await expect(rd.getByRole('button', { name: COPY.cancel, exact: true })).toBeFocused();
      await expectNoWcagViolations(page, 'Remove dialog');
      await page.keyboard.press('Escape');
      await expect(openDialog(page)).toHaveCount(0);
      await expect(removeBtn).toBeFocused();

      const resetBtn = main(page).getByRole('button', { name: COPY.resetFor(t.name), exact: true });
      await resetBtn.click();
      const sd = page.getByRole('dialog', { name: COPY.resetTitle(t.name), exact: true });
      await expect(sd.getByLabel(COPY.reasonLabel, { exact: true })).toBeFocused();
      await expectNoWcagViolations(page, 'Reset PIN dialog');
      await sd.getByLabel(COPY.reasonLabel, { exact: true }).fill(paReason('a11y reset'));
      await sd.getByRole('button', { name: COPY.reset, exact: true }).click();
      const panelH = openDialog(page).getByRole('heading', { name: COPY.resetPanel(t.name), exact: true });
      await expect(panelH).toBeFocused();
      await expectNoWcagViolations(page, 'Reset PIN panel');
      await openDialog(page).getByRole('button', { name: COPY.done, exact: true }).click();
      await expect(main(page).getByRole('button', { name: COPY.resetFor(t.name), exact: true })).toBeFocused();
    } finally {
      await page.close();
    }
  });

  test('UX-AC-17 / UX-AC-16: 320 px at 200 % text → stacked cards (testID platform-admin-card) with visible labels Phone, Status, Since, Added by; actions full width, Reset PIN first, ≥ 48 px; no horizontal scroll; masked phone on one line; no truncated button text; Add dialog fits', async () => {
    skipUnlessLocal();
    const page = await vPage();
    try {
      await page.setViewportSize({ width: 320, height: 900 });
      await openPage(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      const n = (await activePlatformAdmins()).length;
      const cards = page.getByTestId('platform-admin-card').filter({ visible: true });
      await expect(cards).toHaveCount(n);
      for (const card of await cards.all()) {
        for (const label of ['Phone', 'Status', 'Since', 'Added by']) {
          await expect(card.getByText(label, { exact: true }), `card label "${label}"`).toBeVisible();
        }
        const lines = await card.evaluate((el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let t = walker.nextNode(); t; t = walker.nextNode()) {
            if (!t.textContent?.includes('••••••')) continue;
            const range = document.createRange();
            range.selectNodeContents(t);
            return new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top))).size;
          }
          return -1;
        });
        expect(lines, 'masked phone found and on one line').toBe(1);
      }
      const otherCard = cards.filter({ hasText: FIXTURE_PA_NAME });
      const reset = otherCard.getByRole('button', { name: COPY.resetFor(FIXTURE_PA_NAME), exact: true });
      const remove = otherCard.getByRole('button', { name: COPY.removeFor(FIXTURE_PA_NAME), exact: true });
      const [rb, mb, cb] = [await reset.boundingBox(), await remove.boundingBox(), await otherCard.boundingBox()];
      expect(rb!.y, 'Reset PIN above Remove (stacked)').toBeLessThan(mb!.y);
      expect(rb!.height).toBeGreaterThanOrEqual(48);
      expect(mb!.height).toBeGreaterThanOrEqual(48);
      expect(rb!.width, 'Reset PIN full width').toBeGreaterThanOrEqual(cb!.width - 64);
      expect(mb!.width, 'Remove full width').toBeGreaterThanOrEqual(cb!.width - 64);
      await expectTarget(addButton(page), COPY.add);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `no horizontal scroll; overflowing: ${overflow > 0 ? await overflowCulprits(page) : ''}`).toBeLessThanOrEqual(0);
      const truncated = await main(page).locator('button').filter({ visible: true }).evaluateAll((bs) =>
        bs.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => (b.textContent ?? '').trim()),
      );
      expect(truncated, 'no truncated button text').toEqual([]);

      await addButton(page).click();
      const d = openDialog(page);
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toBeFocused();
      const dOverflow = await d.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(dOverflow, 'no horizontal scroll inside the dialog').toBeLessThanOrEqual(0);
      for (const b of await d.getByRole('button').filter({ hasNotText: COPY.newSuggestion }).all()) await expectTarget(b, `dialog button "${(await b.innerText()).trim()}"`);
      await page.keyboard.press('Escape');
    } finally {
      await page.close();
    }
  });
});

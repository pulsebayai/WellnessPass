// 08-B W2: the Drinks menu page `/console/menu` (plan B8, B9; spec-08b AC-B4, B5, B8, B15, B18; ux-08b.md §1, §2, §3;
// Test strategy §3 rows B15 (N), B18 (L/N), §3a UX-AC-B1, B2, B3, B4, B8, B9, B10, B11, B12, B14, B20 (B8 part) and
// UX-AC-B5, B6, B7, B10, B12, B14, B15, B20 (B9 part, appended below)).
// Where (R-T6): N = read-only, also on the hosted-dev nightly: the fixture center admin …0003 (E2E Center) and platform
// admin …0004 read the fixture menus and press only controls that send nothing (aria-disabled first/last moves).
// L = ephemeral stack only (`test.skip(!isLocalStack())` first): every write happens at a throwaway center
// `e2e-tmp-<runId>-<n>` with its own menu (test-utils/menu.ts `menuCenter`), viewed by the fixture platform admin
// (storageState, 0 pin-login) with the active-center cookie set to that center; "another admin" is a pool center admin
// calling `console-admin` over HTTP. Never E2E Center / E2E Center B (their menus feed check-in, guest, TV and Maestro).
// Red until B8's code: the first assertion is the page guard "08-B menu page not built" (`/console/menu` is a 404,
// no h1 "Drinks menu"). The N audit-filter cases are green on arrival (W1 shipped the "Menu" option); listed as pins.
// Copy typed from ux-08b.md §6/§7, never imported. No phone, name, id or token is printed.
import { expect, test, type Page } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import { deactivateThrowawayCenters, fixtureCenterId, fixtureUserId, hasServiceKey } from './test-utils/admin-db';
import { isLocalStack } from './test-utils/local-sql';
import {
  LOCAL_ONLY,
  MCOPY,
  MENU_PATH,
  NEEDS_KEY,
  PLACEHOLDER,
  activeLabels,
  activeOl,
  auditEntries,
  expectActive,
  expectAllWritesDisabled,
  holdActions,
  kindOrder,
  main,
  memberMenuRead,
  menuAuditRows,
  menuCenter,
  menuRows,
  nav,
  openMenu,
  openMenuAt,
  otherAdmin,
  pageBtn,
  placeholderWith,
  poolCenterAdmin,
  poolMemberAt,
  region,
  setActiveCenter,
  toast,
  watchActions,
  windowStart,
  KINDS,
  type Kind,
} from './test-utils/menu';

function localOnly() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

let paIdCache: string | null = null;
async function paId(): Promise<string> {
  paIdCache ??= await fixtureUserId(PHONES.platformAdmin);
  return paIdCache;
}

const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
const announcer = (page: Page) => page.getByTestId('menu-announcer');
const sectionAlert = (page: Page, kind: Kind) => page.getByTestId(`menu-alert-${kind}`);

/** The audit log filtered to Menu for the current active center; entries by the 07 headers. */
async function menuAuditPage(page: Page) {
  await page.goto('/console/audit?category=menu');
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log', exact: true })).toBeVisible();
  return auditEntries(page);
}

// =====================================================================================================================
// N (read-only): fixture center admin at E2E Center
// =====================================================================================================================
test.describe('08-B menu (N): center admin, E2E Center (read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-B1 / UX-AC-B3 / AC-B15: nav "Drinks menu" (aria-current) after Queue; the placeholder menu in member order; nothing to fix', async ({ page }) => {
    await openMenu(page);
    const link = nav(page).getByRole('link', { name: MCOPY.nav, exact: true });
    await expect(link).toHaveAttribute('href', MENU_PATH);
    await expect(link).toHaveAttribute('aria-current', 'page');
    expect((await nav(page).getByRole('link').allInnerTexts()).map(norm), 'CA nav links in order').toEqual(['Staff', 'Members', 'Audit log', 'Queue', 'Drinks menu']);

    await expect(main(page).getByText(MCOPY.intro('E2E Center'), { exact: true })).toBeVisible();
    expect((await main(page).getByRole('heading', { level: 2 }).allInnerTexts()).map(norm)).toEqual(['Tea flavors', 'Tea temperatures', 'Shakes']);
    for (const kind of KINDS) {
      await expect(region(page, kind), `${kind}: region named by its h2`).toBeVisible();
      await expect(region(page, kind).getByText(MCOPY.help[kind], { exact: true })).toBeVisible();
      await expect(activeOl(page, kind)).toHaveJSProperty('tagName', 'OL');
      await expectActive(page, kind, PLACEHOLDER[kind]);
    }
    await expect(page.getByTestId('menu-notice'), 'every kind has an active item').toHaveCount(0);
    for (const [name, disabled] of [
      [MCOPY.moveUpFirst('Ginger'), true],
      [MCOPY.moveDown('Ginger'), false],
      [MCOPY.moveUp('Lemon'), false],
      [MCOPY.moveDownLast('Peach'), true],
      [MCOPY.moveUpFirst('Hot'), true],
      [MCOPY.moveDownLast('Cold'), true],
      [MCOPY.moveDownLast('Strawberry'), true],
    ] as const) {
      const b = pageBtn(page, name);
      await expect(b, name).toHaveCount(1);
      if (disabled) await expect(b, `${name}: aria-disabled`).toHaveAttribute('aria-disabled', 'true');
      else await expect(b, `${name}: enabled`).not.toHaveAttribute('aria-disabled', 'true');
    }
    const footer = main(page).getByRole('link', { name: MCOPY.footer, exact: true });
    await expect(footer).toHaveAttribute('href', MCOPY.footerHref);
    const text = await main(page).innerText();
    expect(text, 'no id in the visible text').not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(text, 'no item code shown (e.g. "ginger" in lower case)').not.toMatch(/\bginger\b|\bstrawberry\b/);
  });

  test('UX-AC-B9: pressing "already first" / "already last" sends nothing and changes nothing', async ({ page }) => {
    await openMenu(page);
    const posts = watchActions(page);
    for (const name of [MCOPY.moveUpFirst('Ginger'), MCOPY.moveDownLast('Peach'), MCOPY.moveUpFirst('Vanilla'), MCOPY.moveDownLast('Cold')]) {
      await pageBtn(page, name).focus();
      await page.keyboard.press('Enter');
      await pageBtn(page, name).click();
    }
    await page.waitForTimeout(500);
    expect(posts, '0 server-action POSTs').toHaveLength(0);
    for (const kind of KINDS) await expectActive(page, kind, PLACEHOLDER[kind]);
  });

  test('AC-B18 (pin, green on arrival): the audit Category select ends with "Menu" (value menu); ?category=menu selects it', async ({ page }) => {
    await page.goto('/console/audit');
    const category = main(page).getByLabel('Category');
    const options = category.locator('option');
    await expect(options.last()).toHaveText('Menu');
    await expect(options.last()).toHaveAttribute('value', 'menu');
    await page.goto('/console/audit?category=menu');
    await expect(main(page).getByLabel('Category').locator('option:checked')).toHaveText('Menu');
  });

  test('AC-B18 / UX §2a 6: the footer link opens the Audit log with the Menu category selected', async ({ page }) => {
    await openMenu(page);
    await main(page).getByRole('link', { name: MCOPY.footer, exact: true }).click();
    await expect(page).toHaveURL(/\/console\/audit\?category=menu$/);
    await expect(main(page).getByLabel('Category').locator('option:checked')).toHaveText('Menu');
  });
});

test.describe('08-B menu (N): platform admin (read-only)', () => {
  test.use({ storageState: storageFor('pa') });

  test('UX-AC-B1 / UX-AC-B2 / AC-B15: PA nav "Drinks menu" after Settings; active center E2E Center B → B\'s menu, intro names B', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await setActiveCenter(context, await fixtureCenterId('e2e-center-b'));
    await openMenu(page);
    expect((await nav(page).getByRole('link').allInnerTexts()).map(norm), 'PA nav links in order').toEqual([
      'Centers',
      'Staff',
      'Members',
      'Audit log',
      'Queue',
      'Settings',
      'Drinks menu',
    ]);
    await expect(nav(page).getByRole('link', { name: MCOPY.nav, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(main(page).getByText(MCOPY.intro('E2E Center B'), { exact: true })).toBeVisible();
    for (const kind of KINDS) await expectActive(page, kind, PLACEHOLDER[kind]);
  });
});

// =====================================================================================================================
// L (writes at throwaway centers, ephemeral stack only): platform admin …0004 viewing the throwaway center
// =====================================================================================================================
test.describe('08-B menu (L): list states and moves', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-B3 (L): Peach inactive → under h3 "Inactive tea flavors" with "○ Inactive", Rename and Reactivate, no move buttons', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Peach']));
    await openMenuAt(page, context, x.id);
    await expect(main(page).getByText(MCOPY.intro(x.name), { exact: true })).toBeVisible();
    await expectActive(page, 'tea_flavor', ['Ginger', 'Lemon']);
    const r = region(page, 'tea_flavor');
    await expect(r.getByRole('heading', { level: 3, name: MCOPY.inactiveH3('tea_flavor'), exact: true })).toBeVisible();
    await expect(r.getByText(MCOPY.inactiveLine, { exact: true })).toBeVisible();
    const ul = page.getByTestId('menu-inactive-tea_flavor');
    await expect(ul).toHaveJSProperty('tagName', 'UL');
    const li = ul.locator(':scope > li');
    await expect(li).toHaveCount(1);
    await expect(li).toContainText('Peach');
    await expect(li).toContainText('○ Inactive');
    await expect(li.getByRole('button'), 'two buttons').toHaveCount(2);
    await expect(li.getByRole('button', { name: MCOPY.rename('Peach'), exact: true })).toHaveCount(1);
    await expect(li.getByRole('button', { name: MCOPY.reactivate('Peach'), exact: true })).toHaveCount(1);
    await expect(main(page).getByRole('button', { name: /^Move Peach / })).toHaveCount(0);
  });

  test('UX-AC-B4 (L): a center with no items → notice "Missing: Tea flavors, Tea temperatures and Shakes." and three empty cards', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter([]);
    await openMenuAt(page, context, x.id);
    const notice = page.getByTestId('menu-notice');
    await expect(notice).toHaveText(new RegExp(`^\\s*!?\\s*${escapeRe(MCOPY.notice(x.name, 'Tea flavors, Tea temperatures and Shakes'))}\\s*$`));
    for (const kind of KINDS) {
      await expect(page.getByTestId(`menu-empty-${kind}`)).toHaveText(MCOPY.emptyKind(kind));
      await expect(pageBtn(page, MCOPY.add(kind))).not.toHaveAttribute('aria-disabled', 'true');
    }
  });

  test('UX-AC-B4 (L): shakes all inactive → "Missing: Shakes." and "No active shakes. …"; the inactive shakes are listed', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Vanilla', 'Chocolate', 'Strawberry']));
    await openMenuAt(page, context, x.id);
    await expect(page.getByTestId('menu-notice')).toHaveText(new RegExp(`^\\s*!?\\s*${escapeRe(MCOPY.notice(x.name, 'Shakes'))}\\s*$`));
    await expect(page.getByTestId('menu-empty-shake')).toHaveText(MCOPY.noActive('shake'));
    await expect(page.getByTestId('menu-inactive-shake').locator(':scope > li')).toHaveCount(3);
  });

  test('UX-AC-B8 (L): keyboard "Move Lemon up" → Lemon, Ginger, Peach; focus on "…, already first"; announcer; one menu.reordered row; member read; audit words', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    await pageBtn(page, MCOPY.moveUp('Lemon')).focus();
    await page.keyboard.press('Enter');
    await expectActive(page, 'tea_flavor', ['Lemon', 'Ginger', 'Peach']);
    const first = pageBtn(page, MCOPY.moveUpFirst('Lemon'));
    await expect(first, 'focus on the moved item\'s button').toBeFocused();
    await expect(first).toHaveAttribute('aria-disabled', 'true');
    await expect(announcer(page)).toHaveText(MCOPY.announce('Lemon', 1, 3));
    expect(posts, 'one server-action POST').toHaveLength(1);
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.reordered']);
    expect((await menuAuditRows(x.id, since))[0]!.actor_id, 'actor = the signed-in platform admin').toBe(await paId());
    expect(await activeLabels(x.id, 'tea_flavor')).toEqual(['Lemon', 'Ginger', 'Peach']);
    const m = await poolMemberAt(x, await paId());
    expect((await memberMenuRead(m.user, x.id)).filter((r) => r.kind === 'tea_flavor').map((r) => r.label), 'the phone\'s read: Lemon first').toEqual(['Lemon', 'Ginger', 'Peach']);

    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.About, e.Details]), '/console/audit?category=menu lists exactly the move').toEqual([
      [MCOPY.audit.reordered, MCOPY.audit.about, 'Tea flavor · Lemon · position 2 → 1'],
    ]);
  });

  test('UX-AC-B8 (L): "Move Ginger down" from Ginger, Lemon, Peach reads the same "Tea flavor · Lemon · position 2 → 1"', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await pageBtn(page, MCOPY.moveDown('Ginger')).click();
    await expectActive(page, 'tea_flavor', ['Lemon', 'Ginger', 'Peach']);
    await expect(pageBtn(page, MCOPY.moveDown('Ginger'))).toBeFocused();
    await expect(announcer(page)).toHaveText(MCOPY.announce('Ginger', 2, 3));
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.length)).toBe(1);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => e.Details)).toEqual(['Tea flavor · Lemon · position 2 → 1']);
  });

  test('UX-AC-B12 (L, move): another admin moves first → this page\'s move is refused: alert focused, list shows their order, no second row', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const other = await poolCenterAdmin(x);
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    const order = await kindOrder(x.id, 'tea_flavor'); // Ginger, Lemon, Peach
    await otherAdmin(other, x, { action: 'menu.reorder', kind: 'tea_flavor', expectedItemIds: order, itemIds: [order[0]!, order[2]!, order[1]!] });
    await pageBtn(page, MCOPY.moveUp('Lemon')).click();
    const alert = sectionAlert(page, 'tea_flavor');
    await expect(alert).toContainText(MCOPY.stateChanged('tea_flavor'));
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(alert).toBeFocused();
    await expectActive(page, 'tea_flavor', ['Ginger', 'Peach', 'Lemon']);
    const rows = await menuAuditRows(x.id, since);
    expect(rows.map((r) => r.action), 'only the other admin\'s move').toEqual(['menu.reordered']);
    expect(rows[0]!.actor_id).toBe(other.id);
  });

  test('UX-AC-B14 (L, move): while the move is out every write control is aria-disabled and presses send nothing', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Cold']));
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    const hold = await holdActions(page);
    const pressed = pageBtn(page, MCOPY.moveUp('Lemon'));
    await pressed.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => hold.held.length).toBe(1);
    await expect(pressed, 'the pressed button keeps focus').toBeFocused();
    await expectAllWritesDisabled(page, 'move in flight');
    await pageBtn(page, MCOPY.moveDown('Ginger')).click();
    await pageBtn(page, MCOPY.reactivate('Cold')).click();
    await pageBtn(page, MCOPY.add('shake')).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(posts, 'still one POST').toHaveLength(1);
    hold.release();
    await expectActive(page, 'tea_flavor', ['Lemon', 'Ginger', 'Peach']);
    await expect(pageBtn(page, MCOPY.moveDown('Ginger'))).not.toHaveAttribute('aria-disabled', 'true');
    expect(posts).toHaveLength(1);
  });

  test('UX-AC-B10 (L, Reactivate half): "Reactivate Peach" → last in the active list, toast, focus on "Move Peach up", one menu.item_reactivated row', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Peach']));
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await pageBtn(page, MCOPY.reactivate('Peach')).click();
    await expect(page.getByRole('dialog'), 'no dialog for Reactivate').toHaveCount(0);
    await expect(toast(page, MCOPY.reactivated('Peach'))).toBeVisible();
    await expectActive(page, 'tea_flavor', ['Ginger', 'Lemon', 'Peach']);
    await expect(pageBtn(page, MCOPY.moveUp('Peach'))).toBeFocused();
    await expect(page.getByTestId('menu-inactive-tea_flavor')).toHaveCount(0);
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.item_reactivated']);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.About, e.Details])).toEqual([[MCOPY.audit.reactivated, MCOPY.audit.about, 'Tea flavor · Peach · Inactive → Active']]);
  });

  test('UX-AC-B11 (L): Cold inactive → "Deactivate Hot" aria-disabled with the reason line; pressing sends nothing', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Cold']));
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    const b = pageBtn(page, MCOPY.deactivate('Hot'));
    await expect(b).toHaveAttribute('aria-disabled', 'true');
    await expect(region(page, 'tea_temperature').getByText(MCOPY.lastActive('tea_temperature'), { exact: true })).toBeVisible();
    await b.click();
    await b.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(posts).toHaveLength(0);
    expect(await activeLabels(x.id, 'tea_temperature')).toEqual(['Hot']);
  });

  test('UX-AC-B20 (L): 48 active + 2 inactive shakes → "Add shake" aria-disabled, described by the full sentence, sends and opens nothing; "Add tea flavor" enabled', async ({ page, context }) => {
    localOnly();
    const shakes = Array.from({ length: 50 }, (_, i) => ({ kind: 'shake' as const, label: `E2E shake ${String(i + 1).padStart(2, '0')}`, active: i < 48 }));
    const x = await menuCenter([{ kind: 'tea_flavor', label: 'Ginger' }, { kind: 'tea_temperature', label: 'Hot' }, ...shakes]);
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    const add = pageBtn(page, MCOPY.add('shake'));
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    await expect(add).toHaveAccessibleDescription(MCOPY.full('shake'));
    await add.focus();
    await expect(add, 'stays focusable').toBeFocused();
    await page.keyboard.press('Enter');
    await add.click();
    await page.waitForTimeout(300);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(posts).toHaveLength(0);
    await expect(pageBtn(page, MCOPY.add('tea_flavor'))).not.toHaveAttribute('aria-disabled', 'true');
    expect((await menuRows(x.id)).filter((r) => r.kind === 'shake')).toHaveLength(50);
  });

  test('UX-AC-B2 (L, D-30): page rendered for X, the active center switched to Y in another tab → a move on the X page changes X only', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const y = await menuCenter();
    const sinceX = windowStart();
    await openMenuAt(page, context, x.id);
    await expect(main(page).getByText(MCOPY.intro(x.name), { exact: true }), 'the intro names X').toBeVisible();
    await setActiveCenter(context, y.id); // the other tab's header switch: same cookie jar
    await pageBtn(page, MCOPY.moveUp('Lemon')).click();
    await expect.poll(() => activeLabels(x.id, 'tea_flavor')).toEqual(['Lemon', 'Ginger', 'Peach']);
    expect(await activeLabels(y.id, 'tea_flavor'), 'Y unchanged').toEqual(['Ginger', 'Lemon', 'Peach']);
    expect((await menuAuditRows(y.id, sinceX)).length, 'no row at Y').toBe(0);
    expect((await menuAuditRows(x.id, sinceX)).map((r) => r.action)).toEqual(['menu.reordered']);
  });
});

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

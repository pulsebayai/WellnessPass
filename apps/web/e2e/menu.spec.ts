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
import { deactivateThrowawayCenters, fixtureCenterId, fixtureUserId, hasServiceKey, setCenterActive } from './test-utils/admin-db';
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
  pressAriaDisabled,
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
    expect((await nav(page).getByRole('link').allInnerTexts()).map(norm), 'CA nav links in order').toEqual(['Staff', 'Members', 'Audit log', 'Queue', 'Drinks menu', 'Check-in poster']);

    await expect(main(page).getByText(MCOPY.intro('E2E Center'), { exact: true })).toBeVisible();
    expect((await main(page).getByRole('heading', { level: 2 }).allInnerTexts()).map(norm)).toEqual(['Tea flavors', 'Tea temperatures', 'Shakes', 'Shake ice']);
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
      await pressAriaDisabled(pageBtn(page, name), name);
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
      'Check-in poster',
      'Platform admins',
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
    await pressAriaDisabled(pageBtn(page, MCOPY.moveDown('Ginger')), 'move in flight: Move Ginger down');
    await pressAriaDisabled(pageBtn(page, MCOPY.reactivate('Cold')), 'move in flight: Reactivate Cold');
    await pressAriaDisabled(pageBtn(page, MCOPY.add('shake')), 'move in flight: Add shake');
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
    await pressAriaDisabled(b, 'Deactivate Hot');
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
    await pressAriaDisabled(add, 'Add shake (full)');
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

// =====================================================================================================================
// B9 — dialogs and write states (L, throwaway centers; platform admin …0004 viewing the throwaway center)
// =====================================================================================================================
const dialogNamed = (page: Page, title: string) => page.getByRole('dialog', { name: title, exact: true });
const nameField = (page: Page, title: string) => dialogNamed(page, title).getByLabel(MCOPY.name, { exact: true });
const dialogButton = (page: Page, title: string, name: string) => dialogNamed(page, title).getByRole('button', { name, exact: true });

test.describe('08-B menu (L): dialogs and write states', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-B5 (L): Add tea flavor → "Mint" → double click "Add" → one POST, toast, Mint last, focus on "Add tea flavor", one menu.item_added row; Menu filter lists it and no other row', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    await poolMemberAt(x, await paId()); // a non-menu audit row at X (member attached), so the filter has something to leave out
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    await pageBtn(page, MCOPY.add('tea_flavor')).click();
    const title = MCOPY.add('tea_flavor');
    await expect(dialogNamed(page, title)).toBeVisible();
    await expect(nameField(page, title)).toBeFocused();
    await nameField(page, title).fill('Mint');
    await dialogButton(page, title, MCOPY.addBtn).dblclick();
    await expect(toast(page, MCOPY.added('Mint', 'tea_flavor'))).toBeVisible();
    await expect(dialogNamed(page, title)).toHaveCount(0);
    await expectActive(page, 'tea_flavor', ['Ginger', 'Lemon', 'Peach', 'Mint']);
    await expect(pageBtn(page, MCOPY.add('tea_flavor'))).toBeFocused();
    expect(posts, 'exactly one server-action POST for a double click').toHaveLength(1);
    const rows = await menuAuditRows(x.id, since);
    expect(rows.map((r) => r.action)).toEqual(['menu.item_added']);
    expect(rows[0]!.actor_id).toBe(await paId());

    const menuOnly = await menuAuditPage(page);
    expect(menuOnly.map((e) => [e.Action, e.About, e.Details]), '?category=menu: only the add').toEqual([[MCOPY.audit.added, MCOPY.audit.about, 'Tea flavor · Mint']]);
    await page.goto('/console/audit');
    // The console streams the page behind app/console/loading.tsx: wait for the page itself (h1) and its rows before
    // reading them, as audit-log.spec.ts does (guard after goto).
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log', exact: true })).toBeVisible();
    await expect(page.getByTestId('audit-entry').locator('visible=true').nth(1), 'a second entry is shown').toBeVisible();
    const all = await auditEntries(page);
    expect(all.length, 'the unfiltered log has the non-menu row too').toBeGreaterThan(1);
  });

  test('UX-AC-B6 (L): "" / 41 characters / "ginger" / "peach" (inactive) → the four field errors, aria-invalid, nothing sent', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Peach']));
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    const title = MCOPY.add('tea_flavor');
    await pageBtn(page, title).click();
    for (const [typed, want] of [
      ['', MCOPY.enterName],
      ['y'.repeat(41), MCOPY.tooLong],
      ['ginger', MCOPY.dupActive('tea_flavor', 'ginger')],
      ['peach', MCOPY.dupInactive('peach')],
    ] as const) {
      await nameField(page, title).fill(typed);
      await dialogButton(page, title, MCOPY.addBtn).click();
      await expect(nameField(page, title), `${JSON.stringify(typed)}: aria-invalid`).toHaveAttribute('aria-invalid', 'true');
      await expect(nameField(page, title), `${JSON.stringify(typed)}: the error is in the description`).toHaveAccessibleDescription(new RegExp(escapeRe(want)));
      await expect(dialogNamed(page, title).getByText(want, { exact: true })).toBeVisible();
      await expect(nameField(page, title)).toBeFocused();
    }
    expect(posts, 'nothing sent').toHaveLength(0);
    expect((await menuRows(x.id)).length).toBe(8);
  });

  test('UX-AC-B7 (L): rename Ginger → "Ginger lemon": toast, focus on "Rename Ginger lemon", one row "Tea flavor · Ginger → Ginger lemon"; unchanged name → "Nothing changed…", nothing sent', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    await pageBtn(page, MCOPY.rename('Ginger')).click();
    const title = MCOPY.renameTitle('Ginger');
    await expect(dialogNamed(page, title).getByText(MCOPY.renameConsequence('Ginger'), { exact: true })).toBeVisible();
    await expect(nameField(page, title)).toHaveValue('Ginger');
    await dialogButton(page, title, MCOPY.saveName).click();
    await expect(dialogNamed(page, title).getByRole('status').filter({ hasText: MCOPY.nothingChanged })).toBeVisible();
    expect(posts, 'unchanged: nothing sent').toHaveLength(0);
    await nameField(page, title).fill('Ginger lemon');
    await dialogButton(page, title, MCOPY.saveName).click();
    await expect(toast(page, MCOPY.renamed('Ginger lemon'))).toBeVisible();
    await expect(pageBtn(page, MCOPY.rename('Ginger lemon'))).toBeFocused();
    await expectActive(page, 'tea_flavor', ['Ginger lemon', 'Lemon', 'Peach']);
    expect(posts).toHaveLength(1);
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.item_renamed']);
    const rows = await menuRows(x.id);
    expect(rows.find((r) => r.id === x.ids.Ginger)!, 'id and code kept (D-66)').toMatchObject({ code: 'ginger', label: 'Ginger lemon' });
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.Details])).toEqual([[MCOPY.audit.renamed, 'Tea flavor · Ginger → Ginger lemon']]);
  });

  test('UX-AC-B10 (L): "Deactivate Lemon" → dialog (focus on title) → Deactivate: Lemon inactive, toast, focus on h2 "Tea flavors", row "Tea flavor · Lemon · Active → Inactive"', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await pageBtn(page, MCOPY.deactivate('Lemon')).click();
    const title = MCOPY.deactivateTitle('Lemon');
    const d = dialogNamed(page, title);
    await expect(d.getByRole('heading', { name: title, exact: true })).toBeFocused();
    await expect(d.getByText(MCOPY.deactivateConsequence('Lemon', x.name), { exact: true })).toBeVisible();
    await dialogButton(page, title, MCOPY.deactivateBtn).click();
    await expect(toast(page, MCOPY.deactivated('Lemon'))).toBeVisible();
    await expect(d).toHaveCount(0);
    await expectActive(page, 'tea_flavor', ['Ginger', 'Peach']);
    await expect(page.getByTestId('menu-inactive-tea_flavor')).toContainText('Lemon');
    await expect(region(page, 'tea_flavor').getByRole('heading', { level: 2, name: MCOPY.heading.tea_flavor, exact: true })).toBeFocused();
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.item_deactivated']);
    expect(await activeLabels(x.id, 'tea_flavor')).toEqual(['Ginger', 'Peach']);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.Details])).toEqual([[MCOPY.audit.deactivated, 'Tea flavor · Lemon · Active → Inactive']]);
  });

  test('UX-AC-B12 (L, rename): another admin renames Ginger first → this page\'s rename writes nothing, the dialog closes, the list shows their name, the alert is focused', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const other = await poolCenterAdmin(x);
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await pageBtn(page, MCOPY.rename('Ginger')).click();
    const title = MCOPY.renameTitle('Ginger');
    await nameField(page, title).fill('Ginger lemon');
    await otherAdmin(other, x, { action: 'menu.rename', itemId: x.ids.Ginger, expectedLabel: 'Ginger', label: 'Zingy ginger' });
    await dialogButton(page, title, MCOPY.saveName).click();
    await expect(dialogNamed(page, title)).toHaveCount(0);
    const alert = sectionAlert(page, 'tea_flavor');
    await expect(alert).toContainText(MCOPY.stateChanged('tea_flavor'));
    await expect(alert).toBeFocused();
    await expectActive(page, 'tea_flavor', ['Zingy ginger', 'Lemon', 'Peach']);
    const rows = await menuAuditRows(x.id, since);
    expect(rows.map((r) => [r.action, r.actor_id]), 'only the other admin\'s rename').toEqual([['menu.item_renamed', other.id]]);
  });

  test('UX-AC-B14 (L, dialog): while "Add" is out → "Saving…", Cancel disabled, Esc does not close; released → added once', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    await openMenuAt(page, context, x.id);
    const posts = watchActions(page);
    const hold = await holdActions(page);
    const title = MCOPY.add('shake');
    await pageBtn(page, title).click();
    await nameField(page, title).fill('Mango');
    await dialogButton(page, title, MCOPY.addBtn).click();
    await expect.poll(() => hold.held.length).toBe(1);
    const d = dialogNamed(page, title);
    await expect(d.getByRole('button', { name: MCOPY.saving })).toBeVisible();
    await expect(dialogButton(page, title, MCOPY.cancel)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(d, 'Esc ignored while saving').toBeVisible();
    await expectAllWritesDisabled(page, 'add in flight');
    hold.release();
    await expect(toast(page, MCOPY.added('Mango', 'shake'))).toBeVisible();
    await expectActive(page, 'shake', ['Vanilla', 'Chocolate', 'Strawberry', 'Mango']);
    expect(posts).toHaveLength(1);
  });

  test('UX-AC-B15 (L, platform admin): the center is deactivated while the page is open → Rename → "{X} is inactive. Reactivate it before changing its menu." + "Reload"; nothing written', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await setCenterActive(x.id, false);
    await pageBtn(page, MCOPY.rename('Ginger')).click();
    const title = MCOPY.renameTitle('Ginger');
    await nameField(page, title).fill('Ginger lemon');
    await dialogButton(page, title, MCOPY.saveName).click();
    const alert = main(page).getByRole('alert').filter({ hasText: MCOPY.inactivePa(x.name) });
    await expect(alert).toBeVisible();
    await expect(alert.getByRole('button', { name: MCOPY.reload, exact: true }).or(alert.getByRole('link', { name: MCOPY.reload, exact: true }))).toHaveCount(1);
    expect(await menuAuditRows(x.id, since)).toEqual([]);
    expect((await menuRows(x.id)).find((r) => r.id === x.ids.Ginger)!.label).toBe('Ginger');
  });

  test('UX-AC-B20 (L, race): 49 shakes and the Add dialog open; another admin adds the 50th → "Add" answers menu_full: alert (focused), nothing written by this page; after Cancel the full state', async ({ page, context }) => {
    localOnly();
    const shakes = Array.from({ length: 49 }, (_, i) => ({ kind: 'shake' as const, label: `E2E shake ${String(i + 1).padStart(2, '0')}`, active: i < 47 }));
    const x = await menuCenter([{ kind: 'tea_flavor', label: 'Ginger' }, { kind: 'tea_temperature', label: 'Hot' }, ...shakes]);
    const other = await poolCenterAdmin(x);
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    const title = MCOPY.add('shake');
    await expect(pageBtn(page, title)).not.toHaveAttribute('aria-disabled', 'true');
    await pageBtn(page, title).click();
    await nameField(page, title).fill('Mango');
    await otherAdmin(other, x, { action: 'menu.add', kind: 'shake', label: 'E2E shake 50' });
    await dialogButton(page, title, MCOPY.addBtn).click();
    const alert = dialogNamed(page, title).getByRole('alert').filter({ hasText: MCOPY.full('shake') });
    await expect(alert).toBeVisible();
    await expect(alert).toBeFocused();
    const rows = await menuAuditRows(x.id, since);
    expect(rows.map((r) => [r.action, r.actor_id]), 'only the other admin\'s add').toEqual([['menu.item_added', other.id]]);
    await dialogButton(page, title, MCOPY.cancel).click();
    await expect(dialogNamed(page, title)).toHaveCount(0);
    await expect(pageBtn(page, title)).toHaveAttribute('aria-disabled', 'true');
    await expect(pageBtn(page, title)).toHaveAccessibleDescription(MCOPY.full('shake'));
    expect((await menuRows(x.id)).filter((r) => r.kind === 'shake')).toHaveLength(50);
  });

  test('AC-B18 (L): after an add and a move, /console/audit?category=menu lists exactly those two rows, newest first, with the 08-B words', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    await openMenuAt(page, context, x.id);
    const title = MCOPY.add('tea_flavor');
    await pageBtn(page, title).click();
    await nameField(page, title).fill('Mint');
    await dialogButton(page, title, MCOPY.addBtn).click();
    await expectActive(page, 'tea_flavor', ['Ginger', 'Lemon', 'Peach', 'Mint']);
    await pageBtn(page, MCOPY.moveUp('Mint')).click();
    await expectActive(page, 'tea_flavor', ['Ginger', 'Lemon', 'Mint', 'Peach']);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.About, e.Details])).toEqual([
      [MCOPY.audit.reordered, MCOPY.audit.about, 'Tea flavor · Mint · position 4 → 3'],
      [MCOPY.audit.added, MCOPY.audit.about, 'Tea flavor · Mint'],
    ]);
    const text = await main(page).innerText();
    expect(text, 'no code or id in the audit page').not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});

// =====================================================================================================================
// 10 S8 (W-CONSOLE): the "Shake ice" section (10 ux.md §5, §6 I13–I18; spec AC-24; UX-AC-18, 19, 20, 21; D-68).
// N = read-only at E2E Center (the fixture centre has no ice item and no test ever adds one there); L = writes at
// throwaway centres on the ephemeral stack only, viewed by the fixture platform admin (as the 08-B L cases).
// The shared helpers (test-utils/menu.ts, three kinds) are unchanged: the ice kind and its copy are typed here.
// Red before S8's code: no "Shake ice" region / "Add ice option" button on the page.
// =====================================================================================================================
const ICE_KIND = 'shake_ice' as unknown as Kind;
const ICE = {
  heading: 'Shake ice',
  help: 'Optional. While at least one is active, members and staff choose one with every shake; with one active option it is chosen for them. With none active, nobody is asked about ice.',
  add: 'Add ice option',
  activeList: 'Active ice options, in the order members see them',
  inactiveH3: 'Inactive ice options',
  emptyNone: "No ice options \u2014 members won't be asked.",
  emptyInactive: "No active ice options \u2014 members won't be asked. Reactivate one to ask them again.",
  lastNote: "It is the last active ice option, so members and staff won't be asked about ice.",
  added: (n: string) => `${n} added to ice options.`,
  kindWord: 'Shake ice',
};
const iceRegion = (page: Page) => main(page).getByRole('region', { name: ICE.heading, exact: true });
const iceOl = (page: Page) => main(page).getByRole('list', { name: ICE.activeList, exact: true });
/** The placeholder menu plus ice items (sort 0…n−1 in list order). */
const withIce = (active: string[], inactive: string[] = []) => [
  ...placeholderWith([]),
  ...[...active, ...inactive].map((label, i) => ({ kind: ICE_KIND, label, active: active.includes(label), sort: i })),
];

test.describe('10 menu ice (N): center admin, E2E Center (read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-18 / UX-AC-19: Shake ice is the fourth section, I14 help, "Add ice option" enabled; no ice items → I16 empty card; no notice', async ({ page }) => {
    await openMenu(page);
    const r = iceRegion(page);
    await expect(r, 'region named "Shake ice"').toBeVisible();
    await expect(r.getByRole('heading', { level: 2, name: ICE.heading, exact: true })).toBeVisible();
    await expect(r.getByText(ICE.help, { exact: true })).toBeVisible();
    const add = r.getByRole('button', { name: ICE.add, exact: true });
    await expect(add).toBeVisible();
    await expect(add).not.toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('menu-empty-shake_ice')).toHaveText(ICE.emptyNone);
    await expect(iceOl(page)).toHaveCount(0);
    await expect(page.getByTestId('menu-notice'), 'ice is optional: no notice').toHaveCount(0);
    await expect(main(page).getByText(/must stay active/)).toHaveCount(0);
  });
});

test.describe('10 menu ice (L): add, last item, audit', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-21 (L): "Add ice option" → dialog "Add ice option" → "With ice" → toast "With ice added to ice options.", in the active list, focus back on the Add button; one menu.item_added row (kind shake_ice); audit Details "Shake ice · With ice"', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await expect(page.getByTestId('menu-empty-shake_ice')).toHaveText(ICE.emptyNone);
    const posts = watchActions(page);
    await pageBtn(page, ICE.add).click();
    await expect(dialogNamed(page, ICE.add)).toBeVisible();
    await expect(nameField(page, ICE.add)).toBeFocused();
    await nameField(page, ICE.add).fill('With ice');
    await dialogButton(page, ICE.add, MCOPY.addBtn).click();
    await expect(toast(page, ICE.added('With ice'))).toBeVisible();
    await expect(dialogNamed(page, ICE.add)).toHaveCount(0);
    await expect(iceOl(page).locator(':scope > li')).toHaveCount(1);
    await expect(iceOl(page).getByRole('button', { name: MCOPY.rename('With ice'), exact: true })).toHaveCount(1);
    await expect(page.getByTestId('menu-empty-shake_ice')).toHaveCount(0);
    await expect(pageBtn(page, ICE.add)).toBeFocused();
    expect(posts, 'one server-action POST').toHaveLength(1);
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.item_added']);
    const row = (await menuAuditRows(x.id, since))[0]!;
    expect((row.after as Record<string, unknown>).kind).toBe('shake_ice');
    expect(row.actor_id).toBe(await paId());
    expect((await menuRows(x.id)).filter((r) => (r.kind as string) === 'shake_ice').map((r) => [r.label, r.is_active])).toEqual([['With ice', true]]);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.About, e.Details])).toEqual([[MCOPY.audit.added, MCOPY.audit.about, `${ICE.kindWord} · With ice`]]);
  });

  test('UX-AC-20 (L): the only active ice option → "Deactivate Without ice" enabled, no reason line; the dialog adds I18; confirm → inactive, I17 card, no notice, one row "Shake ice · Without ice · Active → Inactive"', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(withIce(['Without ice']));
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    const b = pageBtn(page, MCOPY.deactivate('Without ice'));
    await expect(b).not.toHaveAttribute('aria-disabled', 'true');
    await expect(iceRegion(page).getByText(/must stay active/)).toHaveCount(0);
    await b.click();
    const title = MCOPY.deactivateTitle('Without ice');
    const d = dialogNamed(page, title);
    await expect(d).toBeVisible();
    await expect(d.getByText(MCOPY.deactivateConsequence('Without ice', x.name), { exact: true })).toBeVisible();
    await expect(d.getByTestId('menu-last-ice-note')).toHaveText(ICE.lastNote);
    await dialogButton(page, title, MCOPY.deactivateBtn).click();
    await expect(toast(page, MCOPY.deactivated('Without ice'))).toBeVisible();
    await expect(d).toHaveCount(0);
    await expect(page.getByTestId('menu-empty-shake_ice')).toHaveText(ICE.emptyInactive);
    await expect(page.getByTestId('menu-inactive-shake_ice')).toContainText('Without ice');
    await expect(iceRegion(page).getByRole('heading', { level: 3, name: ICE.inactiveH3, exact: true })).toBeVisible();
    await expect(page.getByTestId('menu-notice'), 'ice not offered is not a missing kind').toHaveCount(0);
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.item_deactivated']);
    expect((await menuRows(x.id)).filter((r) => (r.kind as string) === 'shake_ice').map((r) => r.is_active)).toEqual([false]);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => [e.Action, e.Details])).toEqual([[MCOPY.audit.deactivated, `${ICE.kindWord} · Without ice · Active → Inactive`]]);
  });

  test('UX-AC-20 (L): two active ice options → the Deactivate dialog has no I18 note; Cancel sends nothing', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(withIce(['With ice', 'Without ice']));
    await openMenuAt(page, context, x.id);
    await expect(iceOl(page).locator(':scope > li')).toHaveCount(2);
    const posts = watchActions(page);
    await pageBtn(page, MCOPY.deactivate('With ice')).click();
    const title = MCOPY.deactivateTitle('With ice');
    await expect(dialogNamed(page, title)).toBeVisible();
    await expect(page.getByTestId('menu-last-ice-note')).toHaveCount(0);
    await dialogButton(page, title, MCOPY.cancel).click();
    await expect(dialogNamed(page, title)).toHaveCount(0);
    expect(posts).toHaveLength(0);
  });

  test('UX-AC-18 (L): "Move Without ice up" → Without ice, With ice; one menu.reordered row "Shake ice · Without ice · position 2 → 1"', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(withIce(['With ice', 'Without ice']));
    const since = windowStart();
    await openMenuAt(page, context, x.id);
    await pageBtn(page, MCOPY.moveUp('Without ice')).click();
    await expect(iceOl(page).locator(':scope > li').nth(0).getByRole('button', { name: MCOPY.rename('Without ice'), exact: true })).toHaveCount(1);
    await expect.poll(() => menuAuditRows(x.id, since).then((r) => r.map((a) => a.action))).toEqual(['menu.reordered']);
    const entries = await menuAuditPage(page);
    expect(entries.map((e) => e.Details)).toEqual([`${ICE.kindWord} · Without ice · position 2 → 1`]);
  });
});

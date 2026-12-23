// 08-B W2 accessibility of the Drinks menu `/console/menu` (spec-08b Test strategy §3a UX-AC-B9, B13 (offline), B16,
// B17, B18, B19; ux-08b.md §0 9, §2b, §2c, §2d; plan B8, dialog cases appended by B9).
// N = read-only, PR CI and the hosted nightly: the fixture center admin …0003 at E2E Center (storageState, 0 pin-login);
// nothing is written (offline presses send nothing; dialogs are only opened and cancelled).
// L = ephemeral stack only, at throwaway centers (test-utils/menu.ts `menuCenter`) viewed by the fixture platform admin:
// the empty, inactive, full and offline states for axe and contrast.
// Every case asserts the page guard "08-B menu page not built" first (h1 "Drinks menu"), so axe never scans a 404;
// until B8's code every case is red on that guard. Axe: 0 serious/critical (console-a11y.spec.ts rule).
// The read-failed state (UX-AC-B18 "error") is a server-side read failure with no browser seam; its markup is pinned by
// lib/menu-page.test.ts (role="alert" card) and not scanned here.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { storageFor } from './helpers';
import { deactivateThrowawayCenters, hasServiceKey } from './test-utils/admin-db';
import { isLocalStack } from './test-utils/local-sql';
import {
  KINDS,
  LOCAL_ONLY,
  MCOPY,
  NEEDS_KEY,
  PLACEHOLDER,
  activeOl,
  expectAllWritesDisabled,
  main,
  menuCenter,
  openMenu,
  openMenuAt,
  pageBtn,
  pressAriaDisabled,
  placeholderWith,
  region,
  watchActions,
  type Kind,
} from './test-utils/menu';
import { colours, contrastRatio } from './test-utils/tv';

function localOnly() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

async function expectNoSeriousAxeViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${what}: axe serious/critical`).toEqual([]);
}

/**
 * The TAB stops of E2E Center's menu, per UX-AC-B16 (ux-08b §2a 5, §2b): per section "Add {kind}" → each active row's
 * Move up → Move down → Rename → Deactivate → each inactive row's Rename → Reactivate → next section; then the footer.
 * Active rows are the fixture's placeholder menu (pinned, as before). Inactive rows are read from the page's own
 * inactive list (`menu-inactive-{kind}`, page order = A→Z per §2a 5, pinned by lib/menu-editor.test.ts), because items
 * are never deleted (D-66) and a hosted environment may hold items an admin deactivated (staging 50314921472).
 * With no inactive items the list is exactly the placeholder-only list (owner 18 Dec, option B).
 */
function expectedStops(inactive: Record<Kind, string[]>, ice: IceOnPage): string[] {
  const stops: string[] = [];
  for (const kind of KINDS) {
    stops.push(MCOPY.add(kind));
    const labels = PLACEHOLDER[kind];
    labels.forEach((n, i) => {
      stops.push(i === 0 ? MCOPY.moveUpFirst(n) : MCOPY.moveUp(n));
      stops.push(i === labels.length - 1 ? MCOPY.moveDownLast(n) : MCOPY.moveDown(n));
      stops.push(MCOPY.rename(n), MCOPY.deactivate(n));
    });
    for (const n of inactive[kind]) stops.push(MCOPY.rename(n), MCOPY.reactivate(n));
  }
  // 10 S8 (approved edit, spec §5 item 18, B): the fourth section "Shake ice" after Shakes, same stops per row. Its
  // active and inactive rows are read from the page (E2E Center has none; a hosted environment might).
  stops.push(ICE_ADD);
  ice.active.forEach((n, i) => {
    stops.push(i === 0 ? MCOPY.moveUpFirst(n) : MCOPY.moveUp(n));
    stops.push(i === ice.active.length - 1 ? MCOPY.moveDownLast(n) : MCOPY.moveDown(n));
    stops.push(MCOPY.rename(n), MCOPY.deactivate(n));
  });
  for (const n of ice.inactive) stops.push(MCOPY.rename(n), MCOPY.reactivate(n));
  return stops;
}

// 10 S8: the Shake ice section's add button and lists (ux.md §5.1; typed here, the shared helpers keep three kinds).
const ICE_ADD = 'Add ice option';
const ICE_ACTIVE_LIST = 'Active ice options, in the order members see them';
type IceOnPage = { active: string[]; inactive: string[] };
/** Names of the Shake ice rows on the page (active list in order, then the inactive list), from their Rename buttons. */
async function iceOnPage(page: Page): Promise<IceOnPage> {
  const names = async (root: Locator) =>
    (await root.count()) === 0
      ? []
      : root.evaluate((el) =>
          Array.from(el.querySelectorAll(':scope > li')).map((li) =>
            (li.querySelector('button[aria-label^="Rename "]')?.getAttribute('aria-label') ?? '').replace(/^Rename /, ''),
          ),
        );
  const active = await names(main(page).getByRole('list', { name: ICE_ACTIVE_LIST, exact: true }));
  const inactive = await names(page.getByTestId('menu-inactive-shake_ice'));
  expect([...active, ...inactive].every((n) => n.length > 0), 'every ice row has a name').toBe(true);
  return { active, inactive };
}

/**
 * The names of each kind's inactive rows, in page order, from `menu-inactive-{kind}` (absent → none). A row's name is
 * its first text span (label, then the "○ Inactive" badge, ux-08b §2b); the TAB walk then proves that the row's
 * "Rename {name}" and "Reactivate {name}" buttons carry that same name.
 */
async function inactiveOnPage(page: Page): Promise<Record<Kind, string[]>> {
  const out = { tea_flavor: [], tea_temperature: [], shake: [] } as Record<Kind, string[]>;
  for (const kind of KINDS) {
    const ul = page.getByTestId(`menu-inactive-${kind}`);
    if ((await ul.count()) === 0) continue;
    out[kind] = await ul.evaluate((el) =>
      Array.from(el.querySelectorAll(':scope > li')).map((li) => (li.querySelector('span > span')?.textContent ?? '').trim()),
    );
    expect(out[kind].every((n) => n.length > 0), `${kind}: every inactive row has a name`).toBe(true);
  }
  return out;
}

/** Green focus ring (box-shadow ring or outline) on the focused element, reached by keyboard. */
async function hasFocusRing(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    const cs = getComputedStyle(el);
    return (cs.boxShadow && cs.boxShadow !== 'none') || (cs.outlineStyle !== 'none' && cs.outlineWidth !== '0px');
  });
}

async function box(loc: Locator) {
  const b = await loc.boundingBox();
  expect(b, 'element has a box').not.toBeNull();
  return b!;
}

// =====================================================================================================================
// N: E2E Center as it stands (read-only)
// =====================================================================================================================
test.describe('08-B menu a11y (N): center admin, E2E Center', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-B16: TAB order per section (Add → Move up → Move down → Rename → Deactivate …) then the Audit log link; focus ring on every stop', async ({ page }) => {
    await openMenu(page);
    const stops = expectedStops(await inactiveOnPage(page), await iceOnPage(page));
    await pageBtn(page, stops[0]!).focus();
    // reach the first stop by keyboard too, so :focus-visible applies
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(pageBtn(page, stops[0]!)).toBeFocused();
    const noRing: string[] = [];
    for (let i = 0; i < stops.length; i++) {
      if (i > 0) await page.keyboard.press('Tab');
      await expect(pageBtn(page, stops[i]!), `TAB stop ${i + 1} of ${stops.length}: ${stops[i]}`).toBeFocused();
      if (!(await hasFocusRing(page))) noRing.push(stops[i]!);
    }
    await page.keyboard.press('Tab');
    await expect(main(page).getByRole('link', { name: MCOPY.footer, exact: true }), 'then the Audit log link').toBeFocused();
    expect(noRing, 'visible focus ring on every stop').toEqual([]);
  });

  test('UX-AC-B16: every button ≥ 48 px high, move buttons ≥ 48 × 48; no draggable element', async ({ page }) => {
    await openMenu(page);
    const buttons = main(page).getByRole('button');
    const n = await buttons.count();
    expect(n).toBeGreaterThan(30);
    const small: string[] = [];
    for (let i = 0; i < n; i++) {
      const b = await box(buttons.nth(i));
      if (b.height < 48) small.push(`${(await buttons.nth(i).getAttribute('aria-label')) ?? (await buttons.nth(i).innerText())}: h ${b.height}`);
    }
    expect(small, 'every button ≥ 48 px high').toEqual([]);
    for (const name of [MCOPY.moveUpFirst('Ginger'), MCOPY.moveDown('Ginger'), MCOPY.moveUp('Lemon'), MCOPY.moveDownLast('Strawberry')]) {
      const b = await box(pageBtn(page, name));
      expect(b.width, `${name}: width`).toBeGreaterThanOrEqual(48);
      expect(b.height, `${name}: height`).toBeGreaterThanOrEqual(48);
    }
    await expect(page.locator('[draggable="true"]')).toHaveCount(0);
  });

  test('UX-AC-B17: regions named by h2, <ol>s with their names, names include the item, glyphs aria-hidden, one polite live region (toast aside)', async ({ page }) => {
    await openMenu(page);
    for (const kind of KINDS) {
      await expect(region(page, kind)).toHaveCount(1);
      await expect(activeOl(page, kind)).toHaveJSProperty('tagName', 'OL');
    }
    await expect(pageBtn(page, MCOPY.moveDown('Ginger'))).toHaveCount(1);
    await expect(pageBtn(page, MCOPY.rename('Chocolate'))).toHaveCount(1);
    const unhidden = await main(page).evaluate((m) => {
      const out: string[] = [];
      const walker = document.createTreeWalker(m, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent ?? '';
        if (/[↑↓○]/.test(t) && !n.parentElement?.closest('[aria-hidden="true"]')) out.push(t.trim());
      }
      return out;
    });
    expect(unhidden, 'glyphs ↑ ↓ ○ are aria-hidden').toEqual([]);
    const live = await main(page).evaluate((m) => {
      const toastBox = m.lastElementChild; // ToastProvider renders the toast region after the page content
      return Array.from(m.querySelectorAll('[aria-live="polite"], [role="status"]'))
        .filter((el) => el !== toastBox && !toastBox?.contains(el))
        .map((el) => el.getAttribute('data-testid') ?? el.tagName);
    });
    expect(live, 'the announcer is the only polite live region of the page').toEqual(['menu-announcer']);
  });

  test('UX-AC-B18 (N): axe 0 serious/critical on the page', async ({ page }) => {
    await openMenu(page);
    await expectNoSeriousAxeViolations(page, 'success state');
  });

  for (const width of [1280, 768, 360]) {
    test(`UX-AC-B19 (N): ${width} px → no horizontal page scroll, every button ≥ 48 px${width === 360 ? ', rows stack (name, then actions), "Add …" full width' : ''}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openMenu(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'no horizontal scroll').toBeLessThanOrEqual(0);
      const buttons = main(page).getByRole('button');
      const n = await buttons.count();
      for (let i = 0; i < n; i++) expect((await box(buttons.nth(i))).height, `button ${i}`).toBeGreaterThanOrEqual(48);
      if (width === 360) {
        const row = activeOl(page, 'tea_flavor').locator(':scope > li').nth(1);
        const name = await box(row.getByText('Lemon', { exact: true }).first());
        const move = await box(pageBtn(page, MCOPY.moveUp('Lemon')));
        expect(move.y, 'actions on the line under the name').toBeGreaterThanOrEqual(name.y + name.height - 1);
        for (const kind of KINDS) {
          const add = await box(pageBtn(page, MCOPY.add(kind)));
          const list = await box(activeOl(page, kind));
          expect(add.width, `${MCOPY.add(kind)} full width`).toBeGreaterThanOrEqual(list.width - 2);
        }
      }
    });
  }

  test('UX-AC-B13 (N): offline → "Connect to the internet to change the menu.", every write control aria-disabled, presses send nothing', async ({ page, context }) => {
    await openMenu(page);
    const posts = watchActions(page);
    await context.setOffline(true);
    try {
      await expect(main(page).getByText(MCOPY.offlineLine, { exact: true })).toBeVisible();
      await expectAllWritesDisabled(page, 'offline');
      for (const name of [MCOPY.moveUp('Lemon'), MCOPY.moveDown('Ginger'), MCOPY.add('shake'), MCOPY.rename('Hot'), MCOPY.deactivate('Vanilla')]) {
        await pressAriaDisabled(pageBtn(page, name), `offline: ${name}`);
      }
      await page.waitForTimeout(300);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(posts, 'nothing sent').toHaveLength(0);
      await expectNoSeriousAxeViolations(page, 'offline state');
    } finally {
      await context.setOffline(false);
    }
    await expect(main(page).getByText(MCOPY.offlineLine, { exact: true })).toHaveCount(0);
  });
});

// =====================================================================================================================
// L: states at throwaway centers (platform admin …0004)
// =====================================================================================================================
test.describe('08-B menu a11y (L): states', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-B18 (L): axe on the empty state; the lime notice text ≥ 4.5:1 on its background', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter([]);
    await openMenuAt(page, context, x.id);
    await expect(page.getByTestId('menu-notice')).toBeVisible();
    await expectNoSeriousAxeViolations(page, 'empty state');
    const c = await colours(page.getByTestId('menu-notice'));
    expect(contrastRatio(c.color, c.background), 'notice contrast').toBeGreaterThanOrEqual(4.5);
  });

  test('UX-AC-B18 (L): axe on the inactive + last-active state; aria-disabled controls keep ink text ≥ 4.5:1', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter(placeholderWith(['Peach', 'Cold', 'Strawberry']));
    await openMenuAt(page, context, x.id);
    await expect(page.getByTestId('menu-inactive-tea_flavor')).toBeVisible();
    await expectNoSeriousAxeViolations(page, 'inactive state');
    const c = await colours(pageBtn(page, MCOPY.deactivate('Hot')));
    expect(contrastRatio(c.color, c.background), 'aria-disabled Deactivate contrast').toBeGreaterThanOrEqual(4.5);
  });

  test('UX-AC-B18 (L): axe on the full state (50 shakes)', async ({ page, context }) => {
    localOnly();
    const shakes = Array.from({ length: 50 }, (_, i) => ({ kind: 'shake' as const, label: `E2E shake ${String(i + 1).padStart(2, '0')}`, active: i < 48 }));
    const x = await menuCenter([{ kind: 'tea_flavor', label: 'Ginger' }, { kind: 'tea_temperature', label: 'Hot' }, ...shakes]);
    await openMenuAt(page, context, x.id);
    await expect(pageBtn(page, MCOPY.add('shake'))).toHaveAttribute('aria-disabled', 'true');
    await expectNoSeriousAxeViolations(page, 'full state');
  });
});

// =====================================================================================================================
// B9 — dialogs (N, read-only: opened by keyboard and closed with Esc / Cancel; the primary is never pressed)
// =====================================================================================================================
type DialogCase = { trigger: string; title: string; first: 'field' | 'title'; stops: string[] };
const DIALOG_CASES: DialogCase[] = [
  { trigger: MCOPY.add('tea_flavor'), title: MCOPY.add('tea_flavor'), first: 'field', stops: [MCOPY.name, MCOPY.addBtn, MCOPY.cancel] },
  { trigger: MCOPY.rename('Ginger'), title: MCOPY.renameTitle('Ginger'), first: 'field', stops: [MCOPY.name, MCOPY.saveName, MCOPY.cancel] },
  { trigger: MCOPY.deactivate('Ginger'), title: MCOPY.deactivateTitle('Ginger'), first: 'title', stops: [MCOPY.deactivateBtn, MCOPY.cancel] },
];

test.describe('08-B menu a11y (N): dialogs, center admin, E2E Center', () => {
  test.use({ storageState: storageFor('ca') });

  for (const c of DIALOG_CASES) {
    test(`UX-AC-B18: "${c.title}" — focus starts on the ${c.first}, TAB order ${c.stops.join(' → ')} trapped, Esc closes and focus returns; axe with it open; nothing sent`, async ({ page }) => {
      await openMenu(page);
      const posts = watchActions(page);
      const trigger = pageBtn(page, c.trigger);
      await trigger.focus();
      await page.keyboard.press('Enter');
      const d = page.getByRole('dialog', { name: c.title, exact: true });
      await expect(d).toBeVisible();
      const stop = (name: string) => (name === MCOPY.name ? d.getByLabel(MCOPY.name, { exact: true }) : d.getByRole('button', { name, exact: true }));
      if (c.first === 'field') await expect(stop(MCOPY.name), 'focus starts on Name').toBeFocused();
      else await expect(d.getByRole('heading', { name: c.title, exact: true }), 'focus starts on the title').toBeFocused();
      await expectNoSeriousAxeViolations(page, `${c.title} open`);
      if (c.first === 'title') await page.keyboard.press('Tab');
      await expect(stop(c.stops[0]!)).toBeFocused();
      for (let i = 1; i < c.stops.length; i++) {
        await page.keyboard.press('Tab');
        await expect(stop(c.stops[i]!), `TAB stop ${i + 1}: ${c.stops[i]}`).toBeFocused();
      }
      await page.keyboard.press('Tab');
      await expect(stop(c.stops[0]!), 'Tab from Cancel wraps (trapped)').toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(stop(c.stops[c.stops.length - 1]!), 'Shift+Tab wraps back to Cancel').toBeFocused();
      await page.keyboard.press('Escape');
      await expect(d).toHaveCount(0);
      await expect(trigger, 'focus returns to the trigger').toBeFocused();
      await page.keyboard.press('Enter');
      await expect(d).toBeVisible();
      await d.getByRole('button', { name: MCOPY.cancel, exact: true }).click();
      await expect(d).toHaveCount(0);
      await expect(trigger, 'after Cancel').toBeFocused();
      expect(posts, 'nothing sent').toHaveLength(0);
    });
  }

  test('UX-AC-B16: the Name input of the Add dialog is ≥ 48 px high; the dialog buttons ≥ 48 px', async ({ page }) => {
    await openMenu(page);
    await pageBtn(page, MCOPY.add('shake')).click();
    const d = page.getByRole('dialog', { name: MCOPY.add('shake'), exact: true });
    expect((await box(d.getByLabel(MCOPY.name, { exact: true }))).height).toBeGreaterThanOrEqual(48);
    for (const name of [MCOPY.addBtn, MCOPY.cancel]) expect((await box(d.getByRole('button', { name, exact: true }))).height, name).toBeGreaterThanOrEqual(48);
    await d.getByRole('button', { name: MCOPY.cancel, exact: true }).click();
    await expect(d).toHaveCount(0);
  });
});

// =====================================================================================================================
// 10 S8 (W-CONSOLE): Shake ice accessibility (10 ux.md §5, UX-AC-25, 26). L at throwaway centers (platform admin).
// Red before S8's code: no "Add ice option" button / Shake ice section.
// =====================================================================================================================
test.describe('10 menu ice a11y (L): Shake ice section', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  const ICE_KIND = 'shake_ice' as unknown as Kind;
  const I17 = "No active ice options \u2014 members won't be asked. Reactivate one to ask them again.";
  const I18 = "It is the last active ice option, so members and staff won't be asked about ice.";
  const ice = (labels: string[], inactive: string[] = []) =>
    labels.map((label, i) => ({ kind: ICE_KIND, label, active: !inactive.includes(label), sort: i }));

  test('UX-AC-25 (L): keyboard from "Add shake"\'s section on: the Shake ice stops follow Shakes in visual order, each with a focus ring and ≥ 48 px; then the Audit log link', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter([...placeholderWith([]), ...ice(['With ice', 'Without ice', 'Crushed ice'], ['Crushed ice'])]);
    await openMenuAt(page, context, x.id);
    const last = MCOPY.deactivate('Strawberry');
    await pageBtn(page, last).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(pageBtn(page, last)).toBeFocused();
    const stops = [
      ICE_ADD,
      MCOPY.moveUpFirst('With ice'),
      MCOPY.moveDown('With ice'),
      MCOPY.rename('With ice'),
      MCOPY.deactivate('With ice'),
      MCOPY.moveUp('Without ice'),
      MCOPY.moveDownLast('Without ice'),
      MCOPY.rename('Without ice'),
      MCOPY.deactivate('Without ice'),
      MCOPY.rename('Crushed ice'),
      MCOPY.reactivate('Crushed ice'),
    ];
    const noRing: string[] = [];
    const small: string[] = [];
    for (const name of stops) {
      await page.keyboard.press('Tab');
      await expect(pageBtn(page, name), `TAB stop: ${name}`).toBeFocused();
      if (!(await hasFocusRing(page))) noRing.push(name);
      if ((await box(pageBtn(page, name))).height < 48) small.push(name);
    }
    await page.keyboard.press('Tab');
    await expect(main(page).getByRole('link', { name: MCOPY.footer, exact: true }), 'then the Audit log link').toBeFocused();
    expect(noRing, 'visible focus ring on every ice stop').toEqual([]);
    expect(small, 'every ice control ≥ 48 px high').toEqual([]);
  });

  test('UX-AC-25 / 26 (L): axe 0 serious/critical with the I17 card, and with the I18 Deactivate dialog open; both read as plain text', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter([...placeholderWith([]), ...ice(['Without ice'])]);
    await openMenuAt(page, context, x.id);
    await pageBtn(page, MCOPY.deactivate('Without ice')).click();
    const d = page.getByRole('dialog', { name: MCOPY.deactivateTitle('Without ice'), exact: true });
    await expect(d.getByTestId('menu-last-ice-note')).toHaveText(I18);
    await expectNoSeriousAxeViolations(page, 'Deactivate dialog with the last-ice note');
    await d.getByRole('button', { name: MCOPY.cancel, exact: true }).click();
    await expect(d).toHaveCount(0);

    const y = await menuCenter([...placeholderWith([]), ...ice(['Without ice'], ['Without ice'])]);
    await openMenuAt(page, context, y.id);
    const card = page.getByTestId('menu-empty-shake_ice');
    await expect(card).toHaveText(I17);
    await expect(card.locator('[aria-hidden="true"], svg, img'), 'no glyph or icon').toHaveCount(0);
    await expect(card).not.toHaveAttribute('role', /alert|status/);
    await expectNoSeriousAxeViolations(page, 'Shake ice empty (inactive only)');
  });
});

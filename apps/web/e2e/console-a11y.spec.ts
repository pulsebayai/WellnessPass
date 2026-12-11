// 02 step 13 — console accessibility, milestone A part (UX-AC-18 A; spec Test strategy UX-15–18).
// Each page: its heading is asserted first (so axe never scans an error or a redirect), then axe reports 0
// serious/critical violations. Status badges carry text + icon, never colour alone (spec UX §0).
// CA …0003 / PA …0004 reuse auth.setup's storageState: 0 pin-login calls. Not @smoke (needs fixture sessions).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { storageFor } from './helpers';

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

const row = (page: Page, name: string) => page.getByRole('main').getByRole('row').filter({ hasText: name });

test.describe('center admin pages', () => {
  test.use({ storageState: storageFor('ca') });

  test('/console (Staff landing) has no serious or critical axe violations', async ({ page }) => {
    await page.goto('/console');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test('/console/staff has no serious or critical axe violations; status badges carry text + icon', async ({ page }) => {
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(row(page, 'E2E Staff').first()).toContainText(/●\s*Active/);
    await expectNoSeriousAxeViolations(page);
  });
});

test.describe('platform admin pages', () => {
  test.use({ storageState: storageFor('pa') });

  test('/console/centers (PA) has no serious or critical axe violations; status badges carry text + icon', async ({ page }) => {
    // maint nightly-green decision 3 (owner 11 Dec 2026): hosted only, the growing dev center list (centers are never
    // deleted, D-25) makes axe slower than the test timeout, so the test gets a fixed 90 s limit there (owner ruling
    // 11 Dec 2026 14:38 IST: 90 s, not test.slow(), which with the hosted 60 s timeout gave 3 × 60 = 180 s) and records
    // how many rows it scanned. Local/PR runs (same condition as playwright.config.ts `local`) are unchanged (default
    // 30 s). Temporary: the 08 proposal (centers list active-by-default or paged) is meant to replace it.
    const hosted = !(process.env.WP_BASE_URL ?? 'http://localhost:3000').startsWith('http://localhost');
    if (hosted) test.setTimeout(90_000);
    await page.goto('/console/centers');
    await expect(page.getByRole('heading', { level: 1, name: 'Centers', exact: true })).toBeVisible();
    await expect(row(page, 'E2E Center B')).toContainText(/●\s*Active/);
    if (hosted) {
      const rows = await page.getByRole('main').getByRole('row').count();
      test.info().annotations.push({ type: 'centers rows scanned', description: String(rows) });
      console.log(`console-a11y /console/centers: ${rows} rows scanned by axe`);
    }
    await expectNoSeriousAxeViolations(page);
  });
});

test('/login?notice=access_changed has no serious or critical axe violations', async ({ page }) => {
  await page.goto('/login?notice=access_changed');
  await expect(page.getByRole('status').filter({ hasText: 'Your access changed. Please sign in again.' })).toBeVisible();
  await expectNoSeriousAxeViolations(page);
});

// ======================================================================================================================
// 02 step 32 — milestone B part (UX-AC-15, UX-AC-17, UX-AC-18 B; spec UX §0, §3b, §3c, §4a, §4b).
// Dialogs: New center, Add center admin, Deactivate, Reactivate (platform admin …0004); Add staff, Remove, Reset PIN
// (center admin …0003). Dialogs are only opened and closed here (never submitted), on fixture rows/centers, except:
// Reactivate needs an inactive center (throwaway e2e-tmp-<runId>-<n>, deactivated by admin-db), and UX-AC-17 adds and
// resets throwaway +91 90000 5xxxx staff (deleted in afterAll / global-teardown). Those cases need the service key
// (local + dev) and skip on staging. 0 pin-login calls (storageState only).
// Focus order (UX-AC-15): fields → primary → Cancel; Tab from Cancel wraps to the first field and Shift+Tab from the
// first field wraps to Cancel (trapped). Initial focus: first field; Cancel for the destructive Deactivate / Remove.
// Focus ring: every control reached by keyboard shows a 2 px ring in --color-green, read from computed style (outline,
// or a Tailwind ring = box-shadow spread minus any ring-offset shadow).
// ======================================================================================================================
import type { Locator } from '@playwright/test';
import {
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  fixtureCenterId,
  hasServiceKey,
  setCenterActive,
  throwawayPhone,
  trackUserByPhone,
  type ThrowawayCenter,
} from './test-utils/admin-db';

const B_NEEDS_KEY = 'needs a service key for throwaway centers / people (local and dev only)';
const bMain = (page: Page) => page.getByRole('main');
const bDialog = (page: Page) => page.locator('dialog[open]');

type DialogCase = {
  name: string;
  who: 'ca' | 'pa';
  /** Navigates to the page holding the trigger and returns it (may skip the test when data is missing). */
  open: (page: Page) => Promise<Locator>;
  heading: (page: Page) => string;
  /** Tab stops in the expected order: fields → primary → Cancel (Cancel last). */
  stops: (d: Locator) => Locator[];
  initial: 'first' | 'cancel';
};

/** Inactive throwaway center for the Reactivate dialog (platform admin describe; null without a service key). */
let inactiveCenter: ThrowawayCenter | null = null;

async function gotoH1(page: Page, url: string, h1: string) {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1, name: h1, exact: true })).toBeVisible();
}

const reasonStops = (primary: string) => (d: Locator) => [
  d.getByLabel('Reason'),
  d.getByRole('button', { name: primary, exact: true }),
  d.getByRole('button', { name: 'Cancel', exact: true }),
];
const personStops = (d: Locator) => [
  d.getByLabel('Full name'),
  d.getByLabel('Phone'),
  d.getByLabel('Temporary PIN'),
  d.getByRole('button', { name: 'New suggestion', exact: true }),
  d.getByRole('button', { name: 'Add', exact: true }),
  d.getByRole('button', { name: 'Cancel', exact: true }),
];

const DIALOGS: DialogCase[] = [
  {
    name: 'New center',
    who: 'pa',
    open: async (page) => {
      await gotoH1(page, '/console/centers', 'Centers');
      return bMain(page).getByRole('button', { name: '+ New center', exact: true });
    },
    heading: () => 'New center',
    stops: (d) => [
      d.getByLabel('Name', { exact: true }),
      d.getByLabel('Location'),
      d.getByLabel('Identifier'),
      d.getByLabel('Timezone'),
      d.getByRole('button', { name: 'Create center', exact: true }),
      d.getByRole('button', { name: 'Cancel', exact: true }),
    ],
    initial: 'first',
  },
  {
    name: 'Add center admin',
    who: 'pa',
    open: async (page) => {
      await gotoH1(page, '/console/centers/e2e-center-b', 'E2E Center B');
      return bMain(page).getByRole('button', { name: '+ Add center admin', exact: true });
    },
    heading: () => 'Add center admin',
    stops: personStops,
    initial: 'first',
  },
  {
    name: 'Deactivate',
    who: 'pa',
    open: async (page) => {
      await gotoH1(page, '/console/centers/e2e-center-b', 'E2E Center B');
      return bMain(page).getByRole('button', { name: 'Deactivate center', exact: true });
    },
    heading: () => 'Deactivate E2E Center B?',
    stops: reasonStops('Deactivate center'),
    initial: 'cancel',
  },
  {
    name: 'Reactivate',
    who: 'pa',
    open: async (page) => {
      test.skip(!inactiveCenter, B_NEEDS_KEY);
      await gotoH1(page, `/console/centers/${inactiveCenter!.slug}`, inactiveCenter!.name);
      return bMain(page).getByRole('button', { name: 'Reactivate center', exact: true });
    },
    heading: () => `Reactivate ${inactiveCenter!.name}?`,
    stops: reasonStops('Reactivate center'),
    initial: 'first',
  },
  {
    name: 'Add staff',
    who: 'ca',
    open: async (page) => {
      await gotoH1(page, '/console/staff', 'Staff');
      return bMain(page).getByRole('button', { name: '+ Add staff', exact: true });
    },
    heading: () => 'Add staff at E2E Center',
    stops: personStops,
    initial: 'first',
  },
  {
    name: 'Remove',
    who: 'ca',
    open: async (page) => {
      await gotoH1(page, '/console/staff', 'Staff');
      return bMain(page).getByRole('button', { name: 'Remove E2E Staff', exact: true });
    },
    heading: () => 'Remove E2E Staff from E2E Center?',
    stops: reasonStops('Remove'),
    initial: 'cancel',
  },
  {
    name: 'Reset PIN',
    who: 'ca',
    open: async (page) => {
      await gotoH1(page, '/console/staff', 'Staff');
      return bMain(page).getByRole('button', { name: 'Reset PIN for E2E Staff', exact: true });
    },
    heading: () => 'Reset PIN for E2E Staff?',
    stops: (d) => [
      d.getByLabel('Reason'),
      d.getByLabel('Temporary PIN'),
      d.getByRole('button', { name: 'New suggestion', exact: true }),
      d.getByRole('button', { name: 'Reset PIN', exact: true }),
      d.getByRole('button', { name: 'Cancel', exact: true }),
    ],
    initial: 'first',
  },
];

/** Opens the dialog from the keyboard (focus the trigger, Enter); returns the open dialog and its trigger. */
async function openByKeyboard(page: Page, c: DialogCase): Promise<{ trigger: Locator; d: Locator }> {
  const trigger = await c.open(page);
  await expect(trigger).toBeEnabled();
  await trigger.focus();
  await page.keyboard.press('Enter');
  const d = bDialog(page);
  await expect(d.getByRole('heading', { name: c.heading(page), exact: true })).toBeVisible();
  return { trigger, d };
}

async function axeDialog(page: Page) {
  const results = await new AxeBuilder({ page }).include('dialog[open]').analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

/** Visible width (px) of the focused element's green focus ring, from computed style; 0 when there is none. */
async function focusRingOfActive(page: Page): Promise<{ who: string; width: number; detail: string }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const probe = document.createElement('span');
    probe.style.color = 'var(--color-green)';
    document.body.appendChild(probe);
    const green = getComputedStyle(probe).color;
    probe.remove();
    if (!el) return { who: '(none)', width: 0, detail: '' };
    const who = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.id).trim().slice(0, 40)}"`;
    const cs = getComputedStyle(el);
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 && cs.outlineColor === green) {
      return { who, width: parseFloat(cs.outlineWidth), detail: `outline ${cs.outlineWidth} ${cs.outlineColor}` };
    }
    const parts = cs.boxShadow === 'none' ? [] : cs.boxShadow.split(/,(?![^(]*\))/).map((s) => s.trim());
    type Sh = { color: string; nums: number[]; inset: boolean; visible: boolean };
    const shadows: Sh[] = parts.map((p) => {
      const color = (p.match(/^(rgba?\([^)]*\)|oklab\([^)]*\)|oklch\([^)]*\)|color\([^)]*\)|#[0-9a-f]+|[a-z]+)/i) ?? [''])[0];
      const nums = [...p.slice(color.length).matchAll(/(-?[\d.]+)px/g)].map((m) => parseFloat(m[1]!));
      const alpha = color.match(/rgba\([^)]*,\s*([\d.]+)\)/);
      return { color, nums, inset: /\binset\b/.test(p), visible: !(alpha && parseFloat(alpha[1]!) === 0) && color !== 'transparent' };
    });
    const flat = (s: Sh) => !s.inset && s.visible && (s.nums[0] ?? 0) === 0 && (s.nums[1] ?? 0) === 0 && (s.nums[2] ?? 0) === 0;
    const ring = shadows.filter((s) => flat(s) && s.color === green).map((s) => s.nums[3] ?? 0);
    if (!ring.length) return { who, width: 0, detail: `box-shadow ${cs.boxShadow}; outline ${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}; green ${green}` };
    const ringSpread = Math.max(...ring);
    const offset = Math.max(0, ...shadows.filter((s) => flat(s) && s.color !== green && (s.nums[3] ?? 0) < ringSpread).map((s) => s.nums[3] ?? 0));
    return { who, width: ringSpread - offset, detail: `box-shadow ${cs.boxShadow}` };
  });
}

function dialogTests(who: 'ca' | 'pa') {
  for (const c of DIALOGS.filter((x) => x.who === who)) {
    test(`UX-AC-15 ${c.name}: focus order fields → primary → Cancel and trap`, async ({ page }) => {
      const { d } = await openByKeyboard(page, c);
      const stops = c.stops(d);
      await stops[0]!.focus();
      await expect(stops[0]!).toBeFocused();
      for (let i = 1; i < stops.length; i++) {
        await page.keyboard.press('Tab');
        await expect(stops[i]!, `Tab stop ${i + 1} of ${stops.length}`).toBeFocused();
      }
      await page.keyboard.press('Tab');
      await expect(stops[0]!, 'Tab from Cancel wraps to the first field (trapped)').toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(stops[stops.length - 1]!, 'Shift+Tab from the first field wraps to Cancel (trapped)').toBeFocused();
    });

    test(`UX-AC-15 ${c.name}: Esc closes`, async ({ page }) => {
      const { d } = await openByKeyboard(page, c);
      await page.keyboard.press('Escape');
      await expect(d).toHaveCount(0);
    });

    test(`UX-AC-15 ${c.name}: initial focus ${c.initial === 'cancel' ? 'Cancel (destructive)' : 'first field'}`, async ({ page }) => {
      const { d } = await openByKeyboard(page, c);
      const stops = c.stops(d);
      await expect(c.initial === 'cancel' ? stops[stops.length - 1]! : stops[0]!).toBeFocused();
    });

    test(`UX-AC-15 ${c.name}: focus returns to trigger (Esc and Cancel)`, async ({ page }) => {
      const opened = await openByKeyboard(page, c);
      const trigger = opened.trigger;
      let d = opened.d;
      await page.keyboard.press('Escape');
      await expect(d).toHaveCount(0);
      await expect(trigger, 'after Esc').toBeFocused();

      await page.keyboard.press('Enter');
      d = bDialog(page);
      await expect(d.getByRole('heading', { name: c.heading(page), exact: true })).toBeVisible();
      const cancel = d.getByRole('button', { name: 'Cancel', exact: true });
      await cancel.focus();
      await page.keyboard.press('Enter');
      await expect(d).toHaveCount(0);
      await expect(trigger, 'after Cancel').toBeFocused();
    });

    test(`UX-AC-15 ${c.name}: 2 px focus ring (computed style) on every control`, async ({ page }) => {
      const { d } = await openByKeyboard(page, c);
      const stops = c.stops(d);
      const seen: string[] = [];
      for (let i = 0; i < stops.length; i++) {
        // Reach each control by keyboard (Tab then Shift+Tab, or the reverse for the last), so :focus-visible applies.
        const neighbour = i < stops.length - 1 ? stops[i + 1]! : stops[i - 1]!;
        await neighbour.focus();
        await page.keyboard.press(i < stops.length - 1 ? 'Shift+Tab' : 'Tab');
        await expect(stops[i]!, `stop ${i + 1} reached by keyboard`).toBeFocused();
        const r = await focusRingOfActive(page);
        seen.push(`${r.who}: ${r.width}px${r.width === 2 ? '' : ` (${r.detail})`}`);
      }
      expect(seen.filter((s) => !/: 2px$/.test(s)), '2 px green ring on every control').toEqual([]);
    });

    test(`UX-AC-18 ${c.name}: axe 0 serious/critical on the dialog`, async ({ page }) => {
      await openByKeyboard(page, c);
      await axeDialog(page);
    });
  }
}

test.describe('B dialogs: platform admin …0004 (UX-AC-15/18)', () => {
  test.use({ storageState: storageFor('pa') });

  test.beforeAll(async () => {
    if (!hasServiceKey()) return;
    inactiveCenter = await createThrowawayCenter();
    await setCenterActive(inactiveCenter.id, false);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  dialogTests('pa');

  test('UX-AC-18 New center with field errors: axe 0 serious/critical on the dialog', async ({ page }) => {
    const c = DIALOGS.find((x) => x.name === 'New center')!;
    const { d } = await openByKeyboard(page, c);
    await d.getByRole('button', { name: 'Create center', exact: true }).click();
    await expect(d.getByRole('alert').filter({ hasText: /Fix \d+ fields? to continue\./ })).toBeVisible();
    await axeDialog(page);
  });
});

test.describe('B dialogs: center admin …0003 (UX-AC-15/17/18)', () => {
  test.use({ storageState: storageFor('ca') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  dialogTests('ca');

  /** Live region inside the dialog whose whole text is exactly `text`. */
  const liveText = (d: Locator, text: string) =>
    d
      .locator('[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"]')
      .filter({ hasText: new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) });

  async function expectPanelA11y(page: Page, d: Locator, heading: string, pin: string) {
    const spaced = pin.split('').join(' ');
    await expect(d.getByRole('heading', { name: heading, exact: true }), 'focus on the panel heading').toBeFocused();
    await expect(
      liveText(d, `Temporary PIN ${spaced}. Hand it over in person. It won't be shown again.`),
      'announced digit by digit in a live region',
    ).toHaveCount(1);
    await axeDialog(page);
    // "Done" is reached by keyboard from the heading and shows the 2 px ring too.
    await page.keyboard.press('Tab');
    await expect(d.getByRole('button', { name: 'Done', exact: true })).toBeFocused();
    const r = await focusRingOfActive(page);
    expect(r.width, `Done focus ring (${r.detail})`).toBe(2);
    await d.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(d).toHaveCount(0);
  }

  test('UX-AC-17 add staff: one-time PIN panel live text digit by digit, focus on heading; axe 0 serious/critical', async ({ page }) => {
    test.skip(!hasServiceKey(), B_NEEDS_KEY);
    const name = `E2E Tmp ${Math.floor(Math.random() * 9000) + 1000} a11y`;
    const phone = throwawayPhone();
    await gotoH1(page, '/console/staff', 'Staff');
    await bMain(page).getByRole('button', { name: '+ Add staff', exact: true }).click();
    const d = bDialog(page);
    await d.getByLabel('Full name').fill(name);
    await d.getByLabel('Phone').fill(phone.slice(3));
    const pin = await d.getByLabel('Temporary PIN').inputValue();
    expect(pin).toMatch(/^\d{6}$/);
    try {
      await d.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(d.getByRole('heading', { name: `${name} can now sign in.`, exact: true })).toBeVisible();
      await expectPanelA11y(page, d, `${name} can now sign in.`, pin);
    } finally {
      await trackUserByPhone(phone);
    }
  });

  test('UX-AC-17 reset PIN: one-time PIN panel live text digit by digit, focus on heading; axe 0 serious/critical', async ({ page }) => {
    test.skip(!hasServiceKey(), B_NEEDS_KEY);
    const user = await createThrowawayUser();
    await assignRole(user.id, 'staff', await fixtureCenterId('e2e-center'));
    await gotoH1(page, '/console/staff', 'Staff');
    await bMain(page).getByRole('button', { name: `Reset PIN for ${user.name}`, exact: true }).click();
    const d = bDialog(page);
    await expect(d.getByRole('heading', { name: `Reset PIN for ${user.name}?`, exact: true })).toBeVisible();
    await d.getByLabel('Reason').fill('E2E a11y reset');
    const pin = await d.getByLabel('Temporary PIN').inputValue();
    expect(pin).toMatch(/^\d{6}$/);
    await d.getByRole('button', { name: 'Reset PIN', exact: true }).click();
    const heading = `New temporary PIN for ${user.name}`;
    await expect(d.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expectPanelA11y(page, d, heading, pin);
  });
});

// 03 step A15 — member console accessibility (UX-AC-21, UX-AC-22, UX-AC-32 web; spec UX §0 "Every dialog", §2, §3,
// §5–§8; plan A15 designer additions; W1/W2 [Likely]/[Uncertain] focus items: after Pause/Resume, after a void, and
// on the Show more cap path).
// Viewers:
// - fixture platform admin …0004 (auth.setup storageState, 0 pin-login calls) with wp_active_center set to a throwaway
//   center e2e-tmp-<runId>-<n>; members are member-pool accounts (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached
//   there through the real SQL function, set-up entries through the M2 functions (admin-db). The 51-member roster
//   reuses existing pool accounts first (admin-db poolAccounts), so hosted runs do not grow the pool by 51 each time.
// - fixture center admin …0003 at E2E Center, read-only (axe, th scope, hidden text, center names): nothing written.
// Keyboard: dialogs are opened from the keyboard (focus the trigger, Enter). Focus order fields → primary → Cancel; Tab
// from Cancel wraps to the first stop and Shift+Tab from the first wraps to Cancel (trapped). Focus ring: the 2 px ring
// in --color-green read from computed style (outline, or a Tailwind ring = box-shadow spread minus any ring offset), as
// 02 console-a11y.
// Service-key cases skip without the key (staging). The Show-older cap case (951 ledger writes) runs on the ephemeral
// stack only (L). Not @smoke.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import {
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureUserId,
  hasServiceKey,
  poolAccounts,
  recordPoolGrant,
  recordPoolGrants,
  runId,
  setPoolMembershipStatus,
  type ThrowawayCenter,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for pool members, throwaway centers and DB checks (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const CONSENT_LABEL = 'I gave this person the Wellness Pass privacy notice, and they agreed to be added.';
const CENTER = 'E2E Center';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rand = () => Math.floor(Math.random() * 9000) + 1000;

let seq = 0;
function orderId(): string {
  seq += 1;
  return `E2E-ORDER-${runId()}-${rand()}${seq}`;
}

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.locator('dialog[open]');
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const voidTrigger = (page: Page, order: string) =>
  main(page).getByRole('button', { name: new RegExp(`^Void subscription ${esc(order)}(?!\\d)`) });
const resetTrigger = (page: Page) => main(page).getByRole('button', { name: /^Reset PIN\b/ });
const rosterLinks = (page: Page) => main(page).locator('a[id^="member-row-"]');
const historyCells = (page: Page) => main(page).locator('[id^="history-row-"]');
const toastExact = (page: Page, text: string) =>
  page.locator('[role="status"]').filter({ hasText: new RegExp(`^\\s*${esc(text)}\\s*$`) });

// ---------- helpers ----------

async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

async function gotoRoster(page: Page, query = '') {
  const res = await page.goto(`/console/members${query}`);
  expect(res?.status(), `/console/members${query} status`).toBe(200);
  await expect(h1(page)).toHaveText('Members');
}

async function openDetail(page: Page, membershipId: string, name: string, query = '') {
  const p = `/console/members/${membershipId}${query}`;
  const res = await page.goto(p);
  expect(res?.status(), `${p} status`).toBe(200);
  await expect(h1(page), 'h1 = display name').toContainText(new RegExp(`^\\s*${esc(name)}`));
}

/** Presses Tab until `target` has focus (at most `max` presses); fails if it never gets it. */
async function tabTo(page: Page, target: Locator, label: string, max = 80) {
  await expect(target, `${label} present`).toHaveCount(1);
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target, `${label} reachable by Tab within ${max} presses`).toBeFocused();
}

/** What has focus: "h1", "h2", "body", or the element's tag + trimmed text (for messages). */
async function focusedWhat(page: Page): Promise<string> {
  return page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return 'body';
    if (a.id === 'member-title') return 'h1';
    if (a.id === 'history-heading') return 'h2';
    return `${a.tagName.toLowerCase()} ${(a.textContent ?? '').trim()}`;
  });
}

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze();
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

/**
 * Tabs through every control inside <main> from the top of the page (keyboard only, so :focus-visible applies) and
 * returns one line per control: `<who>: <n>px`. Stops once focus leaves <main> after having been inside.
 */
async function ringsOfMainControls(page: Page, max = 120): Promise<string[]> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen: string[] = [];
  let inside = false;
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const inMain = await page.evaluate(() => Boolean(document.activeElement?.closest('main')));
    if (!inMain) {
      if (inside) break;
      continue;
    }
    inside = true;
    const r = await focusRingOfActive(page);
    seen.push(`${r.who}: ${r.width}px${r.width === 2 ? '' : ` (${r.detail})`}`);
  }
  expect(inside, 'reached a control inside <main>').toBe(true);
  return seen;
}

/** Text of every live region on the page (role status/alert or aria-live), trimmed, non-empty. */
async function liveRegionTexts(page: Page): Promise<string[]> {
  const texts = await page.locator('[role="status"], [role="alert"], [aria-live]').allInnerTexts();
  return texts.map((t) => t.trim()).filter(Boolean);
}

/** Holds back the RSC request of the roster/history `?page=<n>` window by `delayMs` (so "Loading…" is observable). */
async function slowPageWindow(page: Page, pathname: string, n: number, delayMs = 1_500) {
  const matcher = (u: URL) => u.pathname === pathname && u.searchParams.get('page') === String(n);
  const handler = async (route: Route) => {
    if (route.request().headers()['rsc']) await new Promise((res) => setTimeout(res, delayMs));
    try {
      await route.continue();
    } catch {
      // page closed while held back
    }
  };
  await page.route(matcher, handler);
  return () => page.unroute(matcher, handler);
}

type PoolMembership = { membershipId: string; name: string; userId: string };

// ======================= platform admin …0004 at a throwaway center =======================

test.describe('Member console keyboard and focus: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  let center: ThrowawayCenter;
  let paId: string;

  test.beforeEach(async ({ context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    center = await createThrowawayCenter();
    paId = await fixtureUserId(PHONES.platformAdmin);
    await setActiveCenterCookie(context, center.id);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  async function memberAt(displayName?: string): Promise<PoolMembership> {
    const user = await createPoolMember();
    const name = displayName ?? user.name;
    const membershipId = await attachPoolMember({ user, center, actorId: paId, displayName: name });
    return { membershipId, name, userId: user.id };
  }

  test('UX-AC-21 keyboard path: nav Members → Search → a row → member detail; every action reachable by Tab/Enter', async ({ page }) => {
    const m = await memberAt();
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 3, orderId: order, actorId: paId });
    await memberAt();

    const res = await page.goto('/console');
    expect(res?.status()).toBeLessThan(400);
    await tabTo(page, page.getByRole('navigation', { name: 'Console' }).getByRole('link', { name: 'Members', exact: true }), 'nav "Members"');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/console\/members$/);
    await expect(h1(page)).toHaveText('Members');

    const search = page.getByRole('searchbox', { name: 'Search members' });
    await tabTo(page, search, 'search box');
    await page.keyboard.type(m.name);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('q') === m.name);
    await expect(rosterLinks(page)).toHaveCount(1);

    await tabTo(page, main(page).getByRole('link', { name: m.name, exact: true }), 'member row link');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/console/members/${m.membershipId}$`));
    await expect(h1(page)).toContainText(m.name);

    for (const [label, target] of [
      ['Record subscription', button(main(page), 'Record subscription')],
      ['Add opening balance', button(main(page), 'Add opening balance')],
      ['Edit name', button(main(page), 'Edit name')],
      ['Pause membership', button(main(page), 'Pause membership')],
      ['Reset PIN', resetTrigger(page)],
      ['Void', voidTrigger(page, order)],
    ] as const) {
      await tabTo(page, target, label);
    }
  });

  // ---------- each dialog: initial focus, order, trap, Esc, focus return, ring ----------

  type DialogCase = {
    name: string;
    /** Set-up + navigation; returns the trigger. */
    open: (page: Page) => Promise<{ trigger: Locator; heading: string }>;
    /** Tab stops: fields → primary → Cancel (Cancel last). */
    stops: (d: Locator) => Locator[];
    initial: 'first' | 'cancel';
  };

  const reasonStops = (primary: string) => (d: Locator) => [
    d.getByLabel('Reason', { exact: true }),
    button(d, primary),
    button(d, 'Cancel'),
  ];

  const DIALOGS: DialogCase[] = [
    {
      name: 'Add member',
      open: async (page) => {
        await memberAt();
        await gotoRoster(page);
        return { trigger: button(main(page), '+ Add member'), heading: `Add member at ${center.name}` };
      },
      stops: (d) => [
        d.getByLabel('Full name', { exact: true }),
        d.getByLabel('Phone', { exact: true }),
        d.getByLabel('Temporary PIN', { exact: true }),
        button(d, 'New suggestion'),
        d.getByLabel(CONSENT_LABEL),
        button(d, 'Read the privacy notice'),
        button(d, 'Add member'),
        button(d, 'Cancel'),
      ],
      initial: 'first',
    },
    {
      name: 'Record subscription',
      open: async (page) => {
        const m = await memberAt();
        await openDetail(page, m.membershipId, m.name);
        return { trigger: button(main(page), 'Record subscription'), heading: `Record subscription for ${m.name}` };
      },
      stops: (d) => [d.getByLabel('Credits', { exact: true }), d.getByLabel('Order ID', { exact: true }), button(d, 'Record subscription'), button(d, 'Cancel')],
      initial: 'first',
    },
    {
      name: 'Add opening balance',
      open: async (page) => {
        const m = await memberAt();
        await openDetail(page, m.membershipId, m.name);
        return { trigger: button(main(page), 'Add opening balance'), heading: `Add opening balance for ${m.name}` };
      },
      stops: (d) => [d.getByLabel('Credits', { exact: true }), d.getByLabel('Reason', { exact: true }), button(d, 'Add opening balance'), button(d, 'Cancel')],
      initial: 'first',
    },
    {
      name: 'Void',
      open: async (page) => {
        const m = await memberAt();
        const order = orderId();
        await recordPoolGrant({ membershipId: m.membershipId, credits: 4, orderId: order, actorId: paId });
        await openDetail(page, m.membershipId, m.name);
        return { trigger: voidTrigger(page, order), heading: 'Void this subscription?' };
      },
      stops: reasonStops('Void entry'),
      initial: 'cancel',
    },
    {
      name: 'Pause',
      open: async (page) => {
        const m = await memberAt();
        await openDetail(page, m.membershipId, m.name);
        return { trigger: button(main(page), 'Pause membership'), heading: `Pause ${m.name}'s membership at ${center.name}?` };
      },
      stops: reasonStops('Pause membership'),
      initial: 'cancel',
    },
    {
      name: 'Resume',
      open: async (page) => {
        const m = await memberAt();
        await setPoolMembershipStatus({ membershipId: m.membershipId, status: 'paused', reason: 'E2E set-up pause', actorId: paId });
        await openDetail(page, m.membershipId, m.name);
        return { trigger: button(main(page), 'Resume membership'), heading: `Resume ${m.name}'s membership at ${center.name}?` };
      },
      stops: reasonStops('Resume membership'),
      initial: 'first',
    },
    {
      name: 'Edit name',
      open: async (page) => {
        const m = await memberAt();
        await openDetail(page, m.membershipId, m.name);
        return { trigger: button(main(page), 'Edit name'), heading: 'Edit name' };
      },
      stops: (d) => [d.getByLabel(`Name at ${center.name}`, { exact: true }), button(d, 'Save'), button(d, 'Cancel')],
      initial: 'first',
    },
  ];

  for (const c of DIALOGS) {
    test(`UX-AC-21 ${c.name}: focus starts on ${c.initial === 'cancel' ? 'Cancel' : 'the first field'}, order fields → primary → Cancel, trapped, Esc closes, focus returns to the trigger, 2 px ring`, async ({
      page,
    }) => {
      const { trigger, heading } = await c.open(page);
      await expect(trigger).toBeEnabled();
      const openByKeyboard = async () => {
        await trigger.focus();
        await page.keyboard.press('Enter');
        const d = dialog(page);
        await expect(d.getByRole('heading', { name: heading, exact: true })).toBeVisible();
        return d;
      };

      let d = await openByKeyboard();
      const stops = c.stops(d);
      await expect(c.initial === 'cancel' ? stops[stops.length - 1]! : stops[0]!, 'initial focus').toBeFocused();

      // order + trap
      await stops[0]!.focus();
      await expect(stops[0]!).toBeFocused();
      for (let i = 1; i < stops.length; i++) {
        await page.keyboard.press('Tab');
        await expect(stops[i]!, `Tab stop ${i + 1} of ${stops.length}`).toBeFocused();
      }
      await page.keyboard.press('Tab');
      await expect(stops[0]!, 'Tab from Cancel wraps to the first stop (trapped)').toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(stops[stops.length - 1]!, 'Shift+Tab from the first stop wraps to Cancel (trapped)').toBeFocused();

      // 2 px green ring on every stop, each reached by keyboard
      const rings: string[] = [];
      for (let i = 0; i < stops.length; i++) {
        const neighbour = i < stops.length - 1 ? stops[i + 1]! : stops[i - 1]!;
        await neighbour.focus();
        await page.keyboard.press(i < stops.length - 1 ? 'Shift+Tab' : 'Tab');
        await expect(stops[i]!, `stop ${i + 1} reached by keyboard`).toBeFocused();
        const r = await focusRingOfActive(page);
        rings.push(`${r.who}: ${r.width}px${r.width === 2 ? '' : ` (${r.detail})`}`);
      }
      expect(rings.filter((s) => !/: 2px$/.test(s)), '2 px green ring on every control').toEqual([]);

      // Esc closes; focus back on the trigger
      await page.keyboard.press('Escape');
      await expect(d).toHaveCount(0);
      await expect(trigger, 'focus returns to the trigger after Esc').toBeFocused();

      // Cancel (by keyboard) closes; focus back on the trigger
      d = await openByKeyboard();
      await button(d, 'Cancel').focus();
      await page.keyboard.press('Enter');
      await expect(d).toHaveCount(0);
      await expect(trigger, 'focus returns to the trigger after Cancel').toBeFocused();
    });
  }

  // ---------- focus after success ----------

  test('UX-AC-21 focus after success: Record subscription → its trigger; opening balance → Record subscription; Edit name → its trigger', async ({
    page,
  }) => {
    const m = await memberAt();
    await openDetail(page, m.membershipId, m.name);
    const record = button(main(page), 'Record subscription');

    // Record subscription, keyboard only
    await record.focus();
    await page.keyboard.press('Enter');
    let d = dialog(page);
    await expect(d.getByLabel('Credits', { exact: true })).toBeFocused();
    await page.keyboard.type('5');
    await page.keyboard.press('Tab');
    const order = orderId();
    await page.keyboard.type(order);
    await page.keyboard.press('Enter');
    await expect(toastExact(page, `5 credits added for ${m.name} (order ${order}).`)).toHaveCount(1);
    await expect(d).toHaveCount(0);
    await expect(record, 'focus back on "Record subscription"').toBeFocused();

    // Opening balance: its trigger disappears, focus goes to "Record subscription" (spec UX §6)
    const ob = button(main(page), 'Add opening balance');
    await ob.focus();
    await page.keyboard.press('Enter');
    d = dialog(page);
    await expect(d.getByLabel('Credits', { exact: true })).toBeFocused();
    await page.keyboard.type('6');
    await page.keyboard.press('Tab');
    await page.keyboard.type('E2E paper register page 8');
    await page.keyboard.press('Tab');
    await expect(button(d, 'Add opening balance')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toastExact(page, `Opening balance of 6 credits added for ${m.name}.`)).toHaveCount(1);
    await expect(d).toHaveCount(0);
    await expect(ob, 'trigger gone').toHaveCount(0);
    await expect(record, 'focus on "Record subscription"').toBeFocused();

    // Edit name
    const edit = button(main(page), 'Edit name');
    const renamed = `E2E Tmp Member Renamed ${runId()} ${rand()}`;
    await edit.focus();
    await page.keyboard.press('Enter');
    d = dialog(page);
    const field = d.getByLabel(`Name at ${center.name}`, { exact: true });
    await expect(field).toBeFocused();
    await field.fill(renamed);
    await page.keyboard.press('Enter');
    await expect(toastExact(page, 'Name updated.')).toHaveCount(1);
    await expect(d).toHaveCount(0);
    await expect(h1(page)).toContainText(renamed);
    await expect(edit, 'focus back on "Edit name"').toBeFocused();
  });

  test('UX-AC-21 focus after Pause and after Resume → the status button (or the h1 if it is gone), never the page body', async ({ page }) => {
    const m = await memberAt();
    await openDetail(page, m.membershipId, m.name);

    // Pause by keyboard: initial focus Cancel → Shift+Tab ×2 → Reason
    await button(main(page), 'Pause membership').focus();
    await page.keyboard.press('Enter');
    let d = dialog(page);
    await expect(button(d, 'Cancel')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(d.getByLabel('Reason', { exact: true })).toBeFocused();
    await page.keyboard.type('E2E keyboard pause');
    await page.keyboard.press('Tab');
    await expect(button(d, 'Pause membership')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toastExact(page, `${m.name}'s membership is paused.`)).toHaveCount(1);
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/‖\s*Paused/);
    await expect.poll(() => focusedWhat(page), { message: 'focus after Pause' }).toMatch(/^(button Resume membership|h1)$/);

    // Resume by keyboard: initial focus Reason
    await button(main(page), 'Resume membership').focus();
    await page.keyboard.press('Enter');
    d = dialog(page);
    await expect(d.getByLabel('Reason', { exact: true })).toBeFocused();
    await page.keyboard.type('E2E keyboard resume');
    await page.keyboard.press('Tab');
    await expect(button(d, 'Resume membership')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toastExact(page, `${m.name}'s membership is active again.`)).toHaveCount(1);
    await expect(d).toHaveCount(0);
    await expect(main(page)).toContainText(/●\s*Active/);
    await expect.poll(() => focusedWhat(page), { message: 'focus after Resume' }).toMatch(/^(button Pause membership|h1)$/);
  });

  test('UX-AC-21 focus after a void → the history h2', async ({ page }) => {
    const m = await memberAt();
    const order = orderId();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 7, orderId: order, actorId: paId });
    await openDetail(page, m.membershipId, m.name);

    await voidTrigger(page, order).focus();
    await page.keyboard.press('Enter');
    const d = dialog(page);
    await expect(button(d, 'Cancel')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(d.getByLabel('Reason', { exact: true })).toBeFocused();
    await page.keyboard.type('E2E keyboard void');
    await page.keyboard.press('Tab');
    await expect(button(d, 'Void entry')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toastExact(page, `Entry voided. 7 credits removed for ${m.name}.`)).toHaveCount(1);
    await expect(d).toHaveCount(0);
    await expect(voidTrigger(page, order), 'the voided row offers no Void').toHaveCount(0);
    await expect.poll(() => focusedWhat(page), { message: 'focus after the void' }).toBe('h2');
    await expect(page.getByRole('heading', { level: 2, name: `History at ${center.name}` })).toBeFocused();
  });

  // ---------- 2 px ring on the page controls ----------

  test('UX-AC-21 2 px green focus ring on every control in the roster', async ({ page }) => {
    await memberAt();
    await memberAt();
    await gotoRoster(page, `?q=${encodeURIComponent(runId())}`);
    await expect(rosterLinks(page)).toHaveCount(2);
    const rings = await ringsOfMainControls(page);
    expect(rings.length, 'controls reached in <main>').toBeGreaterThanOrEqual(5);
    expect(rings.filter((s) => !/: 2px$/.test(s)), '2 px green ring on every control').toEqual([]);
  });

  test('UX-AC-21 2 px green focus ring on every control in member detail', async ({ page }) => {
    const m = await memberAt();
    await recordPoolGrant({ membershipId: m.membershipId, credits: 2, orderId: orderId(), actorId: paId });
    await openDetail(page, m.membershipId, m.name);
    const rings = await ringsOfMainControls(page);
    expect(rings.length, 'controls reached in <main>').toBeGreaterThanOrEqual(6);
    expect(rings.filter((s) => !/: 2px$/.test(s)), '2 px green ring on every control').toEqual([]);
  });

  // ---------- Show older entries at the cap (L: 951 ledger writes) ----------

  test('UX-AC-21 Show older entries reaching the cap (page 19) → focus on the first new row (#history-row-900), cap line, no button', async ({
    page,
  }) => {
    test.skip(!LOCAL, 'L: 951 ledger writes, ephemeral stack only');
    test.setTimeout(600_000);
    const m = await memberAt();
    const written = await recordPoolGrants({
      membershipId: m.membershipId,
      count: 951,
      credits: 1,
      orderPrefix: `E2E-CAP-${runId()}-${rand()}`,
      actorId: paId,
    });
    expect(written).toBe(951);

    await openDetail(page, m.membershipId, m.name, '?page=18');
    await expect(historyCells(page), 'page 18: 900 rows').toHaveCount(900);
    const more = button(main(page), 'Show older entries');
    await expect(more).toBeVisible();
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('page') === '19');
    await expect(historyCells(page), 'page 19 shows 950 rows (cap)').toHaveCount(950);
    await expect(main(page).getByText('Showing the newest 950 entries. Older entries are kept and counted in the balance.', { exact: true })).toBeVisible();
    await expect(more, 'no button at the cap').toHaveCount(0);
    await expect(page.locator('#history-row-900'), 'focus on the first new row').toBeFocused();
    await expect(page.locator('#history-region')).not.toHaveAttribute('aria-busy', /.*/);
  });
});

// ======================= 51 members at one throwaway center: Show more + Back =======================

test.describe('Members roster paging (51 members at a throwaway center): platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  let center: ThrowawayCenter;
  let names: string[] = [];
  let tag = '';

  test.beforeAll(async () => {
    if (!hasServiceKey()) return;
    test.setTimeout(300_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    center = await createThrowawayCenter();
    tag = `Roster ${runId()} ${rand()}`;
    const users = await poolAccounts(51);
    names = users.map((_, i) => `E2E ${tag} ${String(i + 1).padStart(3, '0')}`);
    for (let i = 0; i < users.length; i++) {
      await attachPoolMember({ user: users[i]!, center, actorId: paId, displayName: names[i] });
    }
  });

  test.beforeEach(async ({ context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await setActiveCenterCookie(context, center.id);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-21 Show more members → focus on row 51 name link (#member-row-50); "Loading…" + disabled + region aria-busy while pending; no new live-region text; direct ?page=2 leaves focus at the page start', async ({
    page,
  }) => {
    await gotoRoster(page);
    await expect(rosterLinks(page), 'first page: 50 rows').toHaveCount(50);
    await expect(rosterLinks(page).last()).toHaveText(names[49]!);
    const more = button(main(page), 'Show more members');
    await expect(more).toBeVisible();
    // The roster result line ("50 members" → "51 members") is the page's own count, not an announcement of the load.
    const resultLine = /^\d+ members?$/;
    const liveBefore = (await liveRegionTexts(page)).filter((t) => !resultLine.test(t));

    const release = await slowPageWindow(page, '/console/members', 2);
    try {
      await more.focus();
      await page.keyboard.press('Enter');
      const loading = button(main(page), 'Loading…');
      await expect(loading, 'busy label while pending').toBeVisible();
      await expect(loading, 'disabled while pending').toBeDisabled();
      await expect(page.locator('#members-region'), 'region aria-busy while pending').toHaveAttribute('aria-busy', 'true');
      await expect(page).toHaveURL((u) => new URL(u).searchParams.get('page') === '2', { timeout: 15_000 });
      await expect(rosterLinks(page), 'page 2: 51 rows').toHaveCount(51, { timeout: 15_000 });
    } finally {
      // removed only once the held-back request went through
      await release();
    }

    const row51 = page.locator('#member-row-50');
    await expect(row51).toHaveText(names[50]!);
    await expect(row51, 'focus on row 51 name link').toBeFocused();
    await expect(page.locator('#members-region'), 'aria-busy cleared').not.toHaveAttribute('aria-busy', /.*/);
    await expect(more, 'end: no button').toHaveCount(0);
    const liveAfter = (await liveRegionTexts(page)).filter((t) => !resultLine.test(t));
    expect(liveAfter, 'no new live-region text').toEqual(liveBefore);

    // a direct load of ?page=2 shows the same rows and moves no focus
    await gotoRoster(page, '?page=2');
    await expect(rosterLinks(page)).toHaveCount(51);
    expect(await focusedWhat(page), 'focus at the page start').toBe('body');
  });

  test('UX-AC-21 Back from member detail → same rows shown, URL keeps page and q', async ({ page }) => {
    const query = `?${new URLSearchParams({ q: tag, page: '2' })}`;
    await gotoRoster(page, query);
    await expect(rosterLinks(page), 'search, page 2: 51 rows').toHaveCount(51);
    await page.locator('#member-row-50').click();
    await expect(page).toHaveURL(/\/console\/members\/[0-9a-f-]{36}$/);
    await expect(h1(page)).toContainText(names[50]!);

    await main(page).getByRole('link', { name: 'Members', exact: true }).click();
    await expect(page).toHaveURL((u) => {
      const url = new URL(u);
      return url.pathname === '/console/members' && url.searchParams.get('q') === tag && url.searchParams.get('page') === '2';
    });
    await expect(rosterLinks(page), 'same 51 rows shown').toHaveCount(51);
    await expect(rosterLinks(page).last()).toHaveText(names[50]!);
    await expect(page.getByRole('searchbox', { name: 'Search members' }), 'search box keeps the query').toHaveValue(tag);
  });
});

// ======================= read-only: fixture center admin …0003 at E2E Center =======================

test.describe('Member console a11y (read): center admin …0003 at E2E Center (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  async function openFixtureDetail(page: Page) {
    await gotoRoster(page);
    await main(page).getByRole('row').filter({ hasText: 'E2E Member' }).getByRole('link', { name: /E2E Member/ }).click();
    await expect(page).toHaveURL(/\/console\/members\/[0-9a-f-]{36}$/);
    await expect(h1(page)).toContainText('E2E Member');
    await expect(main(page).getByText(`Balance at ${CENTER}`, { exact: true })).toBeVisible();
  }

  test('UX-AC-22 axe roster (E2E Center, default loaded state) → 0 serious/critical', async ({ page }) => {
    await gotoRoster(page);
    await expect(main(page).getByRole('row').filter({ hasText: 'E2E Member' })).toHaveCount(1);
    await expectNoSeriousAxeViolations(page);
  });

  test('UX-AC-22 axe …0001 detail (default loaded state) → 0 serious/critical', async ({ page }) => {
    await openFixtureDetail(page);
    await expect(page.getByRole('heading', { level: 2, name: `History at ${CENTER}` })).toBeVisible();
    await expectNoSeriousAxeViolations(page);
  });

  test('UX-AC-22 th scope, search label, badge text, hidden "credits" / "credits added" text', async ({ page }) => {
    await gotoRoster(page);
    // every table header is <th scope="col|row">
    const rosterTh = main(page).locator('th');
    expect(await rosterTh.count(), 'roster headers').toBeGreaterThanOrEqual(5);
    for (const s of await rosterTh.evaluateAll((ths) => ths.map((t) => t.getAttribute('scope')))) expect(s).toMatch(/^(col|row)$/);
    // the search has a label
    await expect(page.getByRole('searchbox', { name: 'Search members' })).toBeVisible();
    // badge text + icon, balance with hidden "credits"
    const row = main(page).getByRole('row').filter({ hasText: 'E2E Member' });
    await expect(row).toContainText(/●\s*Active/);
    const balanceCell = row.getByRole('cell').nth(2);
    await expect(balanceCell).toHaveText(/^\s*10\s*credits\s*$/);
    const hiddenCredits = await balanceCell.evaluate((cell) =>
      [...cell.querySelectorAll('*')].some((el) => {
        const r = el.getBoundingClientRect();
        return (el.textContent ?? '').trim() === 'credits' && r.width <= 1 && r.height <= 1;
      }),
    );
    expect(hiddenCredits, '"credits" is visually hidden text').toBe(true);

    await openFixtureDetail(page);
    const historyTh = main(page).locator('th');
    expect(await historyTh.count(), 'history headers').toBeGreaterThanOrEqual(5);
    for (const s of await historyTh.evaluateAll((ths) => ths.map((t) => t.getAttribute('scope')))) expect(s).toMatch(/^(col|row)$/);
    await expect(main(page)).toContainText(/●\s*Active/);
    const ob = main(page).getByRole('row').filter({ hasText: 'Opening balance' });
    await expect(ob).toContainText('+10');
    const hiddenAdded = await ob.evaluate((tr) =>
      [...tr.querySelectorAll('*')].some((el) => {
        const r = el.getBoundingClientRect();
        return (el.textContent ?? '').trim() === '10 credits added' && r.width <= 1 && r.height <= 1;
      }),
    );
    expect(hiddenAdded, '"10 credits added" is visually hidden text').toBe(true);
  });

  test('UX-AC-32 center name beside every balance; no "transfer", "move credits" or total', async ({ page }) => {
    const forbidden = /\btransfer|move credits|\btotal\b/i;
    await gotoRoster(page);
    await expect(main(page).getByText(new RegExp(`^${esc(CENTER)}$`, 'i')), 'center name (eyebrow) on the roster').toBeVisible();
    await expect(main(page).getByRole('row').filter({ hasText: 'E2E Member' })).toContainText('10');
    expect(await main(page).innerText(), 'roster').not.toMatch(forbidden);
    await expect(main(page)).not.toContainText('E2E Center B');

    await openFixtureDetail(page);
    await expect(main(page).getByText(`Balance at ${CENTER}`, { exact: true })).toBeVisible();
    await expect(main(page).getByText(`Credits never expire. They can be used only at ${CENTER}.`, { exact: true })).toBeVisible();
    await expect(main(page).getByRole('heading', { level: 2, name: `History at ${CENTER}` })).toBeVisible();
    expect(await main(page).innerText(), 'detail').not.toMatch(forbidden);
    await expect(main(page), 'no other center or its balance').not.toContainText('E2E Center B');
  });
});

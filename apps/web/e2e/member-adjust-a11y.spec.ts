// 07-A step A10: Adjust dialog accessibility (UX-AC-11, UX-AC-12 ♿; spec UX §1a–§1d, §0 rule 5 focus rules).
// Expected first result: RED in CI `web e2e` on the first assertion of every test, the guard `button "Adjust credits"`
// ("07 adjust not built") or `button "Give back 1 credit…"` on the eligible debit row ("07 give back not built").
// Viewer: fixture platform admin …0004 (auth.setup storageState, 0 pin-login calls), wp_active_center = a throwaway
// center e2e-tmp-<runId>-<n> with the test-owned menu, deactivated in afterAll. Members: fresh pool accounts
// (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached by …0004 with their own grant; visits through the real
// `member-checkin`, cancelled (no refund) through the real `queue-action` by a pool staff account; the linked adjustment
// of the Token-cell case through admin_adjust_credits (admin-db adjustPoolCredits, the same SQL as console-admin
// `ledger.adjust`). One adjustment is sent through the dialog (Esc ignored while busy). Fixture wallets are never
// written. Reasons carry the run marker "E2E adjust <runId>". Needs the service key (local + dev); skips on staging.
// Not @smoke: writes data.
// Testability IDs used (tester list, builder adds): `adjust-preview` (the polite live-region <p>), `adjust-summary`
// (the step-2 <dl>).
import AxeBuilder from '@axe-core/playwright';
import { formatToken } from '@wp/domain';
import { expect, test, type BrowserContext, type Locator, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PHONES, storageFor } from './helpers';
import { adjustPoolCredits, deactivateThrowawayCenters, fixtureUserId, hasServiceKey, runId, type ThrowawayUser } from './test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInCenter, type CheckInMember } from './test-utils/checkin';
import { freshPoolStaff, postQueueAction } from './test-utils/queue-action';

const NEEDS_KEY = 'needs a service key for throwaway centers, pool accounts, check-ins and queue actions (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const GIVE_BACK = 'Give back 1 credit…';
const COPY = {
  title: (name: string) => `Adjust credits for ${name}`,
  check: 'Check the change',
  chooseDirection: 'Choose add or remove.',
  quantity: 'Enter a whole number from 1 to 100.',
  reason: 'Enter a reason (at least 3 characters).',
  preview: (b: number, a: number, center: string) => `Balance now: ${b} → after: ${a} credits at ${center}.`,
  toastAdd: (n: number, name: string) => `${n} ${n === 1 ? 'credit' : 'credits'} added for ${name} (adjustment).`,
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const spaced = (token: string) => token.split('').join(' ');

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.locator('dialog[open]');
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const adjustButton = (page: Page) => page.getByRole('button', { name: 'Adjust credits', exact: true });
const radio = (d: Locator, name: 'Add credits' | 'Remove credits') => d.getByRole('radio', { name, exact: true });
const historyRows = (page: Page) =>
  main(page)
    .getByRole('table')
    .filter({ has: page.getByRole('columnheader', { name: 'Change' }) })
    .getByRole('row')
    .filter({ has: page.getByRole('cell') });
const rowFor = (page: Page, label: string, token: string) =>
  historyRows(page)
    .filter({ has: page.getByRole('cell', { name: label, exact: true }) })
    .filter({ has: page.getByRole('cell', { name: `token ${spaced(token)}`, exact: true }) });
const giveBackIn = (scope: Locator) => scope.getByRole('button', { name: new RegExp(`^${esc(GIVE_BACK)}`) });
const toastExact = (page: Page, text: string) =>
  page.locator('[role="status"]').filter({ hasText: new RegExp(`^\\s*${esc(text)}\\s*$`) });

// ---------- guards (plan A10: the first assertion of every test) ----------

async function guard(page: Page) {
  await expect(adjustButton(page), '07 adjust not built').toBeVisible();
}

async function guardGiveBack(row: Locator) {
  await expect(giveBackIn(row), '07 give back not built').toBeVisible();
}

// ---------- helpers ----------

async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

/** Text of the elements named by `aria-describedby` of the element (and of its fieldset, for radios). */
async function descriptions(el: Locator): Promise<string> {
  return el.evaluate((node) => {
    const text = (n: Element | null) =>
      (n?.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
    return `${text(node)} ${text(node.closest('fieldset'))} ${text(node.closest('[role="radiogroup"]'))}`;
  });
}

async function expectNoSeriousAxeViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `axe serious/critical: ${what}`).toEqual([]);
}

/** Every visible button in `scope` (and every radio's label row) is at least 48 px high. */
async function expectTargets48(scope: Locator, what: string) {
  const short = await scope.evaluate((root) => {
    const out: string[] = [];
    for (const b of Array.from(root.querySelectorAll<HTMLElement>('button'))) {
      const r = b.getBoundingClientRect();
      if (r.width > 0 && r.height < 48) out.push(`button "${(b.textContent ?? '').trim()}" ${r.height}px`);
    }
    for (const input of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="radio"]'))) {
      const row = input.closest('label') ?? input.parentElement;
      const h = row?.getBoundingClientRect().height ?? 0;
      if (h < 48) out.push(`radio row "${(row?.textContent ?? '').trim()}" ${h}px`);
    }
    return out;
  });
  expect(short, `targets ≥ 48 px: ${what}`).toEqual([]);
}

async function cancelNoRefund(staff: ThrowawayUser, visitId: string) {
  const a = await postQueueAction(staff, { action: 'cancel', idempotencyKey: randomUUID(), visitId, reason: 'E2E member left', refund: false });
  if (a.status !== 200 || a.body?.ok !== true || a.body?.noop === true) {
    throw new Error(`member-adjust-a11y: cancel → ${a.status} ${String(a.body?.code ?? (a.body ? 'noop' : 'non-JSON body'))}`);
  }
}

type World = { x: CheckInCenter; paId: string; staff: ThrowawayUser };
let worldP: Promise<World> | null = null;
function world(): Promise<World> {
  worldP ??= (async () => {
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const x = await checkinCenter();
    return { x, paId, staff: await freshPoolStaff(x) };
  })().catch((e) => {
    worldP = null;
    throw e;
  });
  return worldP;
}

const memberAt = (w: World, n: number): Promise<CheckInMember> => freshCheckInMember({ center: w.x, actorId: w.paId, credits: n });

// ======================= platform admin …0004 at a throwaway center =======================

test.describe('07 adjust dialog accessibility: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-11 keyboard: focus on "Add credits", arrows in the group, Tab order, trap, Esc, focus back; errors linked; polite preview; step 2 focus and order; Esc ignored while busy', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const w = await world();
    const m = await memberAt(w, 3);
    await setActiveCenterCookie(context, w.x.id);
    await page.goto(`/console/members/${m.membershipId}`);
    await guard(page);
    const trigger = adjustButton(page);

    const openByKeyboard = async () => {
      await trigger.focus();
      await page.keyboard.press('Enter');
      const d = dialog(page);
      await expect(d.getByRole('heading', { name: COPY.title(m.user.name), exact: true })).toBeVisible();
      return d;
    };

    // Step 1: initial focus, radio group arrows, Tab order, trap, Esc
    let d = await openByKeyboard();
    await expect(radio(d, 'Add credits'), 'initial focus on "Add credits"').toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(radio(d, 'Remove credits'), 'ArrowDown moves within the group').toBeFocused();
    await expect(radio(d, 'Remove credits')).toBeChecked();
    await page.keyboard.press('ArrowUp');
    await expect(radio(d, 'Add credits'), 'ArrowUp moves back').toBeFocused();
    await expect(radio(d, 'Add credits')).toBeChecked();
    const stops = [d.getByLabel('Credits', { exact: true }), d.getByLabel('Reason', { exact: true }), button(d, 'Review change'), button(d, 'Cancel')];
    const names = ['Credits', 'Reason', 'Review change', 'Cancel'];
    for (let i = 0; i < stops.length; i++) {
      await page.keyboard.press('Tab');
      await expect(stops[i]!, `Tab stop ${i + 1}: ${names[i]}`).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(radio(d, 'Add credits'), 'Tab from Cancel wraps to the first stop (trapped)').toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(button(d, 'Cancel'), 'Shift+Tab from the first stop wraps to Cancel (trapped)').toBeFocused();
    for (const label of ['Change', 'Add credits', 'Remove credits', 'Credits', 'Reason']) {
      await expect(d.getByText(label, { exact: true }).first(), `visible label "${label}"`).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(dialog(page), 'Esc closes').toHaveCount(0);
    await expect(trigger, 'focus returns to "Adjust credits"').toBeFocused();

    // Errors: aria-invalid + aria-describedby; preview in a polite live region
    d = await openByKeyboard();
    await button(d, 'Review change').click();
    await expect(d.getByText(COPY.quantity)).toBeVisible();
    const creditsField = d.getByLabel('Credits', { exact: true });
    const reasonField = d.getByLabel('Reason', { exact: true });
    await expect(creditsField).toHaveAttribute('aria-invalid', 'true');
    await expect(reasonField).toHaveAttribute('aria-invalid', 'true');
    await expect(creditsField, 'Credits error linked').toHaveAccessibleDescription(new RegExp(esc(COPY.quantity)));
    await expect(reasonField, 'Reason error linked').toHaveAccessibleDescription(new RegExp(esc(COPY.reason)));
    expect(await descriptions(radio(d, 'Add credits')), 'direction error linked (radio or its group)').toContain(COPY.chooseDirection);
    await radio(d, 'Add credits').check();
    await creditsField.fill('2');
    const preview = d.getByTestId('adjust-preview');
    await expect(preview).toHaveText(COPY.preview(3, 5, w.x.name));
    expect(
      await preview.evaluate((el) => el.closest('[aria-live]')?.getAttribute('aria-live') ?? null),
      'preview inside aria-live="polite"',
    ).toBe('polite');

    // Step 2: focus on "Check the change", then primary → Back → Cancel
    await reasonField.fill(`E2E adjust ${runId()} keyboard`);
    await button(d, 'Review change').click();
    const check = d.getByRole('heading', { name: COPY.check, exact: true });
    await expect(check, 'focus on "Check the change"').toBeFocused();
    const stops2 = [button(d, 'Add 2 credits'), button(d, 'Back'), button(d, 'Cancel')];
    for (let i = 0; i < stops2.length; i++) {
      await page.keyboard.press('Tab');
      await expect(stops2[i]!, `step 2 Tab stop ${i + 1}`).toBeFocused();
    }

    // Busy: Esc is ignored while the request is out; after success focus returns to "Adjust credits"
    const matcher = (u: URL) => u.pathname.startsWith('/console');
    const hold = async (route: Route) => {
      const r = route.request();
      if (r.method() === 'POST' && r.headers()['next-action']) await new Promise((res) => setTimeout(res, 1_500));
      try {
        await route.continue();
      } catch {
        // page closed while held back
      }
    };
    await page.route(matcher, hold);
    try {
      await button(d, 'Add 2 credits').focus();
      await page.keyboard.press('Enter');
      await expect(button(d, 'Adding…'), 'busy').toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog(page), 'Esc ignored while busy').toHaveCount(1);
      await expect(toastExact(page, COPY.toastAdd(2, m.user.name))).toHaveCount(1, { timeout: 30_000 });
    } finally {
      await page.unroute(matcher, hold);
    }
    await expect(dialog(page)).toHaveCount(0);
    await expect(adjustButton(page), 'focus back on "Adjust credits" after success').toBeFocused();
  });

  test('UX-AC-12 axe (light) in each step, top button and linked; "Give back 1 credit… for token 0 1 2"; targets ≥ 48 px; Token cells read as digits', async ({
    page,
    context,
  }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: 'light' });
    const w = await world();
    const m = await memberAt(w, 3);
    const v1 = await checkIn(m);
    await cancelNoRefund(w.staff, v1.visitId);
    const v2 = await checkIn(m);
    await cancelNoRefund(w.staff, v2.visitId);
    await adjustPoolCredits({ membershipId: m.membershipId, quantity: 1, reason: `E2E adjust ${runId()} a11y linked`, actorId: w.paId, visitId: v2.visitId });
    const [t1, t2] = [formatToken(v1.tokenNo), formatToken(v2.tokenNo)];
    await setActiveCenterCookie(context, w.x.id);
    await page.goto(`/console/members/${m.membershipId}`);
    const debit1 = rowFor(page, 'Shake', t1);
    await guardGiveBack(debit1);
    await guard(page);

    // Row action name, Token cells (debit and linked adjustment), the linked visit offers nothing more
    await expect(giveBackIn(debit1), 'accessible name').toHaveAccessibleName(`${GIVE_BACK} for token ${spaced(t1)}`);
    await expect(rowFor(page, 'Adjustment', t2), 'adjustment row Token cell reads "token d d d"').toHaveCount(1);
    await expect(giveBackIn(rowFor(page, 'Shake', t2)), 'a visit with a linked adjustment offers no "Give back"').toHaveCount(0);
    for (const [what, target] of [
      ['"Adjust credits"', adjustButton(page)],
      ['"Give back 1 credit…"', giveBackIn(debit1)],
    ] as const) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0, `${what} ≥ 48 px high`).toBeGreaterThanOrEqual(48);
    }

    // Top button: step 1 and step 2
    await adjustButton(page).click();
    let d = dialog(page);
    await expect(d.getByRole('heading', { name: COPY.title(m.user.name), exact: true })).toBeVisible();
    await expectTargets48(d, 'step 1');
    await expectNoSeriousAxeViolations(page, 'top button, step 1');
    await radio(d, 'Add credits').check();
    await d.getByLabel('Credits', { exact: true }).fill('1');
    await d.getByLabel('Reason', { exact: true }).fill(`E2E adjust ${runId()} a11y`);
    await button(d, 'Review change').click();
    await expect(d.getByRole('heading', { name: COPY.check, exact: true })).toBeVisible();
    await expect(d.getByTestId('adjust-summary')).toBeVisible();
    await expectTargets48(d, 'step 2');
    await expectNoSeriousAxeViolations(page, 'top button, step 2');
    await button(d, 'Cancel').click();
    await expect(dialog(page)).toHaveCount(0);

    // Linked: step 1 and step 2 (nothing sent)
    await giveBackIn(debit1).click();
    d = dialog(page);
    await expect(d.getByTestId('adjust-linked-visit')).toContainText(`Token ${t1}`);
    await expectTargets48(d, 'linked step 1');
    await expectNoSeriousAxeViolations(page, 'linked, step 1');
    await d.getByLabel('Reason', { exact: true }).fill(`E2E adjust ${runId()} a11y linked 2`);
    await button(d, 'Review change').click();
    await expect(d.getByRole('heading', { name: COPY.check, exact: true })).toBeVisible();
    await expectTargets48(d, 'linked step 2');
    await expectNoSeriousAxeViolations(page, 'linked, step 2');
    await button(d, 'Cancel').click();
    await expect(dialog(page)).toHaveCount(0);
  });
});

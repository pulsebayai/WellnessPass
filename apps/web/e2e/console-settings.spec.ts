// 08-A A13: the platform settings page `/console/settings` and its confirm dialog (spec-08a.md API §3, FR-6, AC-A14..A17,
// AC-A20 (Settings nav half, P-A11); ux-08a.md §3, §5; UX-AC-A1 (Settings half), A23, A24, A25, A31; intent metric 6;
// Test strategy §3 rows A14–A17, A20, §3a A23–A25, A31, §5 "Settings").
// Every case is LOCAL-ONLY (L; T-A6 owner default: settings e2e never runs on hosted dev, reads included) and calls
// `test.skip(!isLocalStack(), …)` first, except one read-only nav case (N, spec §3 row A20): a center admin's nav has no
// "Settings". Viewers: fixture platform admin …0004 and center admin …0003 via auth.setup storageState (0 pin-login).
// SHARED-ROW DEPENDENCY (spec Risk 7, T-A5 default): `platform_settings` is one platform-wide row read by the staff
// queue, the TV specs (tv-visibility.spec.ts runs at the default 2000 ms) and audit-log.spec.ts UX-AC-21 (l.610). This
// file relies on PR CI's `workers: 1, fullyParallel: false` (playwright.config.ts) so it never interleaves with them, and
// on audit-log.spec.ts restoring its own change. Each writing case asserts the precondition 2000/2000/60 first (fails
// loudly) and restores 2000/2000/60 in `finally` through the service-role `admin_set_platform_settings` as the fixture
// platform admin (the audit-log.spec.ts:610 method). Audit rows are counted only by actor, action and this test's own
// time window, never by position.
// Red until A13's code: the first assertion after the precondition is the page guard "08 settings page not built"
// (h1 "Settings"; /console/settings is a 404). The N case is red on the "Settings · soon" nav item.
// Copy typed from ux-08a.md §3/§7, never imported. No phone, name or id is printed.
// 11 B6 (spec AC-33 [B], E-15, D-59 amended, D-9 (a); aligned edits, owner default under the owner's 23 Dec rule): the
// page shows two fields (Staff refresh, TV refresh); "TV keeps served orders", its help and its error are gone; the
// stored `tv_served_linger_s` is kept by every form save (the form sends it back). AC-A15 now has two invalid fields.
import { expect, test, type Page, type Request } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { PHONES, storageFor } from './helpers';
import { activeCenterIds, adminDb, fixtureCenterId, fixtureUserId, hasServiceKey, setCentersActive } from './test-utils/admin-db';
import { isLocalStack } from './test-utils/local-sql';
import { setActiveCenter } from './test-utils/ops';

const SETTINGS = '/console/settings';
const DEFAULTS = { staff: 2000, tv: 2000, linger: 60 } as const;
type Stored = { staff: number; tv: number; linger: number };

const COPY = {
  h1: 'Settings',
  staff: 'Staff refresh',
  tv: 'TV refresh',
  linger: 'TV keeps served orders',
  helpStaff: (v: number) => `How often staff phones check for new orders. 1 to 30 seconds. Default 2. Current: ${v} s.`,
  helpTv: (v: number) => `How often TV boards check for changes. 1 to 30 seconds. Default 2. Current: ${v} s.`,
  helpLinger: (v: number) =>
    `How long a served order stays on the TV board. 0 to 600 seconds; 0 removes it as soon as it is served. Default 60. Current: ${v} s.`,
  errInterval: 'Enter a whole number from 1 to 30.',
  errLinger: 'Enter a whole number from 0 to 600.',
  fix2: 'Fix 2 fields to continue.',
  review: 'Review changes',
  nothing: 'Nothing changed. Edit a value first.',
  dialog: 'Save settings?',
  save: 'Save settings',
  saved: 'Settings saved. Phones and TVs pick them up within 10 minutes.',
  changed: 'Another admin changed these settings. The current values are shown; review and save again.',
} as const;

const LOCAL_ONLY = 'local stack only (writes or reads the shared platform_settings row; T-A6 owner default)';
function skipUnlessLocal() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), 'needs a service key (local stack)');
}

// ---- service-role reads and writes of the shared row ----
async function readStored(): Promise<Stored> {
  const { data, error } = await adminDb().from('platform_settings').select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s').single();
  if (error || !data) throw new Error(`console-settings: read platform_settings failed: ${error?.message ?? 'no row'}`);
  const r = data as { staff_poll_interval_ms: number; tv_poll_interval_ms: number; tv_served_linger_s: number };
  return { staff: r.staff_poll_interval_ms, tv: r.tv_poll_interval_ms, linger: r.tv_served_linger_s };
}

let paIdCache: string | null = null;
async function paId(): Promise<string> {
  paIdCache ??= await fixtureUserId(PHONES.platformAdmin);
  return paIdCache;
}

/** The audited write as the fixture platform admin (service role, fresh request id); noop when unchanged. */
async function writeStored(v: Stored): Promise<{ noop: boolean }> {
  const requestId = randomUUID();
  const hash = createHash('sha256').update(JSON.stringify({ fn: 'admin_set_platform_settings', requestId, v })).digest('hex');
  const { data, error } = await adminDb().rpc('admin_set_platform_settings', {
    p_actor: await paId(),
    p_request_id: requestId,
    p_request_hash: hash,
    p_staff_poll_interval_ms: v.staff,
    p_tv_poll_interval_ms: v.tv,
    p_tv_served_linger_s: v.linger,
  });
  const d = data as { ok?: boolean; noop?: boolean } | null;
  if (error || !d?.ok) throw new Error(`console-settings: admin_set_platform_settings failed: ${error?.message ?? JSON.stringify(data)}`);
  return { noop: d.noop === true };
}

async function restoreDefaults(): Promise<void> {
  const s = await readStored();
  if (s.staff !== DEFAULTS.staff || s.tv !== DEFAULTS.tv || s.linger !== DEFAULTS.linger) await writeStored({ ...DEFAULTS });
}

/** Precondition of every writing case: the row holds the defaults (TV and staff specs depend on them). */
async function assertDefaults(): Promise<void> {
  expect(await readStored(), 'precondition: platform_settings = 2000/2000/60 (restore it before running other specs)').toEqual(DEFAULTS);
}

/** `platform.settings_changed` rows by the fixture platform admin since `since` (this test's own window). */
async function auditCount(since: string): Promise<number> {
  const { count, error } = await adminDb()
    .from('audit_events')
    .select('id', { count: 'exact', head: true })
    .eq('action', 'platform.settings_changed')
    .eq('actor_id', await paId())
    .gte('occurred_at', since);
  if (error) throw new Error(`console-settings: count audit rows failed: ${error.message}`);
  return count ?? 0;
}
const windowStart = () => new Date(Date.now() - 5_000).toISOString();

// ---- page helpers ----
const main = (page: Page) => page.getByRole('main');
const nav = (page: Page) => page.getByRole('navigation', { name: 'Console' });
const input = (page: Page, label: string) => main(page).getByLabel(label, { exact: true });
const reviewBtn = (page: Page) => main(page).getByRole('button', { name: COPY.review, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: COPY.dialog });

async function guardSettings(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: COPY.h1, exact: true }), '08 settings page not built').toBeVisible();
}

async function openSettings(page: Page): Promise<void> {
  await page.goto(SETTINGS);
  await guardSettings(page);
}

/** Server-action POSTs (`next-action` header) sent by the page. */
function watchActions(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) seen.push(r);
  });
  return seen;
}

/** The two fields and their help (11 B6: no linger field, label or help, whatever the stored linger). */
async function expectFields(page: Page, s: Stored): Promise<void> {
  await expect(input(page, COPY.staff)).toHaveValue(String(s.staff / 1000));
  await expect(input(page, COPY.tv)).toHaveValue(String(s.tv / 1000));
  await expect(main(page).getByText(COPY.helpStaff(s.staff / 1000), { exact: true })).toBeVisible();
  await expect(main(page).getByText(COPY.helpTv(s.tv / 1000), { exact: true })).toBeVisible();
  await expect(main(page).getByRole('textbox'), '11 B6: exactly two fields').toHaveCount(2);
  await expect(input(page, COPY.linger), '11 B6: no linger field').toHaveCount(0);
  await expect(main(page).getByText(COPY.helpLinger(s.linger), { exact: true }), '11 B6: no linger help').toHaveCount(0);
  await expect(main(page), '11 B6: the linger is never named').not.toContainText(COPY.linger);
}

// =====================================================================================================================
// N (read-only): center admin nav
// =====================================================================================================================
test.describe('08 settings (N): center admin', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-A20 / UX-AC-A1: a center admin\'s nav has no "Settings" (not even disabled); "Credits · soon" is the only soon item', async ({ page }) => {
    await page.goto('/console');
    await expect(nav(page).getByRole('link', { name: 'Queue', exact: true })).toBeVisible();
    await expect(nav(page).getByText('Settings')).toHaveCount(0);
    await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'soon' })).toHaveCount(1);
    await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'soon' })).toContainText('Credits');
  });
});

// =====================================================================================================================
// L: center admin redirect
// =====================================================================================================================
test.describe('08 settings (L): center admin access', () => {
  test.use({ storageState: storageFor('ca') });

  test('AC-A17 / UX-AC-A23: a center admin opening /console/settings lands on /console', async ({ page }) => {
    skipUnlessLocal();
    await page.goto(SETTINGS);
    await expect(page, 'redirected to /console (the centers-page rule)').toHaveURL(/\/console$/);
    await expect(page.getByRole('heading', { level: 1, name: COPY.h1, exact: true })).toHaveCount(0);
    await expect(main(page).getByLabel(COPY.staff, { exact: true })).toHaveCount(0);
  });
});

// =====================================================================================================================
// L: platform admin
// =====================================================================================================================
test.describe('08 settings (L): platform admin', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await restoreDefaults();
  });

  test('UX-AC-A23 (11 B6): the two fields show the stored values (service-role read ÷ 1000) with "Current: … s." help, no linger field; nav "Settings" is current', async ({ page }) => {
    skipUnlessLocal();
    await openSettings(page);
    const stored = await readStored();
    await expectFields(page, stored);
    for (const label of [COPY.staff, COPY.tv]) {
      expect(await input(page, label).evaluate((el) => el.getBoundingClientRect().height), `${label}: input ≥ 48 px high`).toBeGreaterThanOrEqual(48);
    }
    const navSettings = nav(page).getByRole('link', { name: 'Settings', exact: true });
    await expect(navSettings).toHaveAttribute('href', SETTINGS);
    await expect(navSettings).toHaveAttribute('aria-current', 'page');
  });

  test('AC-A20 / UX-AC-A1: platform admin with 0 active centers → "Queue" disabled "Create a center first", "Settings" an enabled link that opens the page', async ({ page, context }) => {
    skipUnlessLocal();
    await openSettings(page);
    const restore = await activeCenterIds();
    await setActiveCenter(context, await fixtureCenterId('e2e-center'));
    try {
      await setCentersActive(restore, false);
      await page.goto('/console');
      await expect(nav(page).getByRole('link', { name: /Queue/ })).toHaveCount(0);
      await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'Queue' })).toContainText('Create a center first');
      const navSettings = nav(page).getByRole('link', { name: 'Settings', exact: true });
      await expect(navSettings).toBeVisible();
      await navSettings.click();
      await expect(page).toHaveURL(/\/console\/settings$/);
      await guardSettings(page);
      await expect(input(page, COPY.staff)).toBeVisible();
    } finally {
      await setCentersActive(restore, true);
    }
  });

  test('AC-A15 / UX-AC-A24 (11 B6): "0", "31" → "Fix 2 fields to continue.", range errors, aria-invalid, focus on "Staff refresh"; unchanged → "Nothing changed. Edit a value first."; 0 server-action POSTs, no dialog', async ({ page }) => {
    skipUnlessLocal();
    await assertDefaults();
    await openSettings(page);
    const posts = watchActions(page);
    await reviewBtn(page).click();
    await expect(main(page).getByText(COPY.nothing, { exact: true })).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);

    await input(page, COPY.staff).fill('0');
    await input(page, COPY.tv).fill('31');
    await reviewBtn(page).click();
    await expect(main(page).getByRole('alert').filter({ hasText: COPY.fix2 })).toBeVisible();
    await expect(main(page).getByText(COPY.errInterval, { exact: true })).toHaveCount(2);
    await expect(main(page).getByText(COPY.errLinger, { exact: true }), '11 B6: no linger error').toHaveCount(0);
    for (const label of [COPY.staff, COPY.tv]) {
      await expect(input(page, label), `${label}: aria-invalid`).toHaveAttribute('aria-invalid', 'true');
      const described = await input(page, label).evaluate((el) =>
        (el.getAttribute('aria-describedby') ?? '')
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' | '),
      );
      expect(described, `${label}: the error is in aria-describedby`).toContain(COPY.errInterval);
    }
    await expect(input(page, COPY.staff)).toBeFocused();
    await expect(dialog(page)).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(posts, 'no server-action POST for a refused or unchanged form').toHaveLength(0);
    expect(await readStored()).toEqual(DEFAULTS);
  });

  test('AC-A14 / UX-AC-A25 (metric 6): staff 3 → dialog lists only "Staff refresh: 2 s → 3 s" → Save (double click) → 1 request, toast, "Current: 3 s.", 3000/2000/60, exactly 1 audit row; the same values again via the API → noop, no new row', async ({ page }) => {
    skipUnlessLocal();
    await assertDefaults();
    await openSettings(page);
    const since = windowStart();
    const before = await auditCount(since);
    try {
      const posts = watchActions(page);
      await input(page, COPY.staff).fill('3');
      await reviewBtn(page).click();
      const d = dialog(page);
      await expect(d).toBeVisible();
      await expect(d).toContainText('Staff refresh: 2 s → 3 s');
      await expect(d).not.toContainText('TV refresh:');
      await expect(d).not.toContainText('TV keeps served orders:');
      await d.getByRole('button', { name: COPY.save, exact: true }).dblclick();
      await expect(page.getByText(COPY.saved, { exact: true })).toBeVisible();
      await expect(d).toHaveCount(0);
      await expect(main(page).getByText(COPY.helpStaff(3), { exact: true })).toBeVisible();
      await expect(reviewBtn(page), 'focus returns to "Review changes"').toBeFocused();
      expect(posts, 'exactly one server-action POST (double click included)').toHaveLength(1);
      expect(await readStored()).toEqual({ staff: 3000, tv: 2000, linger: 60 });
      expect((await auditCount(since)) - before, 'exactly one platform.settings_changed row').toBe(1);

      expect(await writeStored({ staff: 3000, tv: 2000, linger: 60 }), 'the same values again → noop').toEqual({ noop: true });
      expect((await auditCount(since)) - before, 'noop writes no audit row').toBe(1);
      await page.reload();
      await guardSettings(page);
      await reviewBtn(page).click();
      await expect(main(page).getByText(COPY.nothing, { exact: true })).toBeVisible();
      await expect(dialog(page)).toHaveCount(0);
    } finally {
      await restoreDefaults();
    }
  });

  test('AC-A16 / UX-AC-A31: stored staff changed to 4 s through the API after the page loaded → staff 3 → Save → refused: alert (focused), staff shows 4 with "Current: 4 s.", no toast, stored staff stays 4000, no row from the form', async ({ page }) => {
    skipUnlessLocal();
    await assertDefaults();
    await openSettings(page);
    await expectFields(page, { ...DEFAULTS });
    const since = windowStart();
    try {
      await writeStored({ staff: 4000, tv: 2000, linger: 60 });
      const afterApi = await auditCount(since);
      await input(page, COPY.staff).fill('3');
      await reviewBtn(page).click();
      await dialog(page).getByRole('button', { name: COPY.save, exact: true }).click();
      const alert = main(page).getByRole('alert').filter({ hasText: COPY.changed });
      await expect(alert).toBeVisible();
      await expect(alert).toHaveText(new RegExp(`^\\s*!?\\s*${COPY.changed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`));
      expect(await alert.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)), 'the alert has focus').toBe(true);
      await expect(dialog(page)).toHaveCount(0);
      await expect(input(page, COPY.staff)).toHaveValue('4');
      await expect(main(page).getByText(COPY.helpStaff(4), { exact: true })).toBeVisible();
      await expect(page.getByText(COPY.saved, { exact: true })).toHaveCount(0);
      expect(await readStored()).toEqual({ staff: 4000, tv: 2000, linger: 60 });
      expect(await auditCount(since), 'nothing written by the refused save').toBe(afterApi);
    } finally {
      await restoreDefaults();
    }
  });

  test('AC-A16 (two pages): both open at 2/2/60; page 1 saves staff 3; page 2 changes TV to 5 and saves → refused with the alert, shows 3/2/60 with "Current: 3 s.", stored 3000/2000/60, no extra row', async ({ page, context }) => {
    skipUnlessLocal();
    await assertDefaults();
    await openSettings(page);
    const page2 = await context.newPage();
    const since = windowStart();
    const before = await auditCount(since);
    try {
      await openSettings(page2);
      await expectFields(page2, { ...DEFAULTS });

      await input(page, COPY.staff).fill('3');
      await reviewBtn(page).click();
      await dialog(page).getByRole('button', { name: COPY.save, exact: true }).click();
      await expect(page.getByText(COPY.saved, { exact: true })).toBeVisible();
      expect(await readStored()).toEqual({ staff: 3000, tv: 2000, linger: 60 });

      await input(page2, COPY.tv).fill('5');
      await reviewBtn(page2).click();
      await expect(dialog(page2)).toContainText('TV refresh: 2 s → 5 s');
      await dialog(page2).getByRole('button', { name: COPY.save, exact: true }).click();
      await expect(main(page2).getByRole('alert').filter({ hasText: COPY.changed })).toBeVisible();
      await expect(page2.getByText(COPY.saved, { exact: true })).toHaveCount(0);
      await expectFields(page2, { staff: 3000, tv: 2000, linger: 60 });
      expect(await readStored()).toEqual({ staff: 3000, tv: 2000, linger: 60 });
      expect((await auditCount(since)) - before, 'only page 1 wrote a row').toBe(1);
    } finally {
      await page2.close();
      await restoreDefaults();
    }
  });

  test('11 B6 / D-59 amended: a stored linger the page does not show (0) survives a form save: staff 3 → stored 3000/2000/0; the dialog never names the linger', async ({ page }) => {
    skipUnlessLocal();
    await assertDefaults();
    try {
      await writeStored({ staff: 2000, tv: 2000, linger: 0 });
      await openSettings(page);
      await expectFields(page, { staff: 2000, tv: 2000, linger: 0 });
      await input(page, COPY.staff).fill('3');
      await reviewBtn(page).click();
      const d = dialog(page);
      await expect(d).toContainText('Staff refresh: 2 s → 3 s');
      await expect(d).not.toContainText('TV keeps served orders');
      await d.getByRole('button', { name: COPY.save, exact: true }).click();
      await expect(page.getByText(COPY.saved, { exact: true })).toBeVisible();
      expect(await readStored(), 'the form sent the stored linger back (body keeps tvServedLingerS)').toEqual({ staff: 3000, tv: 2000, linger: 0 });
      await expectFields(page, { staff: 3000, tv: 2000, linger: 0 });
    } finally {
      await restoreDefaults();
    }
  });
});

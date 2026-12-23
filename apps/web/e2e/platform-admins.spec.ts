// 12 plan S7 (W-PAGE): the platform admins page `/console/platform-admins`, its table and the Add / Remove / Reset PIN
// dialogs (spec AC-3, AC-4, AC-5, AC-6, AC-9, AC-10, AC-13, AC-14, AC-19, AC-20; ux.md §2–§4, §6; UX-AC-1, 2, 4–15,
// 18, 19; spec Test strategy §7 and §1).
// Kinds (spec Test strategy §7):
// - N (read-only, dev only; owner decision 11, Q-T1): the fixture platform admin …0004 opens the page. Skipped on
//   staging (the owner's real second admin would appear in failure screenshots) and without a service key.
// - N/H (read-only, everywhere): the fixture center admin …0003 gets no nav item and is redirected to /console.
// - L (ephemeral stack only, `test.skip(!isLocalStack())` first): every write. The acting viewer is a throwaway
//   platform admin signed in by the test (1 paced pin-login call per viewer); the fixture platform admin …0004 is
//   never changed and never acts (it appears only as a row the viewer sees). Every admin added, removed, reset or
//   made pending is a +91 90000 5xxxx throwaway; the active set is restored to {…0004} + the viewer after each case
//   and to {…0004} after the file (test-utils/platform-admins.ts `restorePlatformAdmins`).
// Red until S7's code: every page case fails its first page assertion (the page guard "12 platform-admins page not
// built": /console/platform-admins is a 404, no h1 "Platform admins"); the CA case fails its redirect (stays on the
// 404 URL). Copy typed from ux.md §6 (test-utils/platform-admins.ts COPY), never imported. No phone or PIN is printed.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { PHONES, storageFor } from './helpers';
import {
  activeAssignments,
  adminDb,
  assignRole,
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  hasServiceKey,
  pinLoginBudget,
  profileIdByPhone,
  runId,
  throwawayPhone,
  trackUserByPhone,
  type ThrowawayCenter,
} from './test-utils/admin-db';
import { isLocalStack, localSql } from './test-utils/local-sql';
import {
  activePlatformAdmins,
  addButton,
  AUDIT_HREF,
  auditBy,
  auditMark,
  COPY,
  deleteLedgerOnlyUser,
  describedText,
  dialogAlert,
  expectFixtureOnlyBaseline,
  FIXTURE_PA_NAME,
  fillAddStep1,
  FULL_PHONE,
  guardPage,
  h1,
  LOCAL_ONLY,
  ledgerOnlyThrowawayPa,
  main,
  masked,
  mustChangePinOf,
  nav,
  openDialog,
  openPage,
  PAGE,
  paReason,
  restorePlatformAdmins,
  revokeThrowawayPa,
  rowCells,
  rowOf,
  signedInThrowawayPa,
  sinceText,
  srPhone,
  table,
  throwawayPa,
  toast,
  UUID,
  type Viewer,
  watchActions,
} from './test-utils/platform-admins';

const NEEDS_KEY = 'needs a service key (local stack or hosted dev)';
const STAGING = 'staging: the page would show the owner\'s real second admin in failure screenshots (owner decision 11, Q-T1)';

function skipUnlessLocal() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

const navLinkTexts = async (page: Page) => (await nav(page).getByRole('link').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());

/** HTML (server response + live DOM) and RSC payload of the page, for the no-full-phone checks (AC-19, D-27). */
async function pageBodies(page: Page): Promise<{ html: string; rsc: string }> {
  const res = await page.request.get(PAGE);
  const html = (await res.text()) + (await page.content());
  const rsc = await (await page.request.get(PAGE, { headers: { RSC: '1' } })).text();
  return { html, rsc };
}

// =====================================================================================================================
// N (dev only): fixture platform admin …0004 reads the page
// =====================================================================================================================
test.describe('12 platform admins (N): fixture platform admin …0004 (storageState, read-only)', () => {
  test.use({ storageState: storageFor('pa') });

  test('AC-19 / UX-AC-1 / UX-AC-2 / UX-AC-4 / UX-AC-5: title, one h1, count line = service-role count, own row "You" + note and no buttons in the DOM, masked phones only (HTML + RSC), audit link', async ({ page }) => {
    test.skip(process.env.TARGET === 'staging', STAGING);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    await openPage(page);
    const active = await activePlatformAdmins();
    const n = active.length;

    expect(await page.title()).toBe(COPY.title);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(h1(page)).toHaveText(COPY.h1);
    await expect(h1(page)).toHaveAttribute('tabindex', '-1');
    await expect(main(page).getByText(COPY.eyebrow, { exact: true })).toBeVisible();
    await expect(main(page).getByText(COPY.intro, { exact: true })).toBeVisible();
    await expect(main(page).getByText(COPY.count(n), { exact: true }), 'count line = active platform admins (service role)').toBeVisible();
    await expect(main(page).getByText(COPY.onlyYou, { exact: true })).toHaveCount(n === 1 ? 1 : 0);

    // Nav (UX-AC-1): "Platform admins" after "Check-in poster", current.
    const links = await navLinkTexts(page);
    expect(links.indexOf(COPY.nav), 'nav "Platform admins" directly after "Check-in poster"').toBe(links.indexOf('Check-in poster') + 1);
    const navLink = nav(page).getByRole('link', { name: COPY.nav, exact: true });
    await expect(navLink).toHaveAttribute('href', PAGE);
    await expect(navLink).toHaveAttribute('aria-current', 'page');

    // Table (UX-AC-2): caption + headers; one row per active platform admin, oldest first.
    await expect(table(page)).toBeVisible();
    const headers = (await table(page).getByRole('columnheader').allInnerTexts()).map((t) => t.trim());
    expect(headers).toEqual([...COPY.headers]);
    const bodyRows = table(page).locator('tbody tr');
    await expect(bodyRows).toHaveCount(n);
    const names = await bodyRows.evaluateAll((trs) => trs.map((tr) => (tr.querySelector('th, td') as HTMLElement | null)?.innerText ?? ''));
    for (let i = 0; i < n; i++) expect(names[i], `row ${i} is ${active[i]!.name} (created_at order)`).toContain(active[i]!.name);

    // Own row (UX-AC-5): "You", the note, no Reset PIN / Remove for the fixture in the DOM (hidden included).
    const own = rowOf(page, FIXTURE_PA_NAME);
    await expect(own).toContainText(COPY.you);
    await expect(own).toContainText(COPY.ownActions);
    await expect(own.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: COPY.resetFor(FIXTURE_PA_NAME), includeHidden: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: COPY.removeFor(FIXTURE_PA_NAME), includeHidden: true })).toHaveCount(0);

    // Other rows: both actions with their accessible names; masked phone with "phone ending …" (UX-AC-4).
    for (const pa of active) {
      const row = rowOf(page, pa.name);
      await expect(row).toContainText(masked(pa.phone));
      await expect(row).toContainText(srPhone(pa.phone));
      if (pa.name === FIXTURE_PA_NAME) continue;
      await expect(row.getByRole('button', { name: COPY.resetFor(pa.name), exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: COPY.removeFor(pa.name), exact: true })).toBeVisible();
    }

    // No full number anywhere (AC-19, D-27).
    const { html, rsc } = await pageBodies(page);
    for (const [label, body] of [['HTML', html], ['RSC', rsc]] as const) {
      expect(body.match(FULL_PHONE), `${label}: no full phone`).toBeNull();
      for (const pa of active) expect(body.includes(pa.phone.slice(3)), `${label}: no full number of a platform admin`).toBe(false);
    }

    // Footer + audit link (§2a 7–8).
    await expect(main(page).getByText(COPY.footer, { exact: true })).toBeVisible();
    const audit = main(page).getByRole('link', { name: COPY.auditLink, exact: true });
    await expect(audit).toHaveAttribute('href', AUDIT_HREF);
    await audit.click();
    await expect(page).toHaveURL((u) => u.pathname === '/console/audit' && u.searchParams.get('scope') === 'platform');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log', exact: true })).toBeVisible();
  });
});

// =====================================================================================================================
// N/H (everywhere): fixture center admin …0003
// =====================================================================================================================
test.describe('12 platform admins (N/H): fixture center admin …0003 (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-1 / AC-19: no "Platform admins" nav item; /console/platform-admins lands on /console; no platform admin name or phone in the HTML or RSC payload', async ({ page }) => {
    await page.goto('/console');
    await expect(nav(page).getByRole('link', { name: 'Staff', exact: true })).toBeVisible();
    await expect(nav(page).getByText(COPY.nav)).toHaveCount(0);

    await page.goto(PAGE);
    await expect(page, 'redirected to /console before any read (Settings rule)').toHaveURL((u) => u.pathname === '/console');
    await expect(page.getByRole('heading', { level: 1, name: COPY.h1, exact: true })).toHaveCount(0);
    const html = await page.content();
    const rsc = await (await page.request.get(PAGE, { headers: { RSC: '1' } })).text();
    for (const [label, body] of [['HTML', html], ['RSC', rsc]] as const) {
      expect(body.includes(FIXTURE_PA_NAME), `${label}: no platform admin name`).toBe(false);
      expect(body.includes(PHONES.platformAdmin), `${label}: no platform admin phone`).toBe(false);
      expect(body.includes(COPY.count(1).slice(1)), `${label}: no count line`).toBe(false);
    }
  });
});

// =====================================================================================================================
// L: fixture platform admin alone (read-only for …0004; needs the seed's single platform admin)
// =====================================================================================================================
test.describe('12 platform admins (L): only you (fixture …0004, storageState, read-only)', () => {
  test.use({ storageState: storageFor('pa') });

  test('UX-AC-7: the only active platform admin → "1 of 3 platform admins", the note with an aria-hidden icon, not a live region; Add enabled', async ({ page }) => {
    skipUnlessLocal();
    await expectFixtureOnlyBaseline();
    await openPage(page);
    await expect(main(page).getByText(COPY.count(1), { exact: true })).toBeVisible();
    const note = main(page).getByText(COPY.onlyYou, { exact: true });
    await expect(note).toBeVisible();
    const box = note.locator('xpath=ancestor-or-self::*[.//*[@aria-hidden="true"]][1]');
    await expect(box.locator('[aria-hidden="true"]').first(), 'info icon is aria-hidden').toBeAttached();
    const live = await note.evaluate((el) => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        const role = n.getAttribute('role');
        if (n.hasAttribute('aria-live') || role === 'status' || role === 'alert' || role === 'log') return true;
        if (n.tagName === 'MAIN') break;
      }
      return false;
    });
    expect(live, 'the note is not a live region').toBe(false);
    await expect(table(page).locator('tbody tr')).toHaveCount(1);
    await expect(addButton(page)).not.toHaveAttribute('aria-disabled', 'true');
  });
});

// =====================================================================================================================
// L: throwaway viewer V (one paced sign-in; active set during each case = {…0004, V} + the case's own throwaways)
// =====================================================================================================================
test.describe('12 platform admins (L): throwaway platform admin viewer', () => {
  let viewer: Viewer | null = null;
  let center: ThrowawayCenter | null = null;

  test.beforeAll(async ({ browser }) => {
    if (!isLocalStack() || !hasServiceKey()) return;
    // V + V2 (forbidden) + headroom for a worker restart (V3 moved to the access-lost block).
    await pinLoginBudget.prepare(5);
    await expectFixtureOnlyBaseline();
    viewer = await signedInThrowawayPa(browser);
    center = await createThrowawayCenter();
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
    await deactivateThrowawayCenters();
  });

  const v = () => {
    if (!viewer) throw new Error('viewer not signed in (beforeAll)');
    return viewer;
  };
  const vPage = async () => v().context.newPage();

  test('AC-3 / UX-AC-8 / UX-AC-9 / UX-AC-10 / UX-AC-11 / §3e: add a new phone → validation, confirm step, Back, one request on double click, one-time PIN panel, toast, PIN gone from the DOM, row "! Must set PIN" added by the viewer, cap reached', async () => {
    skipUnlessLocal();
    test.setTimeout(90_000);
    const page = await vPage();
    try {
      await openPage(page);
      await expect(main(page).getByText(COPY.count(2), { exact: true })).toBeVisible();
      const posts = watchActions(page);
      const since = await auditMark();

      // Step 1: focus, validation (UX-AC-8).
      await addButton(page).click();
      const d = openDialog(page);
      await expect(d.getByRole('heading', { name: COPY.addTitle, exact: true })).toBeVisible();
      await expect(d).toContainText(COPY.addConsequence);
      await expect(d).toContainText(COPY.nameHelp);
      await expect(d).toContainText(COPY.pinHelp);
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toBeFocused();
      await d.getByLabel(COPY.phoneLabel, { exact: true }).fill('12345');
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill('ab');
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(d.getByRole('alert').filter({ hasText: COPY.fix(3) })).toBeVisible();
      for (const [label, err] of [[COPY.nameLabel, COPY.errName], [COPY.phoneLabel, COPY.errPhone], [COPY.reasonLabel, COPY.errReason]] as const) {
        const field = d.getByLabel(label, { exact: true });
        await expect(field, `${label}: aria-invalid`).toHaveAttribute('aria-invalid', 'true');
        expect(await describedText(field), `${label}: error in aria-describedby`).toContain(err);
      }
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toBeFocused();
      expect(posts, 'nothing sent for invalid step-1 values').toHaveLength(0);

      // Step 2: confirm (UX-AC-9), Back keeps values.
      const name = `E2E Tmp PA New ${runId()}`;
      const phone = throwawayPhone();
      const reason = paReason(`add ${runId()}`);
      const pin = await fillAddStep1(page, { name, local: phone.slice(3), reason });
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      const confirmH = d.getByRole('heading', { name: COPY.confirmTitle(name), exact: true });
      await expect(confirmH).toBeVisible();
      await expect(confirmH).toBeFocused();
      await expect(d).toContainText(masked(phone));
      await expect(d).toContainText(srPhone(phone));
      await expect(d).toContainText(COPY.confirmConsequence);
      await expect(d.getByText(COPY.reasonEcho(reason), { exact: true })).toBeVisible();
      await expect(d.getByRole('button')).toHaveText([COPY.make, COPY.back, COPY.cancel]);
      await d.getByRole('button', { name: COPY.back, exact: true }).click();
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toBeFocused();
      await expect(d.getByLabel(COPY.nameLabel, { exact: true })).toHaveValue(name);
      await expect(d.getByLabel(COPY.phoneLabel, { exact: true })).toHaveValue(phone.slice(3));
      await expect(d.getByLabel(COPY.pinLabel, { exact: true })).toHaveValue(pin);
      await expect(d.getByLabel(COPY.reasonLabel, { exact: true })).toHaveValue(reason);
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(confirmH).toBeVisible();
      expect(posts, 'nothing sent before "Make platform admin"').toHaveLength(0);

      // Submit (double click → one request, UX-AC-11), one-time panel (UX-AC-10).
      await d.getByRole('button', { name: COPY.make, exact: true }).dblclick();
      const panelH = d.getByRole('heading', { name: COPY.successNew(name), exact: true });
      await expect(panelH).toBeVisible();
      await expect(panelH).toBeFocused();
      await expect(d).toContainText(masked(phone));
      await expect(d).toContainText(COPY.handOver);
      await expect(d).toContainText(COPY.successNewNote);
      await expect(d.locator('[aria-hidden="true"]').filter({ hasText: pin.split('').join(' ') })).toHaveCount(1);
      expect(posts, 'exactly one server-action POST (double click included)').toHaveLength(1);
      await d.getByRole('button', { name: COPY.done, exact: true }).click();
      await expect(openDialog(page)).toHaveCount(0);
      await expect(toast(page, COPY.addedToast(name))).toBeVisible();

      // PIN and typed phone gone from the DOM; row; count; cap state with focus on Add (§3e).
      const dom = await page.content();
      expect(dom.includes(pin), 'temporary PIN not in the DOM').toBe(false);
      expect(dom.includes(pin.split('').join(' ')), 'spaced PIN not in the DOM').toBe(false);
      expect(dom.includes(phone.slice(3)), 'typed phone not in the DOM').toBe(false);
      const cells = await rowCells(page, name);
      expect(cells[1]).toContain(masked(phone));
      expect(cells[2]).toContain('Must set PIN');
      expect(cells[4], 'Added by = the viewer').toBe(v().user.name);
      await expect(main(page).getByText(COPY.count(3), { exact: true })).toBeVisible();
      await expect(addButton(page)).toBeFocused();
      await expect(addButton(page)).toHaveAttribute('aria-disabled', 'true');
      expect(await describedText(addButton(page))).toContain(COPY.capReason);

      // Server state (AC-3).
      const userId = await trackUserByPhone(phone);
      expect(userId, 'a profile exists for the new phone').not.toBeNull();
      expect((await activeAssignments(userId!)).map((a) => [a.role, a.center_id])).toEqual([['platform_admin', null]]);
      expect(await mustChangePinOf(userId!)).toBe(true);
      const audit = await auditBy(v().user.id, since);
      expect(audit.map((a) => [a.action, a.actor_role, a.center_id, a.reason, a.object_id])).toEqual([
        ['account.platform_admin_created', 'platform_admin', null, reason, userId],
      ]);
    } finally {
      await page.close();
    }
  });

  test('AC-4 / A-15: adding an existing account (staff throwaway) → heading with the account\'s own name "… They keep their current PIN.", no PIN shown, toast; name, PIN flag and staff role unchanged', async () => {
    skipUnlessLocal();
    test.setTimeout(60_000);
    const s = await createThrowawayUser();
    await assignRole(s.id, 'staff', center!.id);
    const page = await vPage();
    try {
      await openPage(page);
      const since = await auditMark();
      await addButton(page).click();
      const d = openDialog(page);
      const reason = paReason(`existing ${runId()}`);
      await fillAddStep1(page, { name: 'Typed Name Ignored', local: s.local, reason });
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(d.getByRole('heading', { name: COPY.confirmTitle('Typed Name Ignored'), exact: true })).toBeVisible();
      await d.getByRole('button', { name: COPY.make, exact: true }).click();
      const panelH = d.getByRole('heading', { name: COPY.successExisting(s.name), exact: true });
      await expect(panelH).toBeVisible();
      await expect(panelH).toBeFocused();
      await expect(d).toContainText(COPY.successExistingNote);
      await expect(d).not.toContainText(COPY.handOver);
      await d.getByRole('button', { name: COPY.done, exact: true }).click();
      await expect(toast(page, COPY.addedToast(s.name))).toBeVisible();
      const cells = await rowCells(page, s.name);
      expect(cells[2]).toContain('Active');
      await expect(table(page)).not.toContainText('Typed Name Ignored');

      const { data: prof } = await adminDb().from('profiles').select('display_name').eq('id', s.id).single();
      expect(prof?.display_name, 'existing name kept').toBe(s.name);
      expect(await mustChangePinOf(s.id), 'existing PIN kept (no forced change)').toBe(false);
      expect((await activeAssignments(s.id)).map((a) => a.role).sort()).toEqual(['platform_admin', 'staff']);
      const audit = await auditBy(v().user.id, since);
      expect(audit.map((a) => [a.action, a.center_id, a.reason])).toEqual([['role.platform_admin_added', null, reason]]);
    } finally {
      await page.close();
    }
  });

  test('AC-9 / UX-AC-12 / UX-AC-11: Remove → title, masked phone, consequence, Cancel focused; 2-char reason sends nothing; double click → one request, toast, focus on h1, row gone, revoked by the viewer, audited', async () => {
    skipUnlessLocal();
    test.setTimeout(60_000);
    const t = await throwawayPa();
    const page = await vPage();
    try {
      await openPage(page);
      const posts = watchActions(page);
      const since = await auditMark();
      await main(page).getByRole('button', { name: COPY.removeFor(t.name), exact: true }).click();
      const d = page.getByRole('dialog', { name: COPY.removeTitle(t.name), exact: true });
      await expect(d).toBeVisible();
      await expect(d).toContainText(masked(t.phoneE164));
      await expect(d).toContainText(COPY.removeConsequence);
      await expect(d.getByRole('button', { name: COPY.cancel, exact: true })).toBeFocused();

      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill('ab');
      await d.getByRole('button', { name: COPY.remove, exact: true }).click();
      await expect(d.getByText(COPY.errReason, { exact: true })).toBeVisible();
      await expect(d.getByLabel(COPY.reasonLabel, { exact: true })).toBeFocused();
      await page.waitForTimeout(300);
      expect(posts, 'no request for a 2-character reason').toHaveLength(0);

      const reason = paReason(`remove ${runId()}`);
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(reason);
      await d.getByRole('button', { name: COPY.remove, exact: true }).dblclick();
      await expect(toast(page, COPY.removedToast(t.name))).toBeVisible();
      await expect(openDialog(page)).toHaveCount(0);
      await expect(h1(page)).toBeFocused();
      await expect(rowOf(page, t.name)).toHaveCount(0);
      expect(posts, 'exactly one server-action POST').toHaveLength(1);

      const { data: ra } = await adminDb().from('role_assignments').select('revoked_at, revoked_by').eq('id', t.assignmentId).single();
      expect(ra?.revoked_at, 'revoked').not.toBeNull();
      expect(ra?.revoked_by, 'revoked by the viewer').toBe(v().user.id);
      const audit = await auditBy(v().user.id, since);
      expect(audit.map((a) => [a.action, a.center_id, a.reason, a.object_id])).toEqual([['role.platform_admin_removed', null, reason, t.assignmentId]]);
    } finally {
      await page.close();
    }
  });

  test('AC-13 / UX-AC-13 / UX-AC-11: Reset PIN → title, masked phone, consequence, Reason focused; double click → one request; panel "New temporary PIN for …" + "Any lockout is cleared."; Done → focus back on that row\'s Reset PIN; "! Must set PIN"; audited', async () => {
    skipUnlessLocal();
    test.setTimeout(60_000);
    const t = await throwawayPa();
    const page = await vPage();
    try {
      await openPage(page);
      const posts = watchActions(page);
      const since = await auditMark();
      const trigger = main(page).getByRole('button', { name: COPY.resetFor(t.name), exact: true });
      await trigger.click();
      const d = page.getByRole('dialog', { name: COPY.resetTitle(t.name), exact: true });
      await expect(d).toBeVisible();
      await expect(d).toContainText(masked(t.phoneE164));
      await expect(d).toContainText(COPY.resetConsequence);
      await expect(d.getByLabel(COPY.reasonLabel, { exact: true })).toBeFocused();
      const pin = await d.getByLabel(COPY.pinLabel, { exact: true }).inputValue();
      expect(pin).toMatch(/^\d{6}$/);
      const reason = paReason(`reset ${runId()}`);
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(reason);
      await d.getByRole('button', { name: COPY.reset, exact: true }).dblclick();
      const panelH = openDialog(page).getByRole('heading', { name: COPY.resetPanel(t.name), exact: true });
      await expect(panelH).toBeVisible();
      await expect(panelH).toBeFocused();
      await expect(openDialog(page)).toContainText(COPY.lockoutCleared);
      await expect(openDialog(page)).toContainText(masked(t.phoneE164));
      expect(posts, 'exactly one server-action POST').toHaveLength(1);
      await openDialog(page).getByRole('button', { name: COPY.done, exact: true }).click();
      await expect(openDialog(page)).toHaveCount(0);
      await expect(main(page).getByRole('button', { name: COPY.resetFor(t.name), exact: true })).toBeFocused();
      const cells = await rowCells(page, t.name);
      expect(cells[2]).toContain('Must set PIN');
      expect((await page.content()).includes(pin), 'temporary PIN not in the DOM').toBe(false);

      expect(await mustChangePinOf(t.id)).toBe(true);
      const audit = await auditBy(v().user.id, since);
      expect(audit.map((a) => [a.action, a.center_id, a.reason, a.object_id])).toEqual([['account.platform_admin_pin_reset', null, reason, t.id]]);
    } finally {
      await page.close();
    }
  });

  test('UX-AC-14 / AC-6: a third platform admin appears while the Add confirm step is open → "There are already 3 …" alert ("!" aria-hidden) in the dialog with "Reload"; no account for the phone; Reload → 3 of 3', async () => {
    skipUnlessLocal();
    test.setTimeout(60_000);
    const page = await vPage();
    try {
      await openPage(page);
      await addButton(page).click();
      const d = openDialog(page);
      const phone = throwawayPhone();
      await fillAddStep1(page, { name: `E2E Tmp PA Cap ${runId()}`, local: phone.slice(3), reason: paReason('cap') });
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(d.getByRole('button', { name: COPY.make, exact: true })).toBeVisible();
      await throwawayPa();
      await d.getByRole('button', { name: COPY.make, exact: true }).click();
      const alert = dialogAlert(page, COPY.cap);
      await expect(alert).toBeVisible();
      await expect(alert.locator('[aria-hidden="true"]').filter({ hasText: '!' }).first()).toBeAttached();
      await expect(openDialog(page)).toHaveCount(1);
      expect(await profileIdByPhone(phone), 'no account created for the refused phone').toBeNull();
      const reload = d.getByRole('button', { name: COPY.reload, exact: true }).or(d.getByRole('link', { name: COPY.reload, exact: true }));
      await reload.focus();
      await expect(reload).toBeFocused();
      await reload.click();
      await expect(openDialog(page)).toHaveCount(0);
      await expect(main(page).getByText(COPY.count(3), { exact: true })).toBeVisible();
    } finally {
      await page.close();
    }
  });

  test('UX-AC-6 / UX-AC-15: 3 active (one pending) → "3 of 3", Add aria-disabled, focusable, described by the cap reason, pressing opens nothing; pending row "! Must set PIN" with its actions', async () => {
    skipUnlessLocal();
    const w = await throwawayPa({ pending: true });
    const page = await vPage();
    try {
      await openPage(page);
      await expect(main(page).getByText(COPY.count(3), { exact: true })).toBeVisible();
      await expect(main(page).getByText(COPY.capReason, { exact: true })).toBeVisible();
      const add = addButton(page);
      await expect(add).toHaveAttribute('aria-disabled', 'true');
      expect(await describedText(add)).toContain(COPY.capReason);
      await add.focus();
      await expect(add, 'stays in the Tab order').toBeFocused();
      await add.click({ force: true });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      await expect(openDialog(page)).toHaveCount(0);
      const row = rowOf(page, w.name);
      await expect(row).toContainText('Must set PIN');
      await expect(row.locator('[aria-hidden="true"]').filter({ hasText: /^!$/ })).toHaveCount(1);
      await expect(row.getByRole('button', { name: COPY.resetFor(w.name), exact: true })).toBeEnabled();
      await expect(row.getByRole('button', { name: COPY.removeFor(w.name), exact: true })).toBeEnabled();
    } finally {
      await page.close();
    }
  });

  test('UX-AC-14 / AC-5: adding the viewer\'s own phone → "This phone already belongs to a platform admin." alert in the dialog; dialog stays open; nothing added', async () => {
    skipUnlessLocal();
    const page = await vPage();
    try {
      await openPage(page);
      const before = (await activePlatformAdmins()).length;
      await addButton(page).click();
      const d = openDialog(page);
      await fillAddStep1(page, { name: 'Own Phone Test', local: v().user.local, reason: paReason('own phone') });
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      await d.getByRole('button', { name: COPY.make, exact: true }).click();
      await expect(dialogAlert(page, COPY.alreadyPa)).toBeVisible();
      await expect(openDialog(page)).toHaveCount(1);
      expect((await activePlatformAdmins()).length).toBe(before);
    } finally {
      await page.close();
    }
  });

  test('UX-AC-14 / AC-10 not_found: Remove dialog open, the target account is deleted → "{name} is no longer a platform admin. The list has been refreshed." alert; row gone', async () => {
    skipUnlessLocal();
    const t = await ledgerOnlyThrowawayPa();
    const page = await vPage();
    try {
      await openPage(page);
      await main(page).getByRole('button', { name: COPY.removeFor(t.name), exact: true }).click();
      const d = page.getByRole('dialog', { name: COPY.removeTitle(t.name), exact: true });
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(paReason('not found'));
      await deleteLedgerOnlyUser(t.id);
      await d.getByRole('button', { name: COPY.remove, exact: true }).click();
      await expect(dialogAlert(page, COPY.notFound(t.name))).toBeVisible();
      await expect(rowOf(page, t.name)).toHaveCount(0);
    } finally {
      await page.close();
    }
  });

  test('UX-AC-14 / AC-14 not_found: Reset PIN dialog open, the target is removed → the not_found alert; the target\'s PIN flag unchanged; row gone', async () => {
    skipUnlessLocal();
    const t = await throwawayPa();
    const page = await vPage();
    try {
      await openPage(page);
      await main(page).getByRole('button', { name: COPY.resetFor(t.name), exact: true }).click();
      const d = page.getByRole('dialog', { name: COPY.resetTitle(t.name), exact: true });
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(paReason('reset not found'));
      await revokeThrowawayPa(t.assignmentId);
      await d.getByRole('button', { name: COPY.reset, exact: true }).click();
      await expect(dialogAlert(page, COPY.notFound(t.name))).toBeVisible();
      expect(await mustChangePinOf(t.id), 'no reset happened').toBe(false);
      await expect(rowOf(page, t.name)).toHaveCount(0);
    } finally {
      await page.close();
    }
  });

  test('UX-AC-14 / AC-10 already_removed: Remove dialog open, the target is removed meanwhile → info toast "{name} was already removed.", dialog closes, row gone', async () => {
    skipUnlessLocal();
    const t = await throwawayPa();
    const page = await vPage();
    try {
      await openPage(page);
      await main(page).getByRole('button', { name: COPY.removeFor(t.name), exact: true }).click();
      const d = page.getByRole('dialog', { name: COPY.removeTitle(t.name), exact: true });
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(paReason('already removed'));
      await revokeThrowawayPa(t.assignmentId);
      await d.getByRole('button', { name: COPY.remove, exact: true }).click();
      await expect(toast(page, COPY.alreadyRemoved(t.name))).toBeVisible();
      await expect(openDialog(page)).toHaveCount(0);
      await expect(rowOf(page, t.name)).toHaveCount(0);
    } finally {
      await page.close();
    }
  });

  test('UX-AC-14 forbidden: a second throwaway viewer (also center admin) loses platform admin while the Remove dialog is open → forbidden alert with a Tab-reachable "Reload"; the target stays active', async ({ browser }) => {
    skipUnlessLocal();
    test.setTimeout(90_000);
    const t = await throwawayPa();
    const v2 = await signedInThrowawayPa(browser, { centerAdminAt: center!.id });
    const page = await v2.context.newPage();
    try {
      await openPage(page);
      await main(page).getByRole('button', { name: COPY.removeFor(t.name), exact: true }).click();
      const d = page.getByRole('dialog', { name: COPY.removeTitle(t.name), exact: true });
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(paReason('forbidden'));
      await revokeThrowawayPa(v2.user.assignmentId);
      await d.getByRole('button', { name: COPY.remove, exact: true }).click();
      await expect(dialogAlert(page, COPY.forbidden)).toBeVisible();
      const reload = d.getByRole('button', { name: COPY.reload, exact: true });
      await reload.focus();
      await expect(reload).toBeFocused();
      expect((await activeAssignments(t.id)).map((a) => a.role)).toEqual(['platform_admin']);
    } finally {
      await v2.context.close();
    }
  });

  test('UX-AC-18: offline → Add aria-disabled with "Connect to the internet to make changes.", row actions disabled, an open confirm step keeps its values with "Make platform admin" disabled; online → all enabled without reload', async () => {
    skipUnlessLocal();
    const context: BrowserContext = v().context;
    const page = await vPage();
    try {
      await openPage(page);
      await addButton(page).click();
      const d = openDialog(page);
      const name = `E2E Tmp PA Offline ${runId()}`;
      await fillAddStep1(page, { name, local: throwawayPhone().slice(3), reason: paReason('offline') });
      await d.getByRole('button', { name: COPY.continue, exact: true }).click();
      const make = d.getByRole('button', { name: COPY.make, exact: true });
      await context.setOffline(true);
      await expect(make).toBeDisabled();
      await expect(d.getByRole('heading', { name: COPY.confirmTitle(name), exact: true })).toBeVisible();
      await context.setOffline(false);
      await expect(make).toBeEnabled();
      await d.getByRole('button', { name: COPY.cancel, exact: true }).click();
      await expect(openDialog(page)).toHaveCount(0);

      await context.setOffline(true);
      await expect(addButton(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(main(page).getByText(COPY.offlineReason, { exact: true })).toBeVisible();
      expect(await describedText(addButton(page))).toContain(COPY.offlineReason);
      await expect(main(page).getByRole('button', { name: COPY.resetFor(FIXTURE_PA_NAME), exact: true })).toBeDisabled();
      await expect(main(page).getByRole('button', { name: COPY.removeFor(FIXTURE_PA_NAME), exact: true })).toBeDisabled();
      await context.setOffline(false);
      await expect(addButton(page)).not.toHaveAttribute('aria-disabled', 'true');
      await expect(main(page).getByText(COPY.offlineReason, { exact: true })).toHaveCount(0);
      await expect(main(page).getByRole('button', { name: COPY.resetFor(FIXTURE_PA_NAME), exact: true })).toBeEnabled();
      await expect(main(page).getByRole('button', { name: COPY.removeFor(FIXTURE_PA_NAME), exact: true })).toBeEnabled();
    } finally {
      await context.setOffline(false);
      await page.close();
    }
  });

  test('§2c read error: the pending-PIN read fails → h1 + intro, alert "! We couldn\'t load the platform admins." ("!" aria-hidden) + "Try again" link; no Add button, no table', async () => {
    skipUnlessLocal();
    const page = await vPage();
    try {
      localSql('revoke select (user_id, must_change_pin) on public.auth_pins from authenticated');
      await page.goto(PAGE);
      await guardPage(page);
      await expect(main(page).getByText(COPY.intro, { exact: true })).toBeVisible();
      const alert = main(page).getByRole('alert').filter({ hasText: COPY.readError });
      await expect(alert).toBeVisible();
      await expect(alert.locator('[aria-hidden="true"]').filter({ hasText: '!' }).first()).toBeAttached();
      await expect(alert.getByRole('link', { name: COPY.tryAgain, exact: true })).toHaveAttribute('href', PAGE);
      await expect(addButton(page)).toHaveCount(0);
      await expect(main(page).getByRole('table')).toHaveCount(0);
    } finally {
      localSql('grant select (user_id, must_change_pin) on public.auth_pins to authenticated');
      await page.close();
    }
  });

  test('§2a 6: "Since" in Asia/Kolkata; "Added by" = "Initial setup" for a row without an adder, "A former platform admin" when the adder\'s name is not readable; own row "You" + note, no buttons', async () => {
    skipUnlessLocal();
    const gone = await createThrowawayUser(); // no role: its profile is not visible to the viewer
    const t = await throwawayPa({ createdBy: gone.id });
    const page = await vPage();
    try {
      await openPage(page);
      const byUser = new Map((await activePlatformAdmins()).map((p) => [p.userId, p]));
      const own = await rowCells(page, v().user.name);
      expect(own[0]).toContain(COPY.you);
      expect(own[3]).toBe(sinceText(byUser.get(v().user.id)!.createdAt));
      expect(own[4]).toBe(COPY.initialSetup);
      expect(own[5]).toBe(COPY.ownActions);
      await expect(rowOf(page, v().user.name).getByRole('button')).toHaveCount(0);
      const other = await rowCells(page, t.name);
      expect(other[3]).toBe(sinceText(byUser.get(t.id)!.createdAt));
      expect(other[4]).toBe(COPY.former);
      expect(other[0]).not.toContain(COPY.you);
    } finally {
      await page.close();
    }
  });

  test('AC-20: after add / remove / reset in this file, the Platform scope of the audit log (category role) shows the four labels; no phone, id or raw JSON', async () => {
    skipUnlessLocal();
    const page = await vPage();
    try {
      await openPage(page);
      await main(page).getByRole('link', { name: COPY.auditLink, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Audit log', exact: true })).toBeVisible();
      const text = await main(page).innerText();
      for (const label of COPY.auditLabels) expect(text, `audit shows "${label}" (written by the earlier cases of this file)`).toContain(label);
      expect(text.match(FULL_PHONE), 'no full phone').toBeNull();
      expect(text.match(UUID), 'no id').toBeNull();
      expect(text.includes('{"'), 'no raw JSON').toBe(false);
      expect(text.includes('platform_admin'), 'no raw role or action name').toBe(false);
    } finally {
      await page.close();
    }
  });
});

// =====================================================================================================================
// L: access lost (UX-AC-19). Own block, 2-admin setup: V3 must open Add, which is aria-disabled at the cap (UX-AC-6),
// so V3 opens its dialog while {…0004, V3} = 2 are active; only then does the viewer V4 sign in (3 active) and remove
// V3 through the page (2 again), so V3's submit meets neither the client nor the server cap, only its lost role.
// Baseline {…0004} before (expectFixtureOnlyBaseline) and after (restorePlatformAdmins).
// =====================================================================================================================
test.describe('12 platform admins (L): access lost (2-admin setup)', () => {
  test.beforeAll(async () => {
    if (!isLocalStack() || !hasServiceKey()) return;
    // V3 + V4 + headroom for a worker restart.
    await pinLoginBudget.prepare(3);
    await expectFixtureOnlyBaseline();
  });

  test.afterAll(async () => {
    if (!isLocalStack() || !hasServiceKey()) return;
    await restorePlatformAdmins();
    await deleteThrowawayUsers();
  });

  test('UX-AC-19: a throwaway platform admin (no other role) is removed by the viewer while its page is open → its next submit lands on sign-in with "Your access changed. Please sign in again."; nothing added', async ({ browser }) => {
    skipUnlessLocal();
    test.setTimeout(90_000);
    const v3 = await signedInThrowawayPa(browser);
    const p3 = await v3.context.newPage();
    let v4: Viewer | null = null;
    try {
      await openPage(p3);
      await expect(main(p3).getByText(COPY.count(2), { exact: true }), '2-admin setup: …0004 + V3').toBeVisible();
      await expect(addButton(p3)).not.toHaveAttribute('aria-disabled', 'true');
      await addButton(p3).click();
      const phone = throwawayPhone();
      await fillAddStep1(p3, { name: `E2E Tmp PA Lost ${runId()}`, local: phone.slice(3), reason: paReason('access lost') });
      await openDialog(p3).getByRole('button', { name: COPY.continue, exact: true }).click();
      await expect(openDialog(p3).getByRole('button', { name: COPY.make, exact: true })).toBeVisible();

      // The viewer V4 removes V3 through the page.
      v4 = await signedInThrowawayPa(browser);
      const page = await v4.context.newPage();
      await openPage(page);
      await main(page).getByRole('button', { name: COPY.removeFor(v3.user.name), exact: true }).click();
      const d = page.getByRole('dialog', { name: COPY.removeTitle(v3.user.name), exact: true });
      await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(paReason('remove v3'));
      await d.getByRole('button', { name: COPY.remove, exact: true }).click();
      await expect(toast(page, COPY.removedToast(v3.user.name))).toBeVisible();
      expect((await activeAssignments(v3.user.id)).map((a) => a.role), 'V3 holds no role').toEqual([]);

      await openDialog(p3).getByRole('button', { name: COPY.make, exact: true }).click();
      await expect(p3).toHaveURL((u) => u.pathname === '/login');
      await expect(p3.getByRole('status').filter({ hasText: COPY.accessChanged })).toBeVisible();
      await expect(p3.getByText(FIXTURE_PA_NAME)).toHaveCount(0);
      expect(await profileIdByPhone(phone), 'nothing added by the removed admin').toBeNull();
    } finally {
      await v4?.context.close();
      await v3.context.close();
    }
  });
});

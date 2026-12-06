// 03 step A11 — Members roster and Add member (UX-AC-2..7; spec UX §2, §4, §11, §12; AC map rows UX-2, 3, 4–7;
// D-27 masking, D-30 explicit center, D-38/D-41/D-42).
// Read-only cases: fixture CA …0003 ("E2E Admin" at E2E Center) via auth.setup's storageState (0 pin-login calls).
// Write cases: fixture PA …0004 via storageState with wp_active_center set to a throwaway center e2e-tmp-<runId>-<n>
// (memberships never go to fixture centers; only the stored refusal of UX-AC-7 touches E2E Center, and it writes
// nothing). Every account that gets a membership is a member-pool account (+91 90000 6xxxx–9xxxx, "E2E Tmp Member …")
// and is never deleted (D-38); no fixture wallet is written. One paced pin-login call (UX-AC-6 old PIN).
// Every case that needs DB checks or throwaway data needs the service key (local and hosted dev only); without it
// (staging) those cases skip. Not @smoke: writes data.
// Red at the test commit: /console/members is a 404 (no page), so every case fails on its first roster expectation.
import { expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import { STORAGE } from './global-setup';
import { formAlert, PHONES, signInPaced, storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureCenterId,
  fixtureUserId,
  freshPoolPhone,
  hasServiceKey,
  memberWriteCounts,
  membershipsOf,
  mustChangePin,
  pinLoginBudget,
  profileIdByPhone,
  runId,
  type ThrowawayCenter,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for pool members, throwaway centers and DB checks (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const CENTER = 'E2E Center';
const FULL_PHONE = /90000\s?\d{5}/;
const SPACED_PIN = /\b\d \d \d \d \d \d\b/;
const SHORT_HINT = 'Type at least 2 letters or 4 digits.';
const CONSENT_LABEL = 'I gave this person the Wellness Pass privacy notice, and they agreed to be added.';
const CONSENT_ERROR = 'Confirm that you gave the privacy notice.';
const APP_LINE = 'They sign in on the Wellness Pass Android app.';
const EXISTING = 'Existing Wellness Pass account, they keep their current PIN.';
const WEAK_PIN = 'Choose a less obvious PIN.';
const REJECTED = 'This console is for center admins.';
const emptyCopy = (center: string) => `No members at ${center} yet. Add a member, then record their subscription.`;
const noResultsCopy = (q: string) => `No members match “${q}”. Check the spelling, or search by the last 4 digits of their phone.`;

// ---------- names ----------

let seq = 0;
/** `E2E Tmp Member <runId> typed <n>`: a name typed into the Add dialog. */
function typedName(): string {
  seq += 1;
  return `E2E Tmp Member ${runId()} typed ${Math.floor(Math.random() * 9000) + 1000}${seq}`;
}

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.getByRole('dialog');
const row = (page: Page, name: string) => main(page).getByRole('row').filter({ hasText: name });
const addMemberButton = (page: Page) => main(page).getByRole('button', { name: '+ Add member' });
const searchBox = (page: Page) => main(page).getByRole('search').getByLabel('Search members');
const searchButton = (page: Page) => main(page).getByRole('search').getByRole('button', { name: 'Search', exact: true });

/** Replaces wp_active_center (path /console, as the app writes it); the PA is eligible for every active center. */
async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

/** Members page of the active center: h1, eyebrow and "+ Add member" (spec UX §2). */
async function openMembers(page: Page, centerName: string, query = '') {
  const res = await page.goto(`/console/members${query}`);
  expect(res?.status(), '/console/members status').toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Members', exact: true })).toBeVisible();
  await expect(main(page)).toContainText(centerName.toUpperCase());
  await expect(addMemberButton(page)).toBeVisible();
  return res!;
}

/** Records every request (any method) until stop(): the short-query hint must send none. */
function watchRequests(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/** Records every non-GET/HEAD request (server actions are POSTs) until stop(). */
function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/** Opens "+ Add member", fills name and phone (local 10 digits), keeps the suggested PIN. Returns the PIN. */
async function fillAddMember(page: Page, centerName: string, name: string, local: string): Promise<string> {
  await addMemberButton(page).click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: `Add member at ${centerName}` })).toBeVisible();
  await d.getByLabel('Full name').fill(name);
  await d.getByLabel('Phone').fill(local);
  const pin = d.getByLabel('Temporary PIN');
  await expect(pin, 'temporary PIN prefilled by suggestPin()').toHaveValue(/^\d{6}$/);
  return pin.inputValue();
}

const consentBox = (page: Page) => dialog(page).getByRole('checkbox', { name: CONSENT_LABEL });

/** HTML (server response + live DOM) and RSC payload of a roster URL hold no full phone (D-27). */
async function expectNoFullPhone(page: Page, path: string, res: Awaited<ReturnType<Page['goto']>>) {
  const html = (await res!.text()) + (await page.content());
  expect(html.match(FULL_PHONE), `${path}: HTML holds no full phone`).toBeNull();
  const rsc = await page.request.get(path, { headers: { RSC: '1' } });
  expect((await rsc.text()).match(FULL_PHONE), `${path}: RSC payload holds no full phone`).toBeNull();
}

// ======================= read-only: fixture center admin …0003 at E2E Center =======================

test.describe('Members roster: center admin …0003 at E2E Center (storageState, read-only)', () => {
  test.use({ storageState: storageFor('ca') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-2 roster only own center, masked, no full phone in HTML/RSC', async ({ page }) => {
    // A pool member at a throwaway center must not be listed here (needs the key; without it the fixture part runs).
    let elsewhere: string | null = null;
    if (hasServiceKey()) {
      const other = await createThrowawayCenter();
      const pool = await createPoolMember();
      await attachPoolMember({ user: pool, center: other, actorId: await fixtureUserId(PHONES.platformAdmin) });
      elsewhere = pool.name;
    }

    const res = await openMembers(page, CENTER);
    await expect(page.getByRole('table', { name: `Members at ${CENTER}` })).toBeAttached();
    const member = row(page, 'E2E Member');
    await expect(member, '…0001 listed once').toHaveCount(1);
    await expect(member).toContainText('+91 •••••• 0001');
    await expect(member).toContainText(/●\s*Active/);
    const balance = member.getByRole('cell').nth(2);
    await expect(balance, 'E2E Center balance (10), never the E2E Center B one (5)').toContainText(/^\s*10(?!\d)/);
    await expect(balance).not.toContainText(/^\s*5(?!\d)/);
    await expect(row(page, 'E2E Staff'), '…0002 has a membership at E2E Center (3 credits)').toHaveCount(1);
    await expect(row(page, 'E2E Staff')).toContainText('+91 •••••• 0002');
    await expect(main(page)).not.toContainText('E2E Center B');
    if (elsewhere) await expect(main(page).getByText(elsewhere), 'member of another center absent').toHaveCount(0);
    await expectNoFullPhone(page, '/console/members', res);
  });

  // UX-AC-3 is split into one test per search query, one for the short queries and one for the no-results/empty cards
  // (owner-approved #36, 6 Dec; issue #50: the single test hit the 30 s timeout on hosted dev). Assertions unchanged.
  // name, suffix and full +91 number: …0001 shown masked, …0002 not
  for (const q of ['E2E Mem', '0001', '+91 90000 00001']) {
    test(`UX-AC-3 search "${q}" finds …0001 masked, not …0002`, async ({ page }) => {
      await openMembers(page, CENTER);
      await searchBox(page).fill(q);
      await searchButton(page).click();
      await expect(page).toHaveURL((u) => new URL(u).searchParams.get('q') === q);
      await expect(row(page, 'E2E Member'), `"${q}" finds …0001`).toHaveCount(1);
      await expect(row(page, 'E2E Member')).toContainText('+91 •••••• 0001');
      await expect(row(page, 'E2E Staff'), `"${q}" does not list …0002`).toHaveCount(0);
      await expect(main(page).getByRole('button', { name: 'Clear search' })).toBeVisible();
      const path = `/console/members?q=${encodeURIComponent(q)}`;
      const res = await page.goto(path);
      await expect(row(page, 'E2E Member')).toHaveCount(1);
      await expectNoFullPhone(page, path, res);
    });
  }

  test('UX-AC-3 short query → 0 requests, inline hint, URL unchanged', async ({ page }) => {
    // short queries: inline hint, no request at all, URL unchanged
    for (const q of ['E', '123']) {
      await openMembers(page, CENTER);
      await page.waitForLoadState('networkidle');
      const before = page.url();
      const watch = watchRequests(page);
      try {
        await searchBox(page).fill(q);
        await searchButton(page).click();
        await expect(main(page).getByText(SHORT_HINT, { exact: true }), `"${q}" hint`).toBeVisible();
        await page.waitForTimeout(500);
        expect(watch.seen, `"${q}": no request sent`).toEqual([]);
      } finally {
        watch.stop();
      }
      expect(page.url(), `"${q}": URL unchanged`).toBe(before);
    }
  });

  test('UX-AC-3 no-results card with Clear search; empty and no-results cards at a throwaway center', async ({ page, context }) => {
    // no-results card with Clear search
    const q = 'zz E2E nobody';
    await openMembers(page, CENTER, `?q=${encodeURIComponent(q)}`);
    await expect(main(page).getByText(noResultsCopy(q), { exact: true })).toBeVisible();
    await main(page).getByRole('button', { name: 'Clear search' }).click();
    await expect(page).toHaveURL((u) => !new URL(u).searchParams.has('q'));
    await expect(row(page, 'E2E Member')).toHaveCount(1);

    // empty card at a throwaway center (PA view of a fresh center; needs the key)
    if (!hasServiceKey()) return;
    const empty = await createThrowawayCenter();
    const paContext = await context.browser()!.newContext({ storageState: storageFor('pa') });
    try {
      await setActiveCenterCookie(paContext, empty.id);
      const pa = await paContext.newPage();
      await openMembers(pa, empty.name);
      await expect(main(pa).getByText(emptyCopy(empty.name), { exact: true })).toBeVisible();
      await expect(main(pa).getByRole('row').filter({ hasText: 'E2E Member' })).toHaveCount(0);
      // no-results at the throwaway center too (one pool member there, query does not match)
      const pool = await createPoolMember();
      await attachPoolMember({ user: pool, center: empty, actorId: await fixtureUserId(PHONES.platformAdmin) });
      await openMembers(pa, empty.name, `?q=${encodeURIComponent(q)}`);
      await expect(main(pa).getByText(noResultsCopy(q), { exact: true })).toBeVisible();
      await expect(main(pa).getByText(emptyCopy(empty.name), { exact: true })).toHaveCount(0);
    } finally {
      await paContext.close();
    }
  });

  test('UX-AC-7 …0001 → already_member + Open member, 0 rows', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const centerId = await fixtureCenterId('e2e-center');
    const memberId = await fixtureUserId(PHONES.member);
    const existing = (await membershipsOf(memberId)).find((m) => m.center_id === centerId);
    expect(existing, '…0001 is a member at E2E Center (seed)').toBeDefined();
    const before = await memberWriteCounts();
    const membershipsBefore = (await membershipsOf(memberId)).map((m) => m.id).sort();

    await openMembers(page, CENTER);
    await fillAddMember(page, CENTER, typedName(), PHONES.member);
    const d = dialog(page);
    await consentBox(page).check();
    await d.getByRole('button', { name: 'Add member', exact: true }).click();
    await expect(d.getByText(`This phone already belongs to a member at ${CENTER}.`)).toBeVisible();
    const open = d.getByRole('link', { name: 'Open member' });
    await expect(open).toBeVisible();
    await expect(open).toHaveAttribute('href', `/console/members/${existing!.id}`);

    expect(await memberWriteCounts(), 'no membership, ledger or audit row written').toEqual(before);
    expect((await membershipsOf(memberId)).map((m) => m.id).sort(), '…0001 memberships unchanged').toEqual(membershipsBefore);
  });
});

// ======================= writes: fixture platform admin …0004 at a throwaway center =======================

test.describe('Add member: platform admin …0004 at a throwaway center (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  let center: ThrowawayCenter;

  test.beforeAll(async () => {
    // UX-AC-6: the existing account signs in once with its old PIN.
    await pinLoginBudget.prepare(1);
  });

  test.beforeEach(async ({ context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    center = await createThrowawayCenter();
    await setActiveCenterCookie(context, center.id);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-4 consent unchecked → 0 requests, focus, aria-describedby', async ({ page }) => {
    const phone = await freshPoolPhone();
    const name = typedName();
    await openMembers(page, center.name);
    await fillAddMember(page, center.name, name, phone.slice(3));
    const d = dialog(page);
    const box = consentBox(page);
    await expect(box, 'consent unchecked by default').not.toBeChecked();
    const submit = d.getByRole('button', { name: 'Add member', exact: true });
    await expect(submit, 'submit enabled while unchecked').toBeEnabled();

    const watch = watchMutations(page);
    try {
      await submit.click();
      await expect(d.getByText(CONSENT_ERROR)).toBeVisible();
      await expect(d).toContainText(`! ${CONSENT_ERROR}`);
      await expect(box).toHaveAccessibleDescription(new RegExp(CONSENT_ERROR.replace(/\./g, '\\.')));
      await expect(box).toBeFocused();
      await page.waitForTimeout(500);
      expect(watch.seen, 'nothing sent while unchecked').toEqual([]);
    } finally {
      watch.stop();
    }
    expect(await profileIdByPhone(phone), 'no account created').toBeNull();

    // checked and submitted → one membership with consent time + actor (D-42)
    await box.check();
    await submit.click();
    await expect(d.getByRole('heading', { name: `${name} can now sign in.` })).toBeVisible();
    const userId = await profileIdByPhone(phone);
    expect(userId, 'account created').not.toBeNull();
    const ms = await membershipsOf(userId!);
    expect(ms.map((m) => [m.center_id, m.display_name])).toEqual([[center.id, name]]);
    expect(ms[0]!.consent_confirmed_by).toBe(await fixtureUserId(PHONES.platformAdmin));
    expect(Date.parse(ms[0]!.consent_confirmed_at)).toBeGreaterThan(Date.now() - 10 * 60_000);
    expect(ms[0]!.consent_notice_version).toBe('r1-draft');
  });

  test('UX-AC-5 new member panel, PIN gone after Done', async ({ page }) => {
    const phone = await freshPoolPhone();
    const name = typedName();
    await openMembers(page, center.name);
    const pin = await fillAddMember(page, center.name, name, phone.slice(3));
    const spaced = pin.split('').join(' ');
    const d = dialog(page);
    await consentBox(page).check();
    await d.getByRole('button', { name: 'Add member', exact: true }).click();

    await expect(d.getByRole('heading', { name: `${name} can now sign in.` })).toBeVisible();
    await expect(d).toContainText(spaced);
    await expect(d).toContainText(APP_LINE);
    await expect(d).toContainText(`+91 •••••• ${phone.slice(-4)}`);
    await expect(d.getByRole('button', { name: 'Done' })).toBeVisible();
    await expect(d.getByRole('link', { name: 'Open member' }).or(d.getByRole('button', { name: 'Open member' }))).toBeVisible();
    await d.getByRole('button', { name: 'Done' }).click();
    await expect(d).toHaveCount(0);

    await expect(page.getByText(`${name} added at ${center.name}.`, { exact: true })).toBeVisible();
    await expect(row(page, name), 'new row listed').toHaveCount(1);
    await expect(row(page, name)).toContainText(`+91 •••••• ${phone.slice(-4)}`);
    for (const when of ['after Done', 'after reload']) {
      if (when === 'after reload') await page.reload();
      await expect(row(page, name)).toHaveCount(1);
      const html = await page.content();
      expect(html.includes(pin), `${when}: PIN not in the DOM`).toBe(false);
      expect(html.includes(spaced), `${when}: spaced PIN not in the DOM`).toBe(false);
      expect(html.includes(APP_LINE), `${when}: the panel does not come back`).toBe(false);
    }
    const userId = await profileIdByPhone(phone);
    expect(userId).not.toBeNull();
    expect(await mustChangePin(userId!), 'temporary PIN pending').toBe(true);
  });

  test('UX-AC-6 existing account panel, old PIN signs in', async ({ page, browser }) => {
    const elsewhere = await createThrowawayCenter();
    const paId = await fixtureUserId(PHONES.platformAdmin);
    // (a) pool staff at this center, (b) pool member of another throwaway center
    const staff = await createPoolMember({ role: 'staff', centerId: center.id });
    const member = await createPoolMember();
    await attachPoolMember({ user: member, center: elsewhere, actorId: paId, displayName: `${member.name} there` });

    for (const existing of [staff, member]) {
      const name = typedName();
      await openMembers(page, center.name);
      const typedPin = await fillAddMember(page, center.name, name, existing.local);
      const d = dialog(page);
      await consentBox(page).check();
      await d.getByRole('button', { name: 'Add member', exact: true }).click();
      await expect(d.getByRole('heading', { name: EXISTING })).toBeVisible();
      await expect(d).toContainText(`${name} is now a member at ${center.name}.`);
      await expect(d).not.toContainText(typedPin);
      expect((await d.textContent()) ?? '', 'no spaced PIN in the panel').not.toMatch(SPACED_PIN);
      await expect(d).not.toContainText('can now sign in');
      // the account's other names: nowhere on the page
      for (const text of [existing.name, `${member.name} there`]) {
        await expect(page.locator('body'), `"${text}" not shown`).not.toContainText(text);
      }
      // the other center's name: not in the dialog or the page content (owner change #13: the 02 shell's
      // active-center picker lists every active center for a platform admin, so it is excluded)
      for (const region of [d, main(page)]) {
        await expect(region, `"${elsewhere.name}" not shown`).not.toContainText(elsewhere.name);
      }
      await d.getByRole('button', { name: 'Done' }).click();
      await expect(d).toHaveCount(0);
      await expect(page.getByText(`${name} added at ${center.name}. They keep their current PIN.`, { exact: true })).toBeVisible();
      await expect(row(page, name), 'listed under the typed name (per-membership name)').toHaveCount(1);
      expect(await mustChangePin(existing.id), 'PIN unchanged, nothing pending').toBe(false);
      const here = (await membershipsOf(existing.id)).filter((m) => m.center_id === center.id);
      expect(here.map((m) => m.display_name)).toEqual([name]);
    }

    // the old PIN still signs in (1 paced call): correct PIN for a member-only account → console rejection
    const context = await browser.newContext({ storageState: STORAGE });
    try {
      const other = await context.newPage();
      const outcome = await signInPaced(other, member.local, pinLoginBudget);
      expect(outcome).toBe('alert');
      await expect(formAlert(other)).toHaveText(REJECTED);
      await expect(other.getByText('Set a new PIN')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('UX-AC-6 123456 → weak_pin, nothing written', async ({ page }) => {
    const elsewhere = await createThrowawayCenter();
    const member = await createPoolMember();
    await attachPoolMember({ user: member, center: elsewhere, actorId: await fixtureUserId(PHONES.platformAdmin) });
    const before = await memberWriteCounts();

    await openMembers(page, center.name);
    await fillAddMember(page, center.name, typedName(), member.local);
    const d = dialog(page);
    const pin = d.getByLabel('Temporary PIN');
    await pin.fill('123456');
    await consentBox(page).check();
    await d.getByRole('button', { name: 'Add member', exact: true }).click();
    await expect(d.getByText(WEAK_PIN, { exact: true })).toBeVisible();
    await expect(pin).toHaveAccessibleDescription(new RegExp(WEAK_PIN.replace(/\./g, '\\.')));
    await expect(pin, 'field kept for editing').toHaveValue('123456');

    expect(await memberWriteCounts(), 'nothing written').toEqual(before);
    expect((await membershipsOf(member.id)).filter((m) => m.center_id === center.id)).toEqual([]);
    expect(await mustChangePin(member.id)).toBe(false);
  });
});

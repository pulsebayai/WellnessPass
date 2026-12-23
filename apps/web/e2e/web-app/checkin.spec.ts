// 14 pw-web S12 (single, I-5): check-in by link on the web app. Maestro `checkin`, `checkin-ice`, `checkin-refusals`,
// `checkin-recovery` on web (spec T7) plus the web rules:
//   - UX-AC-W11 (ux §1): signed out, `/checkin/<slug>` shows Sign in in place with "Sign in to check in."; after
//     sign-in the same route shows Confirm (no redirect, no ?next);
//   - page title (ux §0.9, spec §3.12 R11, S9 rule): "Sign in · Wellness Pass" while signed out (SignInScreen owns it),
//     "Check in · Wellness Pass" on Confirm and Order only while signed in, "Your visit · Wellness Pass" after;
//   - no camera on web (ux §1, UX-AC-W13): no "Scan again" / "Not this center? Scan again" anywhere in the flow;
//     blocked screens keep "Back to home" as the only button;
//   - request body (spec P-8 DEFAULT, D-48): web sends every key explicitly and **no `scanToSubmitMs`**;
//   - recovery (spec T7): `page.route` lets the first POST reach the server, then aborts its response; Try again
//     carries the **same** `idempotencyKey` (byte-equal body) and exactly one visit and one debit exist (admin-db);
//   - UX-AC-W9: back from the visit status never shows Order (nor Confirm) and forward never resubmits;
//   - UX-AC-W2 (@desktop) keyboard check-in: Tab reaches Continue, Enter opens Order, each choice group is one Tab stop
//     (roving tabindex: exactly one radio with tabindex 0), arrow keys move **and** select (wrapping), Tab leaves the
//     group, Shift+Tab returns to the selected radio, Enter on Place order places it (ux §0.3, webRadioProps, S6);
//   - arrow keys on every project (focus set by script, so WebKit's Tab setting does not matter) on the ice group;
//   - R12 (spec §3.12, S12 files): the "✓" of a chosen tile (ChoiceTile) and the blocked-screen "i" (CheckInBlocked)
//     are under aria-hidden="true";
//   - AC-3 browser proof: the member-checkin POST carries the web-app Origin and its answer the ACAO header.
// Data (spec T9): fresh member-pool accounts (+91 90000 6xxxx–9xxxx, never deleted) at throwaway centres
// e2e-tmp-<runId>-<n>; the ice case uses `e2e-center-ice` with a pool member on the local stack only (as Maestro
// `checkin-ice`; 10 O-6). Never a fixture wallet. Service key only; skipped elsewhere. pin-login paced per IP.
// Red at the test commit: title "Check in · Wellness Pass" missing on Confirm/Order, "Not this center? Scan again" /
// "Scan again" rendered on web, `scanToSubmitMs` in the body, arrow keys do nothing (all radios tabindex 0), the "✓"
// and blocked "i" exposed (CheckInBlocked, ConfirmCenterScreen, OrderScreen, ChoiceTile not yet in R12).
import type { Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import {
  createThrowawayCenter,
  deactivateThrowawayCenters,
  fixtureUserId,
  hasServiceKey,
  pinLoginBudget,
  setCenterActive,
  setPoolMembershipStatus,
} from '../test-utils/admin-db';
import { freshCheckInMember } from '../test-utils/checkin';
import { CHECKIN_INFO, PHONES, RING, SIGN_IN_TITLE, focusRing, installFlashProbe, phoneInput, seenSince, signInInfo } from './test-utils/signin';
import { TITLES, glyphProbe } from './test-utils/member';
import {
  CHECK_IN_AT,
  INACTIVE_BODY,
  INACTIVE_H1,
  NOT_YOURS_BODY,
  NOT_YOURS_H1,
  NO_ANSWER,
  NO_CREDITS_H1,
  ORDER_H1,
  PAUSED_BODY,
  PAUSED_H1,
  PLACED,
  WEB_CHECKIN_KEYS,
  focused,
  groupTabIndexes,
  iceCenterMember,
  isCheckinPost,
  isLocalStack,
  ordersOf,
  poolMemberWithoutCredits,
  radio,
  recordPosts,
  signInPool,
  tabUntil,
  visitsAt,
  walletOf,
  webCheckinCenter,
  type SentPost,
} from './test-utils/checkin';

const NEEDS_KEY = 'needs a service key for pool check-ins (local stack and hosted dev only)';
const GROUPS = ['Tea flavor', 'Tea temperature', 'Shake'] as const;

/** No camera on web: neither Scan again control anywhere on the page. */
async function expectNoScanAgain(page: Page, where: string): Promise<void> {
  await expect.soft(page.getByText(/Scan again/), `${where}: no "Scan again" on web (ux §1)`).toHaveCount(0);
  await expect.soft(page.getByRole('button', { name: /Scan again/ }), `${where}: no Scan again button`).toHaveCount(0);
}

/** The web body: exactly the D-48 keys, no scanToSubmitMs (P-8). */
function expectWebBody(sent: SentPost, slug: string): void {
  expect.soft(Object.keys(sent.body).sort(), 'member-checkin body keys on web: every key explicit, no scanToSubmitMs (P-8)').toEqual(WEB_CHECKIN_KEYS);
  expect.soft(sent.body, 'no scanToSubmitMs on web').not.toHaveProperty('scanToSubmitMs');
  expect(sent.body.centerSlug, 'the route slug').toBe(slug);
  expect(typeof sent.body.idempotencyKey === 'string' && /^[0-9a-f-]{36}$/i.test(sent.body.idempotencyKey as string), 'a UUID key').toBe(true);
}

/** AC-3 browser proof: the POST carried the web-app origin and its answer allowed it. */
function expectCors(sent: SentPost, page: Page): void {
  const origin = new URL(page.url()).origin;
  expect(sent.origin, 'Origin = the web-app origin').toBe(origin);
  // Local/CI: WEB_APP_ORIGINS is empty and the local gateway answers `*` itself (D-71); hosted: the exact origin.
  if (isLocalStack()) expect([origin, '*'], 'ACAO on the answer').toContain(sent.acao);
  else expect(sent.acao, 'ACAO = the exact web-app origin').toBe(origin);
}

/** Confirm for `centerName`, then Continue → Order. */
async function confirmAndContinue(page: Page, centerName: string): Promise<void> {
  await expect(page.getByText(CHECK_IN_AT, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(centerName, { exact: true }).first()).toBeVisible();
  await expect.soft(page, 'Confirm title while signed in (ux §0.9)').toHaveTitle(TITLES.checkIn);
  await expectNoScanAgain(page, 'Confirm');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText(ORDER_H1, { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect.soft(page, 'Order title while signed in (ux §0.9)').toHaveTitle(TITLES.checkIn);
}

/** Clicks one radio per group (tea Ginger, Hot, Vanilla). */
async function chooseByClick(page: Page): Promise<void> {
  for (const [group, name] of [['Tea flavor', 'Ginger'], ['Tea temperature', 'Hot'], ['Shake', 'Vanilla']] as const) {
    await radio(page, group, name).click();
    await expect(radio(page, group, name)).toHaveAttribute('aria-checked', 'true');
  }
}

/** Every group has exactly one radio in the Tab order (roving tabindex, ux §0.3). */
async function expectRoving(page: Page, groups: readonly string[]): Promise<void> {
  for (const g of groups) {
    const t = await groupTabIndexes(page, g);
    expect(t.length, `${g}: radios present`).toBeGreaterThanOrEqual(1);
    expect.soft(t.filter((x) => x === '0').length, `${g}: exactly one radio with tabindex 0 (got ${JSON.stringify(t)})`).toBe(1);
    expect.soft(t.filter((x) => x !== '0' && x !== '-1'), `${g}: every other radio tabindex -1`).toEqual([]);
  }
}

test.describe('web check-in by link (S12; Maestro checkin*, spec T7; ux §0.3, §0.5, §0.9, §1; UX-AC-W2, W9, W11)', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    // Per project: W11 1 + W9 1 + recovery 1 + refusals 1 + paused/no-credits 2 + inactive 1 + ice 1 + W2 1 (desktop).
    await pinLoginBudget.prepare(9);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-W11: signed out → "Sign in to check in." → Confirm → Order → placed; titles; no Scan again; web body; one visit, one debit', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const m = await freshCheckInMember({ center, actorId, credits: 2 });

    await page.goto(`/checkin/${center.slug}`);
    await expect(signInInfo(page)).toHaveText(CHECKIN_INFO);
    await expect(page, 'signed out: SignInScreen owns the title (S9/R11 rule)').toHaveTitle(SIGN_IN_TITLE);
    await signInPool(page, m.user);
    expect(new URL(page.url()).pathname, 'same route after sign-in (no ?next)').toBe(`/checkin/${center.slug}`);
    await confirmAndContinue(page, center.name);
    await page.waitForTimeout(1_500);
    await expect.soft(page, 'still "Check in · Wellness Pass" 1.5 s later').toHaveTitle(TITLES.checkIn);

    await chooseByClick(page);
    await expectRoving(page, GROUPS);
    const g = await glyphProbe(page);
    expect.soft(g.exposed, 'Order: the chosen tiles\' "✓" hidden (R12, ChoiceTile)').toEqual([]);
    await expect(page.getByTestId('order-summary-tea')).toHaveText('Ginger · Hot');
    await expect(page.getByTestId('order-summary-shake')).toHaveText('Vanilla');
    await expectNoScanAgain(page, 'Order');

    const posts = recordPosts(page, isCheckinPost);
    await page.getByRole('button', { name: 'Place order', exact: true }).click();
    await expect(page).toHaveURL(/\/visit\?/, { timeout: 20_000 });
    await expect(page.getByText(PLACED, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible();
    await expect(page).toHaveTitle(TITLES.visit);

    expect(posts.list.length, 'exactly one member-checkin POST').toBe(1);
    const sent = posts.list[0]!;
    expect(sent.status, 'accepted').toBe(200);
    expectWebBody(sent, center.slug);
    expect(sent.body).toMatchObject({ teaFlavorId: center.labels.Ginger, temperatureId: center.labels.Hot, shakeId: center.labels.Vanilla, surprise: false, iceId: null });
    expectCors(sent, page);

    const visits = await visitsAt(m.user.id, center.id);
    expect(visits.length, 'exactly one visit').toBe(1);
    expect(visits[0]!.status).toBe('active');
    const url = new URL(page.url());
    expect(url.searchParams.get('centerId')).toBe(center.id);
    expect(url.searchParams.get('placed')).toBe(String(visits[0]!.token_no));
    expect(await walletOf(m.membershipId), 'one debit, 2 → 1').toEqual({ balance: 1, debits: 1 });
  });

  test('UX-AC-W9: back from the placed order never shows Order or Confirm; forward does not resubmit', async ({ page, context }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const m = await freshCheckInMember({ center, actorId, credits: 2 });
    await installFlashProbe(context, [ORDER_H1, CHECK_IN_AT]);

    // History: / (sign in → wallet) → /checkin/<slug> (Confirm → Order in place) → placed (replaced by /visit).
    await page.goto('/');
    await signInPool(page, m.user);
    await expect(page.getByText(`Hello, ${m.user.name}`, { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.goto(`/checkin/${center.slug}`);
    await confirmAndContinue(page, center.name);
    await chooseByClick(page);
    const posts = recordPosts(page, isCheckinPost);
    await page.getByRole('button', { name: 'Place order', exact: true }).click();
    await expect(page.getByText(PLACED, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/visit');
    expect(posts.list.length).toBe(1);

    const t1 = Date.now();
    await page.goBack();
    await page.waitForTimeout(2_000);
    expect(new URL(page.url()).pathname, 'back leaves the check-in route (Order was replaced)').not.toMatch(/^\/checkin\//);
    // Home, or the status screen the home route opens for the active visit (04 UX §9) — never Order or Confirm.
    await expect(page.getByText(`Hello, ${m.user.name}`, { exact: true }).or(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`))).toBeVisible({ timeout: 20_000 });
    expect(await seenSince(page, t1), 'no Order or Confirm after back (UX-AC-W9)').toEqual([]);

    const t2 = Date.now();
    await page.goForward().catch(() => null);
    await page.waitForTimeout(2_000);
    expect(new URL(page.url()).pathname).not.toMatch(/^\/checkin\//);
    expect(await seenSince(page, t2), 'no Order or Confirm after forward').toEqual([]);
    expect(posts.list.length, 'forward does not resubmit').toBe(1);
    expect((await visitsAt(m.user.id, center.id)).length, 'still exactly one visit').toBe(1);
    expect(await walletOf(m.membershipId)).toEqual({ balance: 1, debits: 1 });
  });

  test('recovery: first POST reaches the server, its answer is lost → no-answer alert → Try again resends the same key → one visit, one debit', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const m = await freshCheckInMember({ center, actorId, credits: 2 });

    await page.goto(`/checkin/${center.slug}`);
    await signInPool(page, m.user);
    await confirmAndContinue(page, center.name);
    await chooseByClick(page);

    let firstStatus = 0;
    let intercepted = 0;
    await page.route(/\/functions\/v1\/member-checkin(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'POST' || intercepted > 0) return route.fallback();
      intercepted += 1;
      const res = await route.fetch(); // the request reaches the server and commits …
      firstStatus = res.status();
      await route.abort('failed'); // … and the browser never sees the answer
    });
    const posts = recordPosts(page, isCheckinPost);
    await page.getByRole('button', { name: 'Place order', exact: true }).click();
    await expect(page.getByText(NO_ANSWER, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(intercepted).toBe(1);
    expect(firstStatus, 'the first POST was accepted by the server').toBe(200);
    expect((await visitsAt(m.user.id, center.id)).length, 'the first POST made the visit').toBe(1);
    await expect(page.getByText(ORDER_H1, { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page).toHaveURL(/\/visit\?/, { timeout: 20_000 });
    await expect(page.getByText(`YOUR VISIT AT ${center.name.toUpperCase()}`)).toBeVisible({ timeout: 20_000 });

    expect(posts.list.length, 'two POSTs: the lost one and Try again').toBe(2);
    const [first, retry] = posts.list as [SentPost, SentPost];
    expect(retry.body.idempotencyKey, 'Try again carries the same idempotencyKey (D-48)').toBe(first.body.idempotencyKey);
    expect(retry.body, 'Try again resends the same body').toEqual(first.body);
    expect(retry.status, 'the replay is answered 200').toBe(200);
    expect((await visitsAt(m.user.id, center.id)).length, 'exactly one visit').toBe(1);
    expect(await walletOf(m.membershipId), 'exactly one debit').toEqual({ balance: 1, debits: 1 });
    expectWebBody(first, center.slug);
  });

  test('refusals: another centre and an unknown slug → "You\'re not a member at this center", Back to home only; nothing written', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const other = await createThrowawayCenter();
    const m = await freshCheckInMember({ center, actorId, credits: 2 });
    const posts = recordPosts(page, isCheckinPost);

    await page.goto(`/checkin/${other.slug}`);
    await signInPool(page, m.user);
    for (const [label, path] of [['another centre', `/checkin/${other.slug}`], ['unknown slug', '/checkin/e2e-no-such-center']] as const) {
      if (new URL(page.url()).pathname !== path) await page.goto(path);
      await expect(page.getByText(NOT_YOURS_H1, { exact: true }), label).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(NOT_YOURS_BODY, { exact: true })).toBeVisible();
      await expect(page.getByText(other.name)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Back to home', exact: true })).toBeVisible();
      await expectNoScanAgain(page, `blocked (${label})`);
      const g = await glyphProbe(page);
      expect.soft(g.exposed, `blocked (${label}): the "i" chip hidden (R12, CheckInBlocked)`).toEqual([]);
      await expect.soft(page, `blocked (${label}) title`).toHaveTitle(TITLES.checkIn);
    }
    await page.getByRole('button', { name: 'Back to home', exact: true }).click();
    await expect(page.getByText(`Hello, ${m.user.name}`, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(posts.list.length, 'no member-checkin call').toBe(0);
    expect((await visitsAt(m.user.id, center.id)).length).toBe(0);
    expect(await walletOf(m.membershipId)).toEqual({ balance: 2, debits: 0 });
  });

  test('refusals: paused membership and 0 credits → blocked copy, Back to home only, no Scan again; nothing written', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const paused = await freshCheckInMember({ center, actorId, credits: 3 });
    await setPoolMembershipStatus({ membershipId: paused.membershipId, status: 'paused', reason: 'E2E test: paused for web check-in', actorId });
    const empty = await poolMemberWithoutCredits(center, actorId);
    const posts = recordPosts(page, isCheckinPost);

    await page.goto(`/checkin/${center.slug}`);
    await signInPool(page, paused.user);
    await expect(page.getByText(PAUSED_H1(center.name), { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(PAUSED_BODY(center.name), { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to home', exact: true })).toBeVisible();
    await expect(page.getByText(ORDER_H1)).toHaveCount(0);
    await expectNoScanAgain(page, 'paused');
    expect.soft((await glyphProbe(page)).exposed, 'paused: glyphs hidden (R12)').toEqual([]);
    await page.getByRole('button', { name: 'Back to home', exact: true }).click();
    await expect(page.getByText(`Hello, ${paused.user.name}`, { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('signout-button').click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });

    await page.goto(`/checkin/${center.slug}`);
    await signInPool(page, empty.user);
    await expect(page.getByText(NO_CREDITS_H1(center.name), { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Back to home', exact: true })).toBeVisible();
    await expectNoScanAgain(page, '0 credits');
    expect.soft((await glyphProbe(page)).exposed, '0 credits: glyphs hidden (R12)').toEqual([]);

    expect(posts.list.length, 'no member-checkin call').toBe(0);
    expect((await visitsAt(paused.user.id, center.id)).length).toBe(0);
    expect((await visitsAt(empty.user.id, center.id)).length).toBe(0);
  });

  test('refusal from the server: centre deactivated between Confirm and Place order → blocked "isn\'t taking check-ins", no Scan again, no visit', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const m = await freshCheckInMember({ center, actorId, credits: 2 });

    await page.goto(`/checkin/${center.slug}`);
    await signInPool(page, m.user);
    await confirmAndContinue(page, center.name);
    await chooseByClick(page);
    await setCenterActive(center.id, false);
    const posts = recordPosts(page, isCheckinPost);
    await page.getByRole('button', { name: 'Place order', exact: true }).click();
    await expect(page.getByText(INACTIVE_H1(center.name), { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(INACTIVE_BODY, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to home', exact: true })).toBeVisible();
    await expectNoScanAgain(page, 'center_inactive');
    expect(posts.list.length).toBe(1);
    expect(posts.list[0]!.status, 'a definite refusal').toBeGreaterThanOrEqual(400);
    expectWebBody(posts.list[0]!, center.slug);
    expect((await visitsAt(m.user.id, center.id)).length, 'no visit').toBe(0);
    expect(await walletOf(m.membershipId)).toEqual({ balance: 2, debits: 0 });
  });

  test('ice at e2e-center-ice (local stack): arrow keys move and select in the Shake ice group; With ice sent and snapshotted', async ({ page }) => {
    test.skip(!hasServiceKey() || !isLocalStack(), 'e2e-center-ice writes run on the local stack only (as Maestro checkin-ice)');
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const m = await iceCenterMember(actorId, 2);
    const withIce = m.labels['With ice'];
    expect(withIce, 'the fixture centre offers "With ice"').toBeTruthy();

    await page.goto(`/checkin/${m.center.slug}`);
    await signInPool(page, m.user);
    await confirmAndContinue(page, m.center.name);
    await expect(page.getByTestId('order-ice-group')).toBeVisible();
    await expect(radio(page, 'Shake ice', 'With ice')).toHaveAttribute('aria-checked', 'false');
    await expect(radio(page, 'Shake ice', 'Without ice')).toHaveAttribute('aria-checked', 'false');
    await chooseByClick(page);
    await expectRoving(page, [...GROUPS, 'Shake ice']);

    // Keyboard on the ice group (focus set by script: every project, WebKit's Tab preference aside).
    await radio(page, 'Shake ice', 'With ice').focus();
    await page.keyboard.press('ArrowRight');
    await expect(radio(page, 'Shake ice', 'Without ice'), 'ArrowRight selects the next option').toHaveAttribute('aria-checked', 'true');
    await expect(radio(page, 'Shake ice', 'Without ice'), 'and moves focus to it').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(radio(page, 'Shake ice', 'With ice'), 'ArrowRight wraps to the first').toHaveAttribute('aria-checked', 'true');
    await expect(radio(page, 'Shake ice', 'With ice')).toBeFocused();
    await expect(radio(page, 'Shake ice', 'Without ice')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('order-summary-shake')).toHaveText('Vanilla · With ice');

    const posts = recordPosts(page, isCheckinPost);
    await page.getByRole('button', { name: 'Place order', exact: true }).click();
    await expect(page.getByText(PLACED, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(posts.list.length).toBe(1);
    expect(posts.list[0]!.body.iceId, 'the chosen ice item').toBe(withIce);
    expectWebBody(posts.list[0]!, m.center.slug);
    const visits = await visitsAt(m.user.id, m.center.id);
    expect(visits.length).toBe(1);
    const shake = (await ordersOf(visits[0]!.id)).find((o) => o.kind === 'shake');
    expect(shake?.ice_label, 'snapshotted ice').toBe('With ice');
  });

  test('@desktop UX-AC-W2: keyboard only — Tab to Continue, Enter; one Tab stop per group; arrows move and select (wrap); Shift+Tab returns to the choice; Enter places', async ({ page }, info) => {
    test.skip(info.project.name !== 'web-app-desktop', 'keyboard walk runs on the desktop project (spec T1; WebKit skips buttons on Tab)');
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const center = await webCheckinCenter();
    const m = await freshCheckInMember({ center, actorId, credits: 2 });

    await page.goto(`/checkin/${center.slug}`);
    await signInPool(page, m.user);
    await expect(page.getByText(CHECK_IN_AT, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expectNoScanAgain(page, 'Confirm (keyboard)');
    const toContinue = await tabUntil(page, (f) => f.role === 'button' && f.name === 'Continue');
    expect(toContinue.join(' → '), 'no Scan again on the way').not.toMatch(/Scan again/);
    expect(await focusRing(page), 'focus ring on Continue').toEqual(RING);
    await page.keyboard.press('Enter');
    await expect(page.getByText(ORDER_H1, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expectRoving(page, GROUPS);

    // Into the tea group: the first option (none chosen yet).
    await tabUntil(page, (f) => f.role === 'radio');
    expect(await focused(page)).toMatchObject({ role: 'radio', name: 'Ginger' });
    expect(await focusRing(page), 'focus ring on a radio').toEqual(RING);
    await page.keyboard.press('ArrowRight');
    expect(await focused(page), 'ArrowRight: next option focused and selected').toMatchObject({ role: 'radio', name: 'Lemon', checked: 'true' });
    await page.keyboard.press('ArrowDown');
    expect(await focused(page), 'ArrowDown: Surprise me').toMatchObject({ role: 'radio', checked: 'true' });
    expect((await focused(page)).name).toMatch(/^Surprise me/);
    await page.keyboard.press('ArrowRight');
    expect(await focused(page), 'ArrowRight wraps to the first').toMatchObject({ name: 'Ginger', checked: 'true' });
    await page.keyboard.press('ArrowLeft');
    expect((await focused(page)).name, 'ArrowLeft wraps to the last').toMatch(/^Surprise me/);
    await page.keyboard.press('ArrowUp');
    expect(await focused(page), 'ArrowUp: back to Lemon').toMatchObject({ name: 'Lemon', checked: 'true' });
    await page.keyboard.press('ArrowLeft');
    expect(await focused(page)).toMatchObject({ name: 'Ginger', checked: 'true' });
    await expect(radio(page, 'Tea flavor', 'Lemon')).toHaveAttribute('aria-checked', 'false');

    // Tab leaves the group: next stop is the temperature group's one tab stop.
    await page.keyboard.press('Tab');
    expect(await focused(page), 'Tab leaves the tea group to the temperature group').toMatchObject({ role: 'radio', name: 'Hot' });
    await page.keyboard.press('ArrowRight');
    expect(await focused(page)).toMatchObject({ name: 'Cold', checked: 'true' });
    await page.keyboard.press('ArrowLeft');
    expect(await focused(page)).toMatchObject({ name: 'Hot', checked: 'true' });
    await page.keyboard.press('Tab');
    expect(await focused(page), 'Tab to the shake group').toMatchObject({ role: 'radio', name: 'Vanilla' });
    await page.keyboard.press('ArrowDown');
    expect(await focused(page)).toMatchObject({ name: 'Chocolate', checked: 'true' });
    await page.keyboard.press('ArrowUp');
    expect(await focused(page)).toMatchObject({ name: 'Vanilla', checked: 'true' });
    await page.keyboard.press('Tab');
    expect(await focused(page), 'Tab to Place order').toMatchObject({ role: 'button', name: 'Place order' });
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page), 'Shift+Tab returns to the chosen shake').toMatchObject({ role: 'radio', name: 'Vanilla', checked: 'true' });
    await page.keyboard.press('Tab');
    expect(await focused(page), 'Tab back to Place order').toMatchObject({ role: 'button', name: 'Place order' });
    await expect(page.getByTestId('order-summary-tea')).toHaveText('Ginger · Hot');
    await expect(page.getByTestId('order-summary-shake')).toHaveText('Vanilla');

    const posts = recordPosts(page, isCheckinPost);
    await page.keyboard.press('Enter');
    await expect(page.getByText(PLACED, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(posts.list.length).toBe(1);
    expect(posts.list[0]!.body).toMatchObject({ teaFlavorId: center.labels.Ginger, temperatureId: center.labels.Hot, shakeId: center.labels.Vanilla, surprise: false });
    expectWebBody(posts.list[0]!, center.slug);
    expect((await visitsAt(m.user.id, center.id)).length).toBe(1);
  });
});

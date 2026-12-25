// 14 pw-web S10 (single: session): idle sign-out on the web app (spec §6.3, T6, AC-6; ux §2, UX-AC-W10, UX-AC-W3 for
// the idle dialog; OD-2: staff/admin accounts after 30 min without input, member-only accounts never; plan S10 + I-4).
// The browser clock is faked for the whole context (`context.clock.install()`), so every tab shares it; time otherwise
// flows normally (network, React, auth-js), and `fastForward` jumps it ("laptop lid closed"), firing due timers once.
// - fixture staff (…0002, one centre → the staff Queue at `/`, screens unchanged in 14-A): 28 min → "Still there?"
//   (`idle-warning` on the dialog's title Text) with focus on it and the countdown line; Esc or "Stay signed in" keeps
//   the session; 30 min → Sign in with "You were signed out after 30 minutes without activity." (`signin-info`) and the
//   supabase-js key gone; the dialog's "Sign out" signs out locally; two tabs both end on Sign in; a hidden tab that
//   returns after 31 min is signed out with no `staff_queue` / `my_visits` / `my_memberships` read after the
//   visibility event; reloaded on `/nope` (not found: index.tsx never mounts, I-4) it is still warned and signed out;
// - fixture member (…0001) at 31 min: no dialog, still signed in.
// The in-flight queue action case is 14-B (P-10). Data (spec T9): fixture accounts only sign in and read; no write.
// pin-login is paced per runner IP (pinLoginBudget), as in session.spec.ts.
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from './test-utils/guard';
import { deactivateThrowawayCenters, fixtureCenterId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import {
  NOT_SERVED_BODY,
  action,
  checkedInMember,
  endVisits,
  expectPrimary,
  platformAdminId,
  poolStaffAt,
  signInToQueue,
  staffCenter,
  tab,
} from './test-utils/staff';
import {
  CHECKIN_INFO,
  FIXTURE_PIN,
  MEMBER_HELLO,
  PHONES,
  authKeys,
  installFlashProbe,
  phoneInput,
  seenSince,
  signInInfo,
  submitSignIn,
} from './test-utils/signin';

/** ux §2 (NEW copy). */
const IDLE_TITLE = 'Still there?';
const IDLE_BODY_RE = /^For safety on shared devices, you'll be signed out in [0-2]:[0-5]\d\.$/;
const STAY = 'Stay signed in';
const SIGN_OUT = 'Sign out';
const IDLE_SIGNED_OUT = 'You were signed out after 30 minutes without activity.';
/** index.tsx's notice for an unsolicited sign-out: never the result of an idle or a chosen sign-out. */
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';

const idleWarning = (page: Page) => page.getByTestId('idle-warning');
const stayButton = (page: Page) => page.getByTestId('idle-stay-button');
const idleSignOutButton = (page: Page) => page.getByTestId('idle-signout-button');
/** The fixture staff's home: the Queue of its one centre (header shows the centre name). */
const staffHome = (page: Page) => page.getByText('E2E Center', { exact: true }).first();
const memberHello = (page: Page) => page.getByText(MEMBER_HELLO, { exact: true });

async function signInAs(page: Page, who: 'staff' | 'member'): Promise<void> {
  await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
  const r = await submitSignIn(page, who === 'staff' ? PHONES.staff : PHONES.member, FIXTURE_PIN, 'click');
  expect(r.status(), `pin-login 200 for the fixture ${who}`).toBe(200);
  if (who === 'staff') await expect(staffHome(page)).toBeVisible({ timeout: 20_000 });
  else await expect(memberHello(page)).toBeVisible({ timeout: 20_000 });
}

/** Fake clock for the whole context, then `/` and a sign-in (the last real input is the Sign in click). */
async function start(page: Page, context: BrowserContext, who: 'staff' | 'member'): Promise<void> {
  await context.clock.install();
  await page.goto('/');
  await signInAs(page, who);
}

/** Sets `document.visibilityState`/`hidden` and fires `visibilitychange` (react-native-web AppState reads both). */
async function setVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

/** True when the focused element sits inside the dialog (role=dialog / aria-modal) that holds `idle-warning`. */
async function focusInsideIdleDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const title = document.querySelector('[data-testid="idle-warning"]');
    const dialog = title?.closest('[role="dialog"],[aria-modal="true"]');
    const active = document.activeElement;
    return !!dialog && !!active && active !== document.body && dialog.contains(active);
  });
}

/** Asserts the 28-min dialog: title text + focus, countdown line, both buttons; the session is still there. */
async function expectWarning(page: Page): Promise<void> {
  await expect(idleWarning(page)).toBeVisible({ timeout: 10_000 });
  await expect(idleWarning(page)).toHaveText(IDLE_TITLE);
  await expect(idleWarning(page), 'focus moves to the dialog title (UX-AC-W10, W3)').toBeFocused();
  await expect(page.getByText(IDLE_BODY_RE)).toBeVisible();
  await expect(stayButton(page)).toHaveText(STAY);
  await expect(idleSignOutButton(page)).toHaveText(SIGN_OUT);
  expect(await authKeys(page), 'still signed in while warned').toHaveLength(1);
}

test.describe('web idle sign-out (S10; spec §6.3, AC-6; ux §2; UX-AC-W10; OD-2)', () => {
  // Sign-in + clock jumps + settle waits: more than the local 30 s default per test.
  test.describe.configure({ timeout: 90_000 });

  test.beforeAll(async () => {
    // Per project: 8 sign-ins in web-app-chromium / web-app-webkit (the @desktop case skips there); 1 in desktop.
    await pinLoginBudget.prepare(8);
  });

  test('staff: no dialog before 28 min; at 28 min "Still there?" with focus on its title; Esc = Stay, still signed in 20 min later', async ({ page, context }) => {
    await start(page, context, 'staff');
    await context.clock.fastForward('27:00');
    await page.waitForTimeout(1_000);
    await expect(idleWarning(page), 'no warning before 28 min').toHaveCount(0);

    await context.clock.fastForward('01:30');
    await expectWarning(page);
    await expect(staffHome(page)).toBeAttached();

    await page.keyboard.press('Escape');
    await expect(idleWarning(page), 'Esc closes the dialog (Stay signed in)').toBeHidden({ timeout: 10_000 });
    await expect(phoneInput(page)).toHaveCount(0);

    // 48 min after the sign-in: with no reset this would be past 30 min.
    await context.clock.fastForward('20:00');
    await page.waitForTimeout(1_000);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(staffHome(page)).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page)).toHaveLength(1);
  });

  test('staff: "Stay signed in" closes the dialog and resets the timer', async ({ page, context }) => {
    await start(page, context, 'staff');
    await context.clock.fastForward('28:30');
    await expectWarning(page);

    await stayButton(page).click();
    await expect(idleWarning(page)).toBeHidden({ timeout: 10_000 });

    await context.clock.fastForward('20:00');
    await page.waitForTimeout(1_000);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(staffHome(page)).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page)).toHaveLength(1);
  });

  test('staff: at 30 min Sign in with "You were signed out after 30 minutes without activity."; auth key gone', async ({ page, context }) => {
    await start(page, context, 'staff');
    await context.clock.fastForward('28:30');
    await expectWarning(page);

    await context.clock.fastForward('02:00');
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await expect(signInInfo(page)).toHaveText(IDLE_SIGNED_OUT);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(staffHome(page)).toHaveCount(0);
    await expect.poll(() => authKeys(page), { message: 'auth key removed from localStorage' }).toEqual([]);
    await expect(phoneInput(page)).toHaveValue('');
  });

  test('staff: the dialog\'s "Sign out" signs out locally (Sign in, key gone, never "Your access changed")', async ({ page, context }) => {
    await start(page, context, 'staff');
    await context.clock.fastForward('28:30');
    await expectWarning(page);

    await idleSignOutButton(page).click();
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await expect(idleWarning(page)).toHaveCount(0);
    await expect.poll(() => authKeys(page)).toEqual([]);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
  });

  test('staff, two tabs: both warned at 28 min; at 30 min both end on Sign in', async ({ page, context }) => {
    await start(page, context, 'staff');
    const other = await context.newPage();
    await other.goto('/');
    await expect(staffHome(other)).toBeVisible({ timeout: 20_000 });

    await context.clock.fastForward('28:30');
    await expect(idleWarning(page)).toBeVisible({ timeout: 10_000 });
    await expect(idleWarning(other)).toBeVisible({ timeout: 10_000 });

    await context.clock.fastForward('02:00');
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await expect(phoneInput(other)).toBeVisible({ timeout: 15_000 });
    await expect(staffHome(page)).toHaveCount(0);
    await expect(staffHome(other)).toHaveCount(0);
    await expect.poll(() => authKeys(page)).toEqual([]);
    await expect.poll(() => authKeys(other)).toEqual([]);
    await other.close();
  });

  test('staff, hidden tab returning after 31 min: signed out on the visibility event, no queue/visit/wallet read after it', async ({ page, context }) => {
    await start(page, context, 'staff');
    const READ_RE = /\/rest\/v1\/(staff_queue|my_visits|my_memberships)$/;
    let recording = false;
    const reads: string[] = [];
    page.on('request', (r) => {
      if (!recording) return;
      const path = new URL(r.url()).pathname;
      if (READ_RE.test(path)) reads.push(path);
    });

    // Non-vacuity: a return within the limit does read the queue again (D-57: one read on return).
    await setVisibility(page, 'hidden');
    await page.waitForTimeout(1_000);
    recording = true;
    await setVisibility(page, 'visible');
    await expect
      .poll(() => reads.filter((p) => p.endsWith('/staff_queue')).length, { message: 'the Queue reads on return', timeout: 10_000 })
      .toBeGreaterThan(0);
    recording = false;
    reads.length = 0;

    // The tab sleeps: hidden, clock stopped, wall time moved 31 min with no timer fired; then it becomes visible.
    await setVisibility(page, 'hidden');
    await page.waitForTimeout(1_000);
    const now = await page.evaluate(() => Date.now());
    await context.clock.pauseAt(now + 1_000);
    await context.clock.setSystemTime(now + 31 * 60_000);
    recording = true;
    await setVisibility(page, 'visible');
    await expect.poll(() => authKeys(page), { message: 'signed out on the visibility event (clock still paused)', timeout: 15_000 }).toEqual([]);
    await context.clock.resume();
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await expect(signInInfo(page)).toHaveText(IDLE_SIGNED_OUT);
    await page.waitForTimeout(2_000);
    expect(reads, 'no staff_queue / my_visits / my_memberships request after the visibility event').toEqual([]);
  });

  test('staff reloaded on /nope (index.tsx never mounts, I-4): warned at 28 min and signed out at 30 min', async ({ page, context }) => {
    await start(page, context, 'staff');
    await page.goto('/nope');
    await expect(page.getByTestId('not-found-screen')).toBeVisible({ timeout: 20_000 });
    expect(await authKeys(page)).toHaveLength(1);

    await context.clock.fastForward('28:30');
    await expectWarning(page);

    await context.clock.fastForward('02:00');
    await expect.poll(() => authKeys(page), { message: 'signed out on /nope', timeout: 15_000 }).toEqual([]);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(page.getByTestId('not-found-screen')).toBeVisible();
  });

  test('member (OD-2): no dialog at 28 min, still signed in at 31 min, no sign-out request', async ({ page, context }) => {
    let logouts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/auth/v1/logout')) logouts += 1;
    });
    await start(page, context, 'member');
    await context.clock.fastForward('28:30');
    await page.waitForTimeout(1_500);
    await expect(idleWarning(page)).toHaveCount(0);

    await context.clock.fastForward('02:30');
    await page.waitForTimeout(1_500);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(memberHello(page)).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page)).toHaveLength(1);
    expect(logouts).toBe(0);
  });

  test('@desktop UX-AC-W3: Tab stays inside the idle dialog; Esc closes it', async ({ page, context }, info) => {
    test.skip(info.project.name !== 'web-app-desktop', 'keyboard walk runs on the desktop project (spec T1)');
    await start(page, context, 'staff');
    await context.clock.fastForward('28:30');
    await expectWarning(page);
    // Stop the clock so no idle check runs during the walk (each Tab is input and would clear the warning at the next
    // check); resumed before Esc so the sheet can animate out.
    const now = await page.evaluate(() => Date.now());
    await context.clock.pauseAt(now + 100);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await focusInsideIdleDialog(page), `focus inside the dialog after Tab #${i + 1}`).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    expect(await focusInsideIdleDialog(page), 'focus inside the dialog after Shift+Tab').toBe(true);
    await context.clock.resume();
    await page.keyboard.press('Escape');
    await expect(idleWarning(page)).toBeHidden({ timeout: 10_000 });
    expect(await authKeys(page)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 S15a (single: session; ruling R31; spec §5, T6 "S15 ruling tests"; ux §2 + designer S15 ruling, 24 Dec): the idle
// sign-out on a route outside Index. Appended describe only: the S10 cases above are unchanged.
//   (e) fixture staff on `/visit?centerId=<e2e-center id>` (a full load, so Index is not mounted under it; the staff has
//       no visit, so the screen shows its ended line): at 30 min → `/` with the idle line (Index takes the pending idle
//       reason at mount), no visit-screen element (root marker: its "Refresh order status" button);
//   (f) fixture staff on `/checkin/e2e-center` with Confirm visible (the staff's own membership there; read only, no
//       order): at 30 min → the route stays, Sign in in place with "Sign in to check in." only (designer S15 ruling:
//       it wins over the idle line there), no "CHECK IN AT", no centre name, auth key gone.
// Data: the fixture staff only signs in and reads; (e) reads the fixture centre id with the service key (PR stack).
// ---------------------------------------------------------------------------------------------------------------
test.describe('web idle sign-out on routes outside Index (S15a; R31; spec §5; ux §2)', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeAll(async () => {
    // Per project: (e) 1 + (f) 1.
    await pinLoginBudget.prepare(2);
  });

  test('(e) staff on /visit at 30 min → / with "You were signed out after 30 minutes without activity.", no visit screen', async ({ page, context }) => {
    test.skip(!hasServiceKey(), 'reads the fixture centre id with the service key (local stack and hosted dev only)');
    const centerId = await fixtureCenterId('e2e-center');
    await start(page, context, 'staff');
    await page.goto(`/visit?centerId=${centerId}`);
    const visitRoot = page.getByRole('button', { name: 'Refresh order status' });
    await expect(visitRoot).toBeVisible({ timeout: 20_000 });
    expect(await authKeys(page)).toHaveLength(1);

    await context.clock.fastForward('28:30');
    await expect(idleWarning(page), 'warned at 28 min on this route too').toBeVisible({ timeout: 10_000 });

    await context.clock.fastForward('02:00');
    await expect.poll(() => new URL(page.url()).pathname, { message: '/visit leaves for / (R31)', timeout: 15_000 }).toBe('/');
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await expect(signInInfo(page)).toHaveText(IDLE_SIGNED_OUT);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
    await expect(visitRoot).toHaveCount(0);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect.poll(() => authKeys(page), { message: 'auth key removed from localStorage' }).toEqual([]);
  });

  test('(f) staff on /checkin/e2e-center (Confirm) at 30 min → same route, Sign in in place with "Sign in to check in." only', async ({ page, context }) => {
    await start(page, context, 'staff');
    await page.goto('/checkin/e2e-center');
    await expect(page.getByText('CHECK IN AT', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('E2E Center', { exact: true }).first()).toBeVisible();

    await context.clock.fastForward('28:30');
    await expect(idleWarning(page), 'warned at 28 min on this route too').toBeVisible({ timeout: 10_000 });

    await context.clock.fastForward('02:00');
    await expect(signInInfo(page), 'Sign in in place on the check-in route (R31)').toHaveText(CHECKIN_INFO, { timeout: 15_000 });
    expect(new URL(page.url()).pathname, 'the route stays').toBe('/checkin/e2e-center');
    await expect(phoneInput(page)).toBeVisible();
    await expect(page.getByText(IDLE_SIGNED_OUT, { exact: true }), '"Sign in to check in." wins on /checkin (designer S15 ruling)').toHaveCount(0);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
    await expect(page.getByText('CHECK IN AT', { exact: true })).toHaveCount(0);
    await expect(page.getByText('E2E Center')).toHaveCount(0);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect.poll(() => authKeys(page), { message: 'auth key removed from localStorage' }).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 S15c (fast-lane batch W-S15C; ruling R35; spec §6.3 "R35 Escape once", T6 "S15 ruling tests"): one Escape press
// closes the idle dialog once. react-native-web 0.21.4 `ModalContent` closes on a document bubble `keyup` Escape, our
// `useWebDialog.web` on the capture `keydown`; after R35 the handled press's keyup never reaches a document bubble
// listener. A probe added to `document` in the bubble phase (after the dialog opened, so it sits beside RNW's own
// listener) counts the Escape keyups that would reach RNW: 0 expected. Appended describe only: the cases above are
// unchanged. Data: the fixture staff signs in and reads only.
// Red at the test commit: the probe counts 1 (the keyup reaches the bubble phase).
// ---------------------------------------------------------------------------------------------------------------
test.describe('web idle dialog: Escape closes once (S15c; R35; spec §6.3)', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeAll(async () => {
    // Per project: 1 sign-in in web-app-desktop; the case skips in web-app-chromium / web-app-webkit.
    if (test.info().project.name === 'web-app-desktop') await pinLoginBudget.prepare(1);
  });

  test('@desktop R35: one Escape closes the dialog once; focus returns, URL unchanged, still signed in 2 min later', async ({ page, context }, info) => {
    test.skip(info.project.name !== 'web-app-desktop', 'keyboard case runs on the desktop project (spec T1)');
    await start(page, context, 'staff');
    const urlBefore = page.url();
    // The element focused before the dialog opens (body if none): focus returns to it on close (UX-AC-W3).
    await page.evaluate(() => {
      (window as unknown as { __wpFocusBefore: Element | null }).__wpFocusBefore = document.activeElement;
    });
    await context.clock.fastForward('28:30');
    await expectWarning(page);

    await page.evaluate(() => {
      const w = window as unknown as { __wpEscapeKeyUps: number };
      w.__wpEscapeKeyUps = 0;
      document.addEventListener(
        'keyup',
        (e) => {
          if (e.key === 'Escape') w.__wpEscapeKeyUps += 1;
        },
        false,
      );
    });

    await page.keyboard.press('Escape');
    await expect(idleWarning(page), 'Esc closes the dialog').toBeHidden({ timeout: 10_000 });
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(() => (window as unknown as { __wpEscapeKeyUps: number }).__wpEscapeKeyUps),
      'the Escape keyup of the handled press never reaches a document bubble listener (RNW ModalContent) (R35)',
    ).toBe(0);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const before = (window as unknown as { __wpFocusBefore: Element | null }).__wpFocusBefore;
            return document.activeElement === (before && document.contains(before) ? before : document.body);
          }),
        { message: 'focus returns to the element focused before the dialog opened' },
      )
      .toBe(true);
    expect(page.url(), 'URL unchanged').toBe(urlBefore);

    await context.clock.fastForward('02:00');
    await page.waitForTimeout(1_000);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(staffHome(page)).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page), 'still signed in 2 min later').toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14-B pw-web B4 (single: session; architect rulings R22 (DC-4) and R26 (DC-8); plan-14B B4 "Tests first"; ux §2, §4;
// UX-AC-W9, UX-AC-W10): the Queue's web Sign out and the idle sign-out on the staff Queue. Appended describe only: the
// S10/S15a/S15c cases above are unchanged.
//   - pool staff on the Queue (throwaway centre): 28 min → "Still there?" with focus on its title; "Stay signed in"
//     resets; 30 min → Sign in with "You were signed out after 30 minutes without activity.";
//   - `queue-signout-button` ("Sign out" in the Queue's second header row, R21/R22) → Sign in with NO info line (never
//     "Your access changed"), the supabase-js key gone, any `/auth/v1/logout` only with scope=local, the other tab
//     follows, and back shows Sign in with no flash of the Queue (W9);
//   - in-flight action (R26, replaces the dropped hold case): Start on a card just before the 28-min warning (the
//     warning dialog is modal, so a Start click at 29 min would hit it; 27:45 keeps the intent: the old deadline passes
//     while the action's click is the last input), the `queue-action` answer delayed 3 s by `page.route` (≤ 10 s) → the
//     state change is shown once, no sign-out at the old deadline, warning at click + 28 min, sign-out at click + 30 min
//     with the idle line.
// Red at the B4 test commit (expected): no `queue-signout-button` (the sign-out case). Green on arrival (expected,
// recorded): the idle cases on the Queue (14-A watcher) and the in-flight case (Playwright's click also sends
// `pointerdown`).
// Data (docs/test-data.md, spec T9): fresh pool staff (staff role, no membership) at a fresh throwaway centre per test;
// the in-flight case checks in one fresh pool member (+91 90000 6xxxx–9xxxx) and ends the visit in `finally` (cancel
// without refund). Never a fixture wallet, never E2E Center. Service key only (local stack and hosted dev).
// ---------------------------------------------------------------------------------------------------------------
// @desktop (P-B4, OD-5): the counter device is a laptop, so these run in web-app-desktop too (all three projects).
test.describe('web Queue Sign out and idle on the Queue (14-B B4; R22, R26; ux §2, §4; UX-AC-W9, W10) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });
  const B4_NEEDS_KEY = 'needs a service key for pool staff at a throwaway centre (local stack and hosted dev only)';
  const queueSignOut = (page: Page) => page.getByTestId('queue-signout-button');

  test.beforeAll(async () => {
    // Per project: one sign-in per test (4).
    await pinLoginBudget.prepare(4);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('pool staff on the Queue: 28 min "Still there?" with focus on its title; "Stay signed in" resets the timer', async ({ page, context }) => {
    test.skip(!hasServiceKey(), B4_NEEDS_KEY);
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await context.clock.install();
    await signInToQueue(page, staff, center.name);

    await context.clock.fastForward('27:00');
    await page.waitForTimeout(1_000);
    await expect(idleWarning(page), 'no warning before 28 min').toHaveCount(0);
    await context.clock.fastForward('01:30');
    await expectWarning(page);
    await expect(tab(page, 'tea'), 'the Queue stays under the dialog').toBeAttached();

    await stayButton(page).click();
    await expect(idleWarning(page)).toBeHidden({ timeout: 10_000 });
    await context.clock.fastForward('20:00'); // 48:30 after the sign-in
    await page.waitForTimeout(1_000);
    await expect(idleWarning(page)).toHaveCount(0);
    await expect(tab(page, 'tea')).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page)).toHaveLength(1);
  });

  test('pool staff on the Queue at 30 min: Sign in with "You were signed out after 30 minutes without activity."; key gone', async ({ page, context }) => {
    test.skip(!hasServiceKey(), B4_NEEDS_KEY);
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await context.clock.install();
    await signInToQueue(page, staff, center.name);

    await context.clock.fastForward('28:30');
    await expectWarning(page);
    await context.clock.fastForward('02:00');
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await expect(signInInfo(page)).toHaveText(IDLE_SIGNED_OUT);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
    await expect(tab(page, 'tea')).toHaveCount(0);
    await expect(page.getByText(center.name, { exact: true })).toHaveCount(0);
    await expect.poll(() => authKeys(page), { message: 'auth key removed from localStorage' }).toEqual([]);
  });

  test('queue-signout-button: Sign in with no info line, key gone, scope local; other tab follows; back shows Sign in with no flash (W9)', async ({ page, context }) => {
    test.skip(!hasServiceKey(), B4_NEEDS_KEY);
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await installFlashProbe(context, [center.name]);
    const logoutScopes: string[] = [];
    context.on('request', (r) => {
      if (r.method() !== 'POST') return;
      const u = new URL(r.url());
      if (u.pathname.endsWith('/auth/v1/logout')) logoutScopes.push(u.searchParams.get('scope') ?? '(none)');
    });

    // History: / (sign in → Queue) → /queue/not-served (full load) → / (Queue) → Sign out.
    await signInToQueue(page, staff, center.name);
    await page.goto('/queue/not-served');
    await expect(page.getByText(NOT_SERVED_BODY(center.name), { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.goto('/');
    await expect(tab(page, 'tea')).toBeVisible({ timeout: 20_000 });
    const other = await context.newPage();
    await other.goto('/');
    await expect(tab(other, 'tea'), 'the other tab shows the Queue').toBeVisible({ timeout: 20_000 });

    const b = queueSignOut(page);
    await expect(b, 'the Queue shows "Sign out" (R22)').toBeVisible({ timeout: 10_000 });
    await expect(b).toHaveText(SIGN_OUT);
    await expect(b).toHaveAccessibleName(SIGN_OUT);
    await expect(b).toHaveAttribute('role', 'button');
    const box = await b.boundingBox();
    expect(box?.height ?? 0, 'Sign out ≥ 48 px').toBeGreaterThanOrEqual(48);
    await b.click();

    await expect(phoneInput(page)).toBeVisible({ timeout: 10_000 });
    await expect(phoneInput(page)).toHaveValue('');
    await page.waitForTimeout(1_000);
    await expect(signInInfo(page), 'a chosen sign-out shows no info line').toHaveCount(0);
    await expect(page.getByText(ACCESS_CHANGED, { exact: true }), 'never "Your access changed" (R22: solicited path)').toHaveCount(0);
    await expect(page.getByText(IDLE_SIGNED_OUT, { exact: true })).toHaveCount(0);
    await expect(tab(page, 'tea')).toHaveCount(0);
    await expect.poll(() => authKeys(page), { message: 'auth key removed from localStorage' }).toEqual([]);
    expect(logoutScopes.filter((s) => s !== 'local'), 'sign-outs are scope local only').toEqual([]);

    await expect(phoneInput(other), 'the other tab follows the sign-out').toBeVisible({ timeout: 10_000 });
    await expect(tab(other, 'tea')).toHaveCount(0);
    await expect(signInInfo(other)).toHaveCount(0);
    await expect(other.getByText(ACCESS_CHANGED, { exact: true })).toHaveCount(0);
    await other.close();

    // Back to /queue/not-served (signed out → it leaves for /): Sign in, never the Queue or the centre name.
    const t1 = Date.now();
    await page.goBack();
    await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(1_000);
    expect(await seenSince(page, t1), 'no flash of the Queue / centre after back').toEqual([]);
    await expect(tab(page, 'tea')).toHaveCount(0);
    expect(await authKeys(page)).toEqual([]);
  });

  test('in-flight Start (R26): the click restarts the clock; state change shown once; no sign-out at the old deadline; sign-out at click + 30 min @dev-write', async ({ page, context }) => {
    test.skip(!hasServiceKey(), 'needs a service key for pool staff and a pool check-in at a throwaway centre (local stack and hosted dev only)');
    const actorId = await platformAdminId();
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    const v = await checkedInMember(center, actorId);
    try {
      let posts = 0;
      // supabase-js appends `?forceFunctionRegion=…` (region pin), so match the path with any query (as staff-cancel.spec).
      await page.route(/\/functions\/v1\/queue-action(\?.*)?$/, async (route) => {
        if (route.request().method() === 'POST') {
          posts += 1;
          await new Promise((r) => setTimeout(r, 3_000)); // the answer is late, well inside the 10 s action limit
        }
        await route.continue();
      });
      await context.clock.install();
      await signInToQueue(page, staff, center.name);
      await expectPrimary(page, 'tea', v.tokenNo, 'Start preparing');

      await context.clock.fastForward('27:45');
      await expect(idleWarning(page), 'not warned yet').toHaveCount(0);
      await action(page, 'tea', v.tokenNo).click(); // the last input: C
      await expectPrimary(page, 'tea', v.tokenNo, 'Mark ready');
      expect(posts, 'one queue-action POST: the state change is sent and shown once').toBe(1);

      // C + 3 min = 30:45+ after the sign-in: past the old deadline, still signed in, no warning.
      await context.clock.fastForward('03:00');
      await page.waitForTimeout(1_000);
      await expect(idleWarning(page)).toHaveCount(0);
      await expect(phoneInput(page)).toHaveCount(0);
      expect(await authKeys(page), 'no sign-out before click + 30 min').toHaveLength(1);
      await expectPrimary(page, 'tea', v.tokenNo, 'Mark ready');
      expect(posts, 'still exactly one POST').toBe(1);

      // C + 28:30 → warned; C + 30:30 → signed out with the idle line.
      await context.clock.fastForward('25:30');
      await expect(idleWarning(page)).toBeVisible({ timeout: 10_000 });
      await context.clock.fastForward('02:00');
      await expect(phoneInput(page)).toBeVisible({ timeout: 15_000 });
      await expect(signInInfo(page)).toHaveText(IDLE_SIGNED_OUT);
      await expect.poll(() => authKeys(page)).toEqual([]);
    } finally {
      await endVisits(center, staff);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 14 maint dialog-focus (batch W-FOCUS, F-1; architect ruling 25 Dec, sdlc/maint/14-dialog-focus.md; roadmap 14-B
// follow-up "stacked web dialogs: Escape closes both, Tab can stick under the idle dialog"): the idle dialog opens on
// top of the staff Queue's More sheet. One Escape closes only the idle dialog (the More sheet stays open, still a
// dialog named "More"); while the idle dialog is on top, Tab and Shift+Tab stay inside it. Appended describe only: the
// cases above are unchanged. Runs in all three projects; the Tab walk is skipped in WebKit (it skips buttons on Tab by
// default, as in staff-queue.spec's dialog case).
// Red before the fix: the More sheet's `useWebDialog` also handles the Escape keydown, so both dialogs close.
// Data (docs/test-data.md, spec T9): fresh pool staff (staff role, no membership) at a fresh throwaway centre; signs in
// and reads only. Service key only (local stack and hosted dev).
// ---------------------------------------------------------------------------------------------------------------
test.describe('web idle dialog over the More sheet: only the top dialog handles keys (maint W-FOCUS F-1) @desktop', () => {
  test.describe.configure({ timeout: 120_000 });

  test.beforeAll(async () => {
    // Per project: one sign-in.
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('More sheet open + idle warning: Tab wraps inside the idle dialog; one Escape closes only the idle dialog, More stays', async ({ page, context }, info) => {
    test.skip(!hasServiceKey(), 'needs a service key for pool staff at a throwaway centre (local stack and hosted dev only)');
    const center = await staffCenter();
    const staff = await poolStaffAt([center]);
    await context.clock.install();
    await signInToQueue(page, staff, center.name);

    await page.getByRole('button', { name: 'More options', exact: true }).click();
    const moreDialog = page.getByRole('dialog', { name: 'More', exact: true });
    await expect(moreDialog, 'the More sheet is open').toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Not served (refunds)', exact: true })).toBeVisible();

    await context.clock.fastForward('28:30');
    await expectWarning(page);
    await expect(moreDialog, 'the More sheet stays open under the idle dialog').toBeVisible();

    // Stop the clock so no idle check runs during the walk (each key is input); resumed before Esc so sheets animate.
    const now = await page.evaluate(() => Date.now());
    await context.clock.pauseAt(now + 100);
    if (info.project.name !== 'web-app-webkit') {
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        expect(await focusInsideIdleDialog(page), `focus inside the idle dialog after Tab #${i + 1}`).toBe(true);
      }
      await page.keyboard.press('Shift+Tab');
      expect(await focusInsideIdleDialog(page), 'focus inside the idle dialog after Shift+Tab').toBe(true);
      await page.keyboard.press('Shift+Tab');
      expect(await focusInsideIdleDialog(page), 'focus inside the idle dialog after a second Shift+Tab').toBe(true);
    }
    await context.clock.resume();

    await page.keyboard.press('Escape');
    await expect(idleWarning(page), 'Esc closes the idle dialog').toBeHidden({ timeout: 10_000 });
    await page.waitForTimeout(1_000); // past both sheets' slide-out
    await expect(moreDialog, 'one Escape closes only the top dialog: the More sheet is still open').toBeVisible();
    await expect(page.getByRole('button', { name: 'Not served (refunds)', exact: true })).toBeVisible();
    await expect(phoneInput(page)).toHaveCount(0);
    expect(await authKeys(page), 'still signed in').toHaveLength(1);
  });
});

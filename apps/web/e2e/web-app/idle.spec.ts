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
import { fixtureCenterId, hasServiceKey, pinLoginBudget } from '../test-utils/admin-db';
import {
  CHECKIN_INFO,
  FIXTURE_PIN,
  MEMBER_HELLO,
  PHONES,
  authKeys,
  phoneInput,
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

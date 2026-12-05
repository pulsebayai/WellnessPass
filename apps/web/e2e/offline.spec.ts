// 02 step 32 — console offline (UX-AC-20 web; spec UX §0 "Offline", §1, §2 "Offline", §3b).
// context.setOffline(true) → the lime "No connection" banner with its icon, role="status" (announced politely), and
// every 02 submit disabled: the dialog triggers (+ New center, + Add center admin, + Add staff, Deactivate/Reactivate
// center, Reset PIN, Remove) and each open dialog's submit, even with valid values typed; Enter in a field sends
// nothing. Back online → enabled again. Also the web "Set new PIN" step (Save PIN and sign in).
// Data: dialogs on fixture rows/centers are only opened, never submitted. Reactivate uses a throwaway inactive center
// (e2e-tmp-<runId>-<n>); Set new PIN a throwaway +91 90000 5xxxx member flagged must_change_pin (fixture PIN), deleted
// in afterAll / global-teardown. Those two need the service key (local + dev) and skip on staging.
// Per-IP budget (T-2): 1 paced pin-login call (Set new PIN); 0 pin-change calls. Not @smoke.
import { expect, test, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { FIXTURE_PIN, formAlert, RATE_LIMITED_TEXT, signIn, storageFor } from './helpers';
import { isOurRequest } from './test-utils/requests';
import {
  createThrowawayCenter,
  createThrowawayUser,
  deactivateThrowawayCenters,
  deleteThrowawayUsers,
  flagPinChange,
  hasServiceKey,
  pinLoginBudget,
  setCenterActive,
} from './test-utils/admin-db';

const NEEDS_KEY = 'needs a service key for throwaway data (local and dev only)';
const main = (page: Page) => page.getByRole('main');
const dialog = (page: Page) => page.locator('dialog[open]');
/** The banner by role (pages without an open modal dialog). */
const banner = (page: Page) => page.getByRole('status').filter({ hasText: 'No connection' });
/** The banner by attribute (also while a modal dialog makes the page behind it inert). */
const bannerEl = (page: Page) => page.locator('[role="status"]').filter({ hasText: 'No connection' });

async function expectBanner(page: Page) {
  const b = banner(page);
  await expect(b, '"No connection" banner, role="status"').toHaveCount(1);
  await expect(b).toBeVisible();
  await expect(b).toHaveText(/^\s*No connection\s*$/);
  const live = await b.getAttribute('aria-live');
  expect(live === null || live === 'polite', `announced politely (aria-live=${live})`).toBe(true);
  await expect(b.locator('svg, [aria-hidden="true"]'), 'banner icon').not.toHaveCount(0);
}

async function goOffline(context: BrowserContext, page: Page) {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

async function goOnline(context: BrowserContext, page: Page) {
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
}

function watchMutations(page: Page) {
  const seen: string[] = [];
  const onRequest = (r: Request) => {
    if (r.method() !== 'GET' && r.method() !== 'HEAD' && isOurRequest(r.url(), page.url())) seen.push(`${r.method()} ${r.url()}`);
  };
  page.on('request', onRequest);
  return { seen, stop: () => page.off('request', onRequest) };
}

/**
 * Opens a dialog online, fills valid values, checks the submit is enabled, goes offline: banner still there, submit
 * disabled, Enter in `enterIn` sends nothing; back online: enabled again; Cancel.
 */
async function dialogSubmitDisabledOffline(
  context: BrowserContext,
  page: Page,
  o: { trigger: Locator; heading: string; submit: string; fill: (d: Locator) => Promise<Locator> },
) {
  await o.trigger.click();
  const d = dialog(page);
  await expect(d.getByRole('heading', { name: o.heading, exact: true })).toBeVisible();
  const enterIn = await o.fill(d);
  const submit = d.getByRole('button', { name: o.submit, exact: true });
  await expect(submit, 'enabled online with valid values').toBeEnabled();

  await goOffline(context, page);
  await expect(bannerEl(page), 'banner shown with the dialog open').toBeVisible();
  await expect(submit, `${o.submit} disabled offline`).toBeDisabled();
  const watch = watchMutations(page);
  try {
    await enterIn.press('Enter');
    await page.waitForTimeout(500);
    expect(watch.seen, 'Enter offline sends nothing').toEqual([]);
  } finally {
    watch.stop();
  }
  await expect(d, 'dialog stays open').toBeVisible();

  await goOnline(context, page);
  await expect(submit, 'enabled again online').toBeEnabled();
  await d.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(d).toHaveCount(0);
}

const fillReason = async (d: Locator) => {
  const r = d.getByLabel('Reason');
  await r.fill('E2E offline check');
  return r;
};
const fillPerson = async (d: Locator) => {
  await d.getByLabel('Full name').fill('E2E Tmp offline');
  await d.getByLabel('Phone').fill('9000050000');
  return d.getByLabel('Full name');
};

test.describe('offline: platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('Centers: banner with icon, role=status; "+ New center" disabled; online again → enabled', async ({ context, page }) => {
    await page.goto('/console/centers');
    await expect(page.getByRole('heading', { level: 1, name: 'Centers', exact: true })).toBeVisible();
    await expect(banner(page), 'no banner online').toHaveCount(0);
    const trigger = main(page).getByRole('button', { name: '+ New center', exact: true });
    await goOffline(context, page);
    await expectBanner(page);
    await expect(trigger).toBeDisabled();
    await goOnline(context, page);
    await expect(banner(page)).toHaveCount(0);
    await expect(trigger).toBeEnabled();
  });

  test('New center dialog: "Create center" disabled offline with valid values; Enter sends nothing', async ({ context, page }) => {
    await page.goto('/console/centers');
    await dialogSubmitDisabledOffline(context, page, {
      trigger: main(page).getByRole('button', { name: '+ New center', exact: true }),
      heading: 'New center',
      submit: 'Create center',
      fill: async (d) => {
        await d.getByLabel('Name', { exact: true }).fill('E2E Tmp offline');
        return d.getByLabel('Name', { exact: true });
      },
    });
  });

  test('Center detail: banner; "Deactivate center", "+ Add center admin" and row actions disabled', async ({ context, page }) => {
    await page.goto('/console/centers/e2e-center');
    await expect(page.getByRole('heading', { level: 1, name: 'E2E Center', exact: true })).toBeVisible();
    const triggers = [
      main(page).getByRole('button', { name: 'Deactivate center', exact: true }),
      main(page).getByRole('button', { name: '+ Add center admin', exact: true }),
      main(page).getByRole('button', { name: 'Reset PIN for E2E Admin', exact: true }),
      main(page).getByRole('button', { name: 'Remove E2E Admin', exact: true }),
    ];
    for (const t of triggers) await expect(t).toBeEnabled();
    await goOffline(context, page);
    await expectBanner(page);
    for (const t of triggers) await expect(t).toBeDisabled();
  });

  test('Deactivate and Add center admin dialogs: submit disabled offline with valid values', async ({ context, page }) => {
    await page.goto('/console/centers/e2e-center-b');
    await expect(page.getByRole('heading', { level: 1, name: 'E2E Center B', exact: true })).toBeVisible();
    await dialogSubmitDisabledOffline(context, page, {
      trigger: main(page).getByRole('button', { name: 'Deactivate center', exact: true }),
      heading: 'Deactivate E2E Center B?',
      submit: 'Deactivate center',
      fill: fillReason,
    });
    await dialogSubmitDisabledOffline(context, page, {
      trigger: main(page).getByRole('button', { name: '+ Add center admin', exact: true }),
      heading: 'Add center admin',
      submit: 'Add',
      fill: fillPerson,
    });
  });

  test('Reactivate: trigger and dialog submit disabled offline', async ({ context, page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const center = await createThrowawayCenter();
    await setCenterActive(center.id, false);
    await page.goto(`/console/centers/${center.slug}`);
    await expect(page.getByRole('heading', { level: 1, name: center.name, exact: true })).toBeVisible();
    const trigger = main(page).getByRole('button', { name: 'Reactivate center', exact: true });
    await goOffline(context, page);
    await expectBanner(page);
    await expect(trigger).toBeDisabled();
    await goOnline(context, page);
    await dialogSubmitDisabledOffline(context, page, {
      trigger,
      heading: `Reactivate ${center.name}?`,
      submit: 'Reactivate center',
      fill: fillReason,
    });
  });
});

test.describe('offline: center admin …0003 (storageState)', () => {
  test.use({ storageState: storageFor('ca') });

  test('Staff: banner with icon, role=status; "+ Add staff", "Reset PIN", "Remove" disabled; online again → enabled', async ({ context, page }) => {
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await expect(banner(page), 'no banner online').toHaveCount(0);
    const triggers = [
      main(page).getByRole('button', { name: '+ Add staff', exact: true }),
      main(page).getByRole('button', { name: 'Reset PIN for E2E Staff', exact: true }),
      main(page).getByRole('button', { name: 'Remove E2E Staff', exact: true }),
    ];
    for (const t of triggers) await expect(t).toBeEnabled();
    await goOffline(context, page);
    await expectBanner(page);
    for (const t of triggers) await expect(t).toBeDisabled();
    await goOnline(context, page);
    await expect(banner(page)).toHaveCount(0);
    for (const t of triggers) await expect(t).toBeEnabled();
  });

  test('Add staff, Remove and Reset PIN dialogs: submit disabled offline with valid values; Enter sends nothing', async ({ context, page }) => {
    await page.goto('/console/staff');
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
    await dialogSubmitDisabledOffline(context, page, {
      trigger: main(page).getByRole('button', { name: '+ Add staff', exact: true }),
      heading: 'Add staff at E2E Center',
      submit: 'Add',
      fill: fillPerson,
    });
    await dialogSubmitDisabledOffline(context, page, {
      trigger: main(page).getByRole('button', { name: 'Remove E2E Staff', exact: true }),
      heading: 'Remove E2E Staff from E2E Center?',
      submit: 'Remove',
      fill: fillReason,
    });
    await dialogSubmitDisabledOffline(context, page, {
      trigger: main(page).getByRole('button', { name: 'Reset PIN for E2E Staff', exact: true }),
      heading: 'Reset PIN for E2E Staff?',
      submit: 'Reset PIN',
      fill: async (d) => {
        await fillReason(d);
        return d.getByLabel('Temporary PIN');
      },
    });
  });
});

test.describe('offline: web Set new PIN (throwaway member with a pending PIN change)', () => {
  test.beforeAll(async () => {
    await pinLoginBudget.prepare(1);
  });

  test.afterAll(async () => {
    if (hasServiceKey()) await deleteThrowawayUsers();
  });

  test('Set a new PIN: banner with icon; "Save PIN and sign in" disabled offline with two valid PINs', async ({ context, page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const user = await createThrowawayUser();
    await flagPinChange(user.id);
    await pinLoginBudget.take();
    await signIn(page, user.local, FIXTURE_PIN);
    const title = page.getByRole('heading', { name: 'Set a new PIN' });
    await expect(title.or(formAlert(page)).first()).toBeVisible({ timeout: 30_000 });
    if (await formAlert(page).isVisible()) {
      const text = (await formAlert(page).textContent())?.trim() ?? '';
      if (text === RATE_LIMITED_TEXT) throw pinLoginBudget.rateLimited(`sign-in as …${user.local.slice(-4)}`);
    }
    await expect(title).toBeVisible();
    await page.getByLabel('New PIN', { exact: true }).fill('583920');
    await page.getByLabel('Confirm new PIN', { exact: true }).fill('583920');
    const save = page.getByRole('button', { name: 'Save PIN and sign in' });
    await expect(save, 'enabled online').toBeEnabled();
    await goOffline(context, page);
    await expectBanner(page);
    await expect(save, 'disabled offline').toBeDisabled();
    await goOnline(context, page);
    await expect(save).toBeEnabled();
  });
});

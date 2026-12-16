// 08-B W2 (B9): what a console menu change does elsewhere (spec-08b AC-B13, AC-B14; ux-08b.md §4; Test strategy §3 rows
// B13 (pw menu-effects), B14 (pw menu-effects); UX-AC-B7 snapshot half). LOCAL ONLY (L): every case calls
// `test.skip(!isLocalStack())` first and writes only at its own throwaway center `e2e-tmp-<runId>-<n>`.
// Actors: the fixture platform admin …0004 edits the menu in the console (storageState, active-center cookie on the
// throwaway center); pool members (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached there with their own grant check
// in through the real `member-checkin`; a pool staff account with a `staff` role there reads `staff_queue`, tries a
// guest visit through `queue-action` `guest`, and ends every visit a case started in `finally` (staff cancel, no refund).
// The phone's menu read is re-typed from apps/mobile/src/lib/menu.ts l.9–16 (no Maestro run, R-T7).
// Red until B8/B9's code: the page guard "08-B menu page not built" (`/console/menu` 404) after the set-up.
// No phone, name, id or token is printed.
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PHONES, storageFor } from './helpers';
import { deactivateThrowawayCenters, fixtureUserId, hasServiceKey, type ThrowawayUser } from './test-utils/admin-db';
import { sessionTokenFor } from './test-utils/checkin';
import { isLocalStack } from './test-utils/local-sql';
import {
  LOCAL_ONLY,
  MCOPY,
  NEEDS_KEY,
  checkInWith,
  expectActive,
  memberMenuRead,
  menuCenter,
  openMenuAt,
  pageBtn,
  poolMemberAt,
  toast,
  type MenuCenter,
} from './test-utils/menu';
import { freshPoolStaff, postQueueAction } from './test-utils/queue-action';

function localOnly() {
  test.skip(!isLocalStack(), LOCAL_ONLY);
  test.skip(!hasServiceKey(), NEEDS_KEY);
}

let paIdCache: string | null = null;
async function paId(): Promise<string> {
  paIdCache ??= await fixtureUserId(PHONES.platformAdmin);
  return paIdCache;
}

const dialogNamed = (page: Page, title: string) => page.getByRole('dialog', { name: title, exact: true });

/** Console rename through the Rename dialog; waits for the toast. */
async function renameInConsole(page: Page, from: string, to: string) {
  await pageBtn(page, MCOPY.rename(from)).click();
  const d = dialogNamed(page, MCOPY.renameTitle(from));
  await d.getByLabel(MCOPY.name, { exact: true }).fill(to);
  await d.getByRole('button', { name: MCOPY.saveName, exact: true }).click();
  await expect(toast(page, MCOPY.renamed(to))).toBeVisible();
}

/** Console deactivate through the confirm dialog; waits for the toast. */
async function deactivateInConsole(page: Page, name: string) {
  await pageBtn(page, MCOPY.deactivate(name)).click();
  await dialogNamed(page, MCOPY.deactivateTitle(name)).getByRole('button', { name: MCOPY.deactivateBtn, exact: true }).click();
  await expect(toast(page, MCOPY.deactivated(name))).toBeVisible();
}

/** `staff_queue` read as the staff account (own session, RLS): the tea label of one visit. */
async function staffQueueTeaLabel(staff: ThrowawayUser, visitId: string): Promise<string | null> {
  const url = process.env.SUPABASE_URL!;
  const anonKey = process.env.SUPABASE_ANON_KEY!;
  const token = await sessionTokenFor(staff.id);
  const q = new URLSearchParams({ select: 'visit_id,tea_label', visit_id: `eq.${visitId}` });
  const res = await fetch(`${url}/rest/v1/staff_queue?${q}`, { headers: { authorization: `Bearer ${token}`, apikey: anonKey } });
  expect(res.status, 'staff_queue read: 200').toBe(200);
  const rows = (await res.json()) as { visit_id: string; tea_label: string | null }[];
  expect(rows, 'the visit is in the staff queue').toHaveLength(1);
  return rows[0]!.tea_label;
}

/** Ends a visit through the real writer (staff cancel, no refund); a 409 (already ended) is fine. */
async function endVisit(staff: ThrowawayUser, visitId: string): Promise<void> {
  const a = await postQueueAction(staff, { action: 'cancel', idempotencyKey: randomUUID(), visitId, reason: 'E2E test: menu effects', refund: false });
  if (a.status !== 200 && a.status !== 409) {
    throw new Error(`menu-effects: end visit → ${a.status} ${String(a.body?.code ?? 'non-JSON')}`);
  }
}

const sel = (x: MenuCenter, tea: string, temp: string, shake: string) => ({ teaFlavorId: x.ids[tea]!, temperatureId: x.ids[temp]!, shakeId: x.ids[shake]! });

test.describe('08-B menu effects (L)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (isLocalStack() && hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('AC-B13 / UX-AC-B7: a visit placed with Ginger keeps "Ginger" after the console renames it "Ginger lemon"; the next check-in carries "Ginger lemon"', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const staff = await freshPoolStaff(x);
    const m1 = await poolMemberAt(x, await paId());
    const m2 = await poolMemberAt(x, await paId());
    const visits: string[] = [];
    try {
      const first = await checkInWith(m1.user, x, sel(x, 'Ginger', 'Hot', 'Vanilla'));
      expect(first.status, `first check-in (${String(first.body?.code ?? 'ok')})`).toBe(200);
      visits.push(String(first.body!.visitId));
      expect((first.body!.tea as { label?: string }).label).toBe('Ginger');

      await openMenuAt(page, context, x.id);
      await renameInConsole(page, 'Ginger', 'Ginger lemon');
      await expectActive(page, 'tea_flavor', ['Ginger lemon', 'Lemon', 'Peach']);

      expect(await staffQueueTeaLabel(staff, visits[0]!), 'the earlier order keeps its snapshot (D-46)').toBe('Ginger');
      const second = await checkInWith(m2.user, x, sel(x, 'Ginger', 'Hot', 'Vanilla'));
      expect(second.status, `second check-in (${String(second.body?.code ?? 'ok')})`).toBe(200);
      visits.push(String(second.body!.visitId));
      expect((second.body!.tea as { label?: string }).label, 'the same item id now carries the new name').toBe('Ginger lemon');
      expect(await staffQueueTeaLabel(staff, visits[0]!), 'still the snapshot').toBe('Ginger');
    } finally {
      for (const v of visits) await endVisit(staff, v);
    }
  });

  test('AC-B14: after console deactivate / move / rename, the phone\'s menu read shows the new set and order; check-in and guest naming the deactivated item → menu_item_unavailable; the renamed item → 200 with its new name', async ({ page, context }) => {
    localOnly();
    const x = await menuCenter();
    const staff = await freshPoolStaff(x);
    const m1 = await poolMemberAt(x, await paId());
    const m2 = await poolMemberAt(x, await paId());
    const visits: string[] = [];
    try {
      await openMenuAt(page, context, x.id);
      await deactivateInConsole(page, 'Lemon');
      await expectActive(page, 'tea_flavor', ['Ginger', 'Peach']);
      await pageBtn(page, MCOPY.moveUp('Peach')).click();
      await expectActive(page, 'tea_flavor', ['Peach', 'Ginger']);
      await renameInConsole(page, 'Ginger', 'Ginger lemon');
      await expectActive(page, 'tea_flavor', ['Peach', 'Ginger lemon']);

      const read = await memberMenuRead(m1.user, x.id);
      expect(read.map((r) => [r.kind, r.label]), 'the phone\'s read: active items only, in the new order, new name').toEqual([
        ['tea_flavor', 'Peach'],
        ['tea_flavor', 'Ginger lemon'],
        ['tea_temperature', 'Hot'],
        ['tea_temperature', 'Cold'],
        ['shake', 'Vanilla'],
        ['shake', 'Chocolate'],
        ['shake', 'Strawberry'],
      ]);
      expect(read.find((r) => r.label === 'Ginger lemon')!.code, 'code kept on rename').toBe('ginger');

      const refused = await checkInWith(m1.user, x, sel(x, 'Lemon', 'Hot', 'Vanilla'));
      expect([refused.status, refused.body?.code], 'check-in naming the deactivated item').toEqual([409, 'menu_item_unavailable']);
      const guest = await postQueueAction(staff, { action: 'guest', idempotencyKey: randomUUID(), centerId: x.id, surprise: false, ...sel(x, 'Lemon', 'Hot', 'Vanilla') });
      if (guest.body?.ok === true) visits.push(String(guest.body.visitId));
      expect([guest.status, guest.body?.code], 'guest visit naming the deactivated item').toEqual([409, 'menu_item_unavailable']);

      const ok = await checkInWith(m2.user, x, sel(x, 'Ginger', 'Cold', 'Chocolate'));
      expect(ok.status, `check-in with the renamed item (${String(ok.body?.code ?? 'ok')})`).toBe(200);
      visits.push(String(ok.body!.visitId));
      expect((ok.body!.tea as { label?: string }).label).toBe('Ginger lemon');
    } finally {
      for (const v of visits) await endVisit(staff, v);
    }
  });
});

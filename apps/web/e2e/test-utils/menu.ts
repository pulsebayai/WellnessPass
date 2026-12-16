// 08-B W2 Playwright helpers for the Drinks menu (spec-08b Test strategy §1 "Helpers"; plan B8/B9; tester-owned, new
// file, changes no existing helper). Used by menu.spec.ts, menu-a11y.spec.ts and menu-effects.spec.ts.
// Hygiene (spec Risk 2, R-T6, docs/test-data.md 08-B lines):
// - Menu WRITES happen only at throwaway centers `e2e-tmp-<runId>-<n>` (`menuCenter`, which every write helper checks),
//   never at E2E Center / E2E Center B (check-in, guest, TV and Maestro `checkin.js` read those menus) and only on the
//   local ephemeral stack (callers `skipUnlessLocal()` first; hosted dev gets read-only N cases, 0 menu writes).
// - "Another admin" is a fresh member-pool account (+91 90000 6xxxx–9xxxx, never deleted, D-38) with a `center_admin`
//   role at the throwaway center, calling the real `console-admin` over HTTP with its own minted session (0 pin-login).
// - Members and staff for the effects cases are pool accounts attached/assigned at the throwaway center; every visit a
//   test starts is ended in `finally` through the real writer (staff cancel without refund).
// - Placeholder words are typed here (scripts/menu-default.ts), never imported; copy typed from ux-08b.md §7.
// No phone, name, id or token is printed.
import { expect, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  adminDb,
  attachPoolMember,
  createPoolMember,
  createThrowawayCenter,
  recordPoolGrant,
  type ThrowawayCenter,
  type ThrowawayUser,
} from './admin-db';
import { sessionTokenFor } from './checkin';
import { isLocalStack } from './local-sql';
import { setActiveCenter } from './ops';

export { setActiveCenter };

export const MENU_PATH = '/console/menu';
export type Kind = 'tea_flavor' | 'tea_temperature' | 'shake';
export const KINDS: Kind[] = ['tea_flavor', 'tea_temperature', 'shake'];

// ---------------------------------------------------------------------------------------------------------------
// Copy (ux-08b.md §7)
// ---------------------------------------------------------------------------------------------------------------
const HEADING: Record<Kind, string> = { tea_flavor: 'Tea flavors', tea_temperature: 'Tea temperatures', shake: 'Shakes' };
const SINGULAR: Record<Kind, string> = { tea_flavor: 'tea flavor', tea_temperature: 'tea temperature', shake: 'shake' };
const PLURAL: Record<Kind, string> = { tea_flavor: 'tea flavors', tea_temperature: 'tea temperatures', shake: 'shakes' };
const KIND_WORD: Record<Kind, string> = { tea_flavor: 'Tea flavor', tea_temperature: 'Tea temperature', shake: 'Shake' };

export const MCOPY = {
  h1: 'Drinks menu',
  nav: 'Drinks menu',
  intro: (c: string) =>
    `What members and staff can order at ${c}. Items are listed in the order members see them. Changes show the next time someone opens the order screen; orders already placed keep their names.`,
  heading: HEADING,
  singular: SINGULAR,
  plural: PLURAL,
  kindWord: KIND_WORD,
  help: {
    tea_flavor: 'Members choose one flavor. They can also pick “Surprise me”, which chooses one of the active flavors.',
    tea_temperature: 'Members choose one temperature for their tea. With one active temperature it is chosen for them.',
    shake: 'Members choose one shake. With one active shake it is chosen for them.',
  } as Record<Kind, string>,
  activeList: (k: Kind) => `Active ${PLURAL[k]}, in the order members see them`,
  inactiveH3: (k: Kind) => `Inactive ${PLURAL[k]}`,
  inactiveLine: 'Not offered to members or staff. Reactivate to offer again.',
  inactiveBadge: 'Inactive',
  add: (k: Kind) => `Add ${SINGULAR[k]}`,
  moveUp: (n: string) => `Move ${n} up`,
  moveUpFirst: (n: string) => `Move ${n} up, already first`,
  moveDown: (n: string) => `Move ${n} down`,
  moveDownLast: (n: string) => `Move ${n} down, already last`,
  rename: (n: string) => `Rename ${n}`,
  deactivate: (n: string) => `Deactivate ${n}`,
  reactivate: (n: string) => `Reactivate ${n}`,
  lastActive: (k: Kind) => `At least one ${SINGULAR[k]} must stay active. Add or reactivate another first.`,
  emptyKind: (k: Kind) => `No ${PLURAL[k]} yet. Add one so members can order.`,
  noActive: (k: Kind) => `No active ${PLURAL[k]}. Reactivate one or add a new one so members can order.`,
  notice: (c: string, list: string) =>
    `Members can't check in and staff can't add guests at ${c} until each list has at least one active item. Missing: ${list}.`,
  offlineLine: 'Connect to the internet to change the menu.',
  footer: 'Every change is recorded in the Audit log.',
  footerHref: '/console/audit?category=menu',
  announce: (n: string, pos: number, total: number) => `${n} moved to position ${pos} of ${total}.`,
  full: (k: Kind) =>
    `This list is full: 50 ${PLURAL[k]}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead.`,
  noCenter: 'No active centers yet. Create a center to set up its menu.',
  addConsequence: 'Members and staff can choose it as soon as it is added. It goes at the end of the list; move it after.',
  name: 'Name',
  nameHelp: '1 to 40 characters. Members see this name in the app.',
  addBtn: 'Add',
  cancel: 'Cancel',
  saving: 'Saving…',
  added: (n: string, k: Kind) => `${n} added to ${PLURAL[k]}.`,
  renameTitle: (n: string) => `Rename ${n}`,
  renameConsequence: (n: string) => `New orders show the new name. Orders already placed keep “${n}”.`,
  saveName: 'Save name',
  nothingChanged: 'Nothing changed. Edit the name first.',
  renamed: (n: string) => `Renamed to ${n}.`,
  deactivateTitle: (n: string) => `Deactivate ${n}?`,
  deactivateConsequence: (n: string, c: string) =>
    `Members and staff can no longer choose ${n} at ${c}. Orders already placed are not changed. You can reactivate it later.`,
  deactivateBtn: 'Deactivate',
  deactivated: (n: string) => `${n} deactivated. Members can no longer choose it.`,
  reactivated: (n: string) => `${n} reactivated. Members can choose it again.`,
  enterName: 'Enter a name.',
  tooLong: 'Use 40 characters or fewer.',
  dupActive: (k: Kind, n: string) => `There is already a ${SINGULAR[k]} called ${n}.`,
  dupInactive: (n: string) => `${n} is already on the list but inactive. Reactivate it instead.`,
  stateChanged: (k: Kind) => `Another admin changed the ${PLURAL[k]}. The current list is shown; check it and try again.`,
  noChange: 'No change: the menu already shows this.',
  reload: 'Reload',
  inactiveCa: (c: string) => `${c} is inactive. Menu changes are not possible.`,
  inactivePa: (c: string) => `${c} is inactive. Reactivate it before changing its menu.`,
  // audit (ux-08b §6)
  audit: {
    added: 'Menu item added',
    renamed: 'Menu item renamed',
    reordered: 'Menu order changed',
    deactivated: 'Menu item deactivated',
    reactivated: 'Menu item reactivated',
    about: 'Drinks menu',
    category: 'Menu',
  },
} as const;

/** The placeholder menu words (scripts/menu-default.ts, typed here). */
export const PLACEHOLDER: Record<Kind, string[]> = {
  tea_flavor: ['Ginger', 'Lemon', 'Peach'],
  tea_temperature: ['Hot', 'Cold'],
  shake: ['Vanilla', 'Chocolate', 'Strawberry'],
};

// ---------------------------------------------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------------------------------------------
export const LOCAL_ONLY = 'local stack only: menu writes happen only on the ephemeral stack at throwaway centers (R-T6)';
export const NEEDS_KEY = 'needs a service key (local stack or hosted dev)';

function assertThrowaway(center: { slug: string }): void {
  if (!center.slug.startsWith('e2e-tmp-')) throw new Error('menu helper: menu writes only at throwaway centers (e2e-tmp-*)');
  if (!isLocalStack()) throw new Error('menu helper: menu writes only on the local stack (R-T6)');
}

// ---------------------------------------------------------------------------------------------------------------
// Throwaway center with a menu (service role; ops_upsert_menu_item is the seed path, no audit row)
// ---------------------------------------------------------------------------------------------------------------
export type MenuItemSpec = { kind: Kind; label: string; active?: boolean; code?: string; sort?: number };
export type MenuCenter = ThrowawayCenter & { ids: Record<string, string> };

const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'item';

/** One item through `ops_upsert_menu_item` (tooling path) at a throwaway center; returns its id. */
export async function upsertMenuItem(center: ThrowawayCenter, item: MenuItemSpec & { sort: number }): Promise<string> {
  assertThrowaway(center);
  const { data, error } = await adminDb().rpc('ops_upsert_menu_item', {
    p_center_id: center.id,
    p_kind: item.kind,
    p_code: item.code ?? slug(item.label),
    p_label: item.label,
    p_sort_order: item.sort,
    p_is_active: item.active ?? true,
  });
  if (error || !data) throw new Error(`menu helper: ops_upsert_menu_item failed: ${error?.code ?? 'no id'}`);
  return String(data);
}

/**
 * A throwaway center `e2e-tmp-<runId>-<n>` with `items` (default: the placeholder menu, all active); sort orders
 * 0…n−1 per kind in list order. `ids` maps each label to its item id.
 */
export async function menuCenter(items?: MenuItemSpec[]): Promise<MenuCenter> {
  if (!isLocalStack()) throw new Error('menu helper: menuCenter is local-only (R-T6)');
  const center = await createThrowawayCenter();
  const list: MenuItemSpec[] = items ?? KINDS.flatMap((kind) => PLACEHOLDER[kind].map((label) => ({ kind, label })));
  const next: Record<Kind, number> = { tea_flavor: 0, tea_temperature: 0, shake: 0 };
  const ids: Record<string, string> = {};
  for (const it of list) {
    const sort = it.sort ?? next[it.kind]++;
    ids[it.label] = await upsertMenuItem(center, { ...it, sort });
  }
  return { ...center, ids };
}

/** The placeholder menu with some labels inactive. */
export function placeholderWith(inactive: string[]): MenuItemSpec[] {
  return KINDS.flatMap((kind) => PLACEHOLDER[kind].map((label) => ({ kind, label, active: !inactive.includes(label) })));
}

export type DbMenuRow = { id: string; kind: Kind; code: string; label: string; sort_order: number; is_active: boolean };

/** Every menu row of a center, in the console's read order (kind, sort_order, id); service role, read-only. */
export async function menuRows(centerId: string): Promise<DbMenuRow[]> {
  const { data, error } = await adminDb()
    .from('menu_items')
    .select('id,kind,code,label,sort_order,is_active')
    .eq('center_id', centerId)
    .order('kind')
    .order('sort_order')
    .order('id');
  if (error) throw new Error(`menu helper: read menu_items failed: ${error.code ?? 'error'}`);
  return (data ?? []) as DbMenuRow[];
}

/** Active labels of one kind in member order (service role). */
export async function activeLabels(centerId: string, kind: Kind): Promise<string[]> {
  return (await menuRows(centerId)).filter((r) => r.kind === kind && r.is_active).map((r) => r.label);
}

export type MenuAuditRow = { id: number; action: string; actor_id: string | null; actor_role: string; object_id: string | null; before: unknown; after: unknown };

/** `menu.*` audit rows of a center since `since` (service role), oldest first. */
export async function menuAuditRows(centerId: string, since: string): Promise<MenuAuditRow[]> {
  const { data, error } = await adminDb()
    .from('audit_events')
    .select('id,action,actor_id,actor_role,object_id,before,after')
    .eq('center_id', centerId)
    .like('action', 'menu.%')
    .gte('occurred_at', since)
    .order('id');
  if (error) throw new Error(`menu helper: read audit_events failed: ${error.code ?? 'error'}`);
  return (data ?? []) as MenuAuditRow[];
}
export const windowStart = () => new Date(Date.now() - 5_000).toISOString();

// ---------------------------------------------------------------------------------------------------------------
// "Another admin": a pool center admin calling console-admin over HTTP
// ---------------------------------------------------------------------------------------------------------------
export async function poolCenterAdmin(center: ThrowawayCenter): Promise<ThrowawayUser> {
  assertThrowaway(center);
  return createPoolMember({ role: 'center_admin', centerId: center.id });
}

export type FnAnswer = { status: number; body: Record<string, unknown> | null };

/** POSTs one `console-admin` body as `user` (own minted session; pinned to ap-south-1 like the other helpers). */
export async function consoleAdminAs(user: ThrowawayUser, body: Record<string, unknown>): Promise<FnAnswer> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('menu helper: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const token = await sessionTokenFor(user.id);
  const res = await fetch(`${url}/functions/v1/console-admin`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, apikey: anonKey, 'content-type': 'application/json', 'x-region': 'ap-south-1' },
    body: JSON.stringify({ idempotencyKey: randomUUID(), ...body }),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // reported through status/body
  }
  return { status: res.status, body: parsed };
}

/** A `menu.*` write by another admin that must succeed (throws with status/code otherwise). */
export async function otherAdmin(user: ThrowawayUser, center: MenuCenter, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  assertThrowaway(center);
  const a = await consoleAdminAs(user, { centerId: center.id, ...body });
  if (a.status !== 200 || a.body?.ok !== true) throw new Error(`menu helper: console-admin ${String(body.action)} → ${a.status} ${String(a.body?.code ?? 'non-JSON')}`);
  return a.body;
}

/** The kind's full id order (active first in member order, then inactive), as `menu.reorder` expects it. */
export async function kindOrder(centerId: string, kind: Kind): Promise<string[]> {
  return (await menuRows(centerId)).filter((r) => r.kind === kind).map((r) => r.id);
}

// ---------------------------------------------------------------------------------------------------------------
// Members, staff, visits (effects)
// ---------------------------------------------------------------------------------------------------------------
/** A pool member attached at the throwaway center by `actorId` (an admin there) with 2 credits. */
export async function poolMemberAt(center: ThrowawayCenter, actorId: string): Promise<{ user: ThrowawayUser; membershipId: string }> {
  assertThrowaway(center);
  const user = await createPoolMember();
  const membershipId = await attachPoolMember({ user, center, actorId });
  await recordPoolGrant({ membershipId, credits: 2, orderId: `E2E-MENU-${randomUUID().slice(0, 8).toUpperCase()}`, actorId });
  return { user, membershipId };
}

/**
 * The phone's menu read, re-typed from apps/mobile/src/lib/menu.ts l.9–16: `menu_items` select `id,kind,code,label`,
 * `center_id = X`, `is_active = true`, order `kind`, `sort_order` (as the member, own session, RLS).
 */
export async function memberMenuRead(user: ThrowawayUser, centerId: string): Promise<{ id: string; kind: Kind; code: string; label: string }[]> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('menu helper: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const token = await sessionTokenFor(user.id);
  const q = new URLSearchParams({ select: 'id,kind,code,label', center_id: `eq.${centerId}`, is_active: 'eq.true', order: 'kind.asc,sort_order.asc' });
  const res = await fetch(`${url}/rest/v1/menu_items?${q}`, { headers: { authorization: `Bearer ${token}`, apikey: anonKey } });
  expect(res.status, 'member menu read: 200').toBe(200);
  return (await res.json()) as { id: string; kind: Kind; code: string; label: string }[];
}

export type Selection = { teaFlavorId: string; temperatureId: string; shakeId: string };

/** `member-checkin` as the member naming `sel` (fresh key, no surprise). Returns status + body, never throws on a refusal. */
export async function checkInWith(member: ThrowawayUser, center: ThrowawayCenter, sel: Selection): Promise<FnAnswer> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('menu helper: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const token = await sessionTokenFor(member.id);
  const res = await fetch(`${url}/functions/v1/member-checkin`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, apikey: anonKey, 'content-type': 'application/json', 'x-region': 'ap-south-1' },
    body: JSON.stringify({ idempotencyKey: randomUUID(), centerSlug: center.slug, surprise: false, ...sel }),
  });
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // reported through status/body
  }
  return { status: res.status, body };
}

// ---------------------------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------------------------
export const main = (page: Page) => page.getByRole('main');
export const nav = (page: Page) => page.getByRole('navigation', { name: 'Console' });
export const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
export const region = (page: Page, kind: Kind) => main(page).getByRole('region', { name: HEADING[kind], exact: true });
export const activeOl = (page: Page, kind: Kind) => main(page).getByRole('list', { name: MCOPY.activeList(kind), exact: true });
export const pageBtn = (page: Page, name: string) => main(page).getByRole('button', { name, exact: true });
export const dialogOf = (page: Page, title: string) => page.getByRole('dialog', { name: title, exact: true });
export const toast = (page: Page, text: string) => main(page).getByRole('status').filter({ hasText: text });

/** Page guard (the first assertion of every case): until B8's code `/console/menu` is a 404 without the h1. */
export async function guardMenu(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: MCOPY.h1, exact: true }), '08-B menu page not built').toBeVisible();
}

export async function openMenu(page: Page): Promise<void> {
  await page.goto(MENU_PATH);
  await guardMenu(page);
}

/** PA (or CA) page for a throwaway center: sets the active-center cookie, then opens the menu. */
export async function openMenuAt(page: Page, context: BrowserContext, centerId: string): Promise<void> {
  await setActiveCenter(context, centerId);
  await openMenu(page);
}

/** The kind's active list holds exactly `labels`, in order (each row found by its "Rename {name}" button). */
export async function expectActive(page: Page, kind: Kind, labels: string[]): Promise<void> {
  const ol = activeOl(page, kind);
  await expect(ol, `${kind}: active list`).toBeVisible();
  await expect(ol.locator(':scope > li'), `${kind}: ${labels.length} active rows`).toHaveCount(labels.length);
  for (let i = 0; i < labels.length; i++) {
    await expect(ol.locator(':scope > li').nth(i).getByRole('button', { name: MCOPY.rename(labels[i]!), exact: true }), `${kind}: row ${i + 1} is ${labels[i]}`).toHaveCount(1);
  }
}

/** Server-action POSTs (`next-action` header) sent by the page. */
export function watchActions(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) seen.push(r);
  });
  return seen;
}

/** Holds every server-action POST to /console/menu until `release()` (UX-AC-B14). */
export async function holdActions(page: Page): Promise<{ held: Request[]; release: () => void }> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const held: Request[] = [];
  await page.route('**/console/menu**', async (route) => {
    const req = route.request();
    if (req.method() === 'POST' && req.headers()['next-action'] !== undefined) {
      held.push(req);
      await gate;
    }
    await route.fallback();
  });
  return { held, release: () => release() };
}

/** Write controls of the page (Add / Move / Rename / Deactivate / Reactivate). */
export const writeControls = (page: Page) =>
  main(page).getByRole('button', { name: /^(Add (tea flavor|tea temperature|shake)|Move .+ (up|down)(, already (first|last))?|Rename .+|Deactivate .+|Reactivate .+)$/ });

/** Every write control carries aria-disabled="true". */
export async function expectAllWritesDisabled(page: Page, what: string): Promise<void> {
  const controls = writeControls(page);
  const n = await controls.count();
  expect(n, `${what}: write controls found`).toBeGreaterThan(0);
  const enabled: string[] = [];
  for (let i = 0; i < n; i++) {
    if ((await controls.nth(i).getAttribute('aria-disabled')) !== 'true') enabled.push((await controls.nth(i).getAttribute('aria-label')) ?? `#${i}`);
  }
  expect(enabled, `${what}: every write control aria-disabled`).toEqual([]);
}

/**
 * A real mouse click on a control that must be aria-disabled (ux-08b: aria-disabled, never native `disabled`).
 * Asserts aria-disabled="true" first, then clicks with `force: true`: Playwright's actionability check counts
 * aria-disabled as "not enabled" and would retry until the test timeout, so the press is forced. The caller still
 * asserts that nothing was sent, nothing changed and no dialog opened.
 */
export async function pressAriaDisabled(control: Locator, what: string): Promise<void> {
  await expect(control, `${what}: aria-disabled before the press`).toHaveAttribute('aria-disabled', 'true');
  await control.click({ force: true });
}

// ---------------------------------------------------------------------------------------------------------------
// Audit log page reads
// ---------------------------------------------------------------------------------------------------------------
const AUDIT_HEADERS = ['Time', 'Who', 'Action', 'About', 'Reason', 'Details'] as const;
export type AuditEntry = Record<(typeof AUDIT_HEADERS)[number], string>;
const normText = (t: string) => t.replace(/\s+/g, ' ').trim();

/** Visible audit entries (≥ 768 px), cells mapped by the 07 header list (audit-log.spec.ts pattern). */
export async function auditEntries(page: Page): Promise<AuditEntry[]> {
  const rows = page.getByTestId('audit-entry').locator('visible=true');
  const n = await rows.count();
  const out: AuditEntry[] = [];
  for (let i = 0; i < n; i++) {
    const cells = (await rows.nth(i).locator(':scope > th, :scope > td').allInnerTexts()).map(normText);
    out.push(Object.fromEntries(AUDIT_HEADERS.map((h, k) => [h, cells[k] ?? ''])) as AuditEntry);
  }
  return out;
}

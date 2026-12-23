// 12 plan S7 (W-PAGE): shared test helpers for platform-admins.spec.ts and platform-admins-a11y.spec.ts (spec Test
// strategy §1, §7; ux.md §2–§4, §6, §8). Test-only.
// Data rules (spec Test strategy §1, plan T-2 / Risk 6):
// - The fixture platform admin +91 90000 00004 is NEVER changed: no remove, reset, PIN write or revoke. In L cases it
//   is never the acting admin either: the acting viewer is a throwaway platform admin signed in by the test.
// - Every platform admin a test creates, removes, resets or makes pending is a deletable +91 90000 5xxxx throwaway
//   (admin-db createThrowawayUser, run ledger, deleted by afterAll / global-teardown; `role_assignments.user_id`
//   cascades). Their platform_admin rows are inserted by the service role (setup tooling, spec R-1).
// - `restorePlatformAdmins()` revokes only active platform_admin rows whose user is a +91 90000 5xxxx account (this
//   run's throwaways or accounts added through the console in this run); it refuses outside the local stack.
// Copy is typed from ux.md §6, never imported from source.
import { expect, type Browser, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { BCRYPT_COST } from '@wp/domain';
import fs from 'node:fs';
// bcryptjs is a root devDependency (as in admin-db.ts).
import bcrypt from 'bcryptjs';
import { STORAGE } from '../global-setup';
import { FIXTURE_PIN, PHONES, signInPaced } from '../helpers';
import {
  adminDb,
  createThrowawayUser,
  fixtureUserId,
  ledgerPath,
  pinLoginBudget,
  runId,
  throwawayPhone,
  trackUserByPhone,
  type ThrowawayUser,
} from './admin-db';
import { isLocalStack } from './local-sql';

export const PAGE = '/console/platform-admins';
export const AUDIT_HREF = '/console/audit?scope=platform&category=role';
export const CAP = 3;
export const FIXTURE_PA_NAME = 'E2E Platform Admin';
export const THROWAWAY_PHONE = /^\+91900005\d{4}$/;

export const COPY = {
  nav: 'Platform admins',
  title: 'Platform admins · Wellness Pass',
  eyebrow: 'Network',
  h1: 'Platform admins',
  intro:
    "Platform admins can create centers, assign center admins and change network settings at every center. Keep at least two, so one can reset the other's PIN.",
  count: (n: number) => `${n} of 3 platform admins`,
  add: '+ Add platform admin',
  capReason: 'You can have up to 3 platform admins. Remove one to add another.',
  offlineReason: 'Connect to the internet to make changes.',
  onlyYou: "You're the only platform admin. Add a second one so someone can reset your PIN if you're locked out.",
  caption: 'Platform admins',
  headers: ['Name', 'Phone', 'Status', 'Since', 'Added by', 'Actions'],
  you: 'You',
  initialSetup: 'Initial setup',
  former: 'A former platform admin',
  ownActions: 'Another platform admin can change your access.',
  resetFor: (name: string) => `Reset PIN for ${name}`,
  removeFor: (name: string) => `Remove ${name}`,
  auditLink: 'Past changes are listed in the Audit log.',
  footer: 'Changes take effect at once. Nobody is notified: tell the person yourself.',
  readError: "We couldn't load the platform admins.",
  tryAgain: 'Try again',
  // Add dialog (§3)
  addTitle: 'Add platform admin',
  addConsequence: 'They will be able to manage every center. Check their phone in person before you add them.',
  nameLabel: 'Full name',
  nameHelp: 'Used only if this phone is new to Wellness Pass. An existing account keeps its name.',
  phoneLabel: 'Phone',
  pinLabel: 'Temporary PIN',
  pinHelp: "Used only if this phone is new to Wellness Pass. Hand it over in person. They must change it at first sign-in. It doesn't expire.",
  newSuggestion: 'New suggestion',
  reasonLabel: 'Reason',
  continue: 'Continue',
  cancel: 'Cancel',
  confirmTitle: (name: string) => `Make ${name} a platform admin?`,
  confirmConsequence:
    'They can then create and change centers, assign center admins, reset PINs and change network settings, at every center. If this phone already has a Wellness Pass account, they keep their name and PIN. This is recorded in the audit log.',
  reasonEcho: (reason: string) => `Reason: ${reason}`,
  make: 'Make platform admin',
  adding: 'Adding…',
  back: 'Back',
  successNew: (name: string) => `${name} is now a platform admin.`,
  successNewNote: 'They sign in to the console with this phone and PIN.',
  successExisting: (name: string) => `${name} is now a platform admin. They keep their current PIN.`,
  successExistingNote: 'They sign in to the console with their usual phone and PIN.',
  handOver: "Hand over this temporary PIN in person. It won't be shown again. They must change it at first sign-in.",
  done: 'Done',
  addedToast: (name: string) => `${name} added as a platform admin.`,
  alreadyPa: 'This phone already belongs to a platform admin.',
  cap: 'There are already 3 platform admins. Remove one before adding another.',
  reload: 'Reload',
  // Remove (§4a)
  removeTitle: (name: string) => `Remove ${name} as a platform admin?`,
  removeConsequence:
    'They lose platform admin access at once. Their account, their PIN and any roles they have at centers stay as they are. This is recorded in the audit log.',
  remove: 'Remove',
  removing: 'Removing…',
  removedToast: (name: string) => `${name} is no longer a platform admin.`,
  notFound: (name: string) => `${name} is no longer a platform admin. The list has been refreshed.`,
  alreadyRemoved: (name: string) => `${name} was already removed.`,
  // Reset (§4b)
  resetTitle: (name: string) => `Reset PIN for ${name}?`,
  resetConsequence:
    'Their current PIN stops working and they are signed out everywhere. They sign in with this temporary PIN and must change it. The same PIN is used at any center where they are staff or a member.',
  reset: 'Reset PIN',
  saving: 'Saving…',
  resetPanel: (name: string) => `New temporary PIN for ${name}`,
  lockoutCleared: 'Any lockout is cleared.',
  // Reused 02 copy
  fix: (k: number) => `Fix ${k} field${k === 1 ? '' : 's'} to continue.`,
  errName: 'Enter their full name (up to 80 characters).',
  errPhone: 'Enter a 10-digit Indian mobile number.',
  errReason: 'Enter a reason (at least 3 characters).',
  forbidden: "You don't have permission to do this. Reload the page to see your current access.",
  accessChanged: 'Your access changed. Please sign in again.',
  // Audit labels (ux §5, L-1..L-4)
  auditLabels: [
    'Platform admin added (new account)',
    'Platform admin added (existing account)',
    'Platform admin removed',
    'Platform admin PIN reset',
  ],
} as const;

export const LOCAL_ONLY = 'local stack only: platform-admin writes and throwaway platform admins never run on hosted (spec Test strategy §1, R-4)';

/** A full test-range number (every phone on test stacks is +91 90000 xxxxx); the masked `•••••• 1234` never matches. */
export const FULL_PHONE = /(?<!\d)90000\s?\d{5}(?!\d)/;
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export const masked = (e164: string) => `+91 •••••• ${e164.slice(-4)}`;
export const srPhone = (e164: string) => `phone ending ${e164.slice(-4).split('').join(' ')}`;

// ---------------------------------------------------------------------------------------------------------------
// Service-role reads and setup (local stack and hosted dev reads; writes local only)

export type ActivePa = { assignmentId: string; userId: string; createdAt: string; phone: string; name: string };

/** Active platform_admin rows, oldest first (created_at, id), with phone and display name (service role). */
export async function activePlatformAdmins(): Promise<ActivePa[]> {
  const db = adminDb();
  const { data, error } = await db
    .from('role_assignments')
    .select('id, user_id, created_at')
    .eq('role', 'platform_admin')
    .is('revoked_at', null)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(`platform-admins: read active platform admins failed: ${error.message}`);
  const rows = data ?? [];
  if (!rows.length) return [];
  const ids = rows.map((r) => String(r.user_id));
  const p = await db.from('profiles').select('id, display_name, phone_e164').in('id', ids);
  if (p.error) throw new Error(`platform-admins: read profiles failed: ${p.error.message}`);
  const byId = new Map((p.data ?? []).map((r) => [String(r.id), r]));
  return rows.map((r) => {
    const prof = byId.get(String(r.user_id));
    return {
      assignmentId: String(r.id),
      userId: String(r.user_id),
      createdAt: String(r.created_at),
      phone: String(prof?.phone_e164 ?? ''),
      name: String(prof?.display_name ?? ''),
    };
  });
}

function requireLocal(what: string): void {
  if (!isLocalStack()) throw new Error(`platform-admins: ${what} refused (local stack only)`);
}

/** Inserts an active platform_admin row for a 5xxxx throwaway (never the fixture); `createdBy` defaults to null. */
export async function insertPlatformAdminRow(userId: string, createdBy: string | null = null): Promise<string> {
  requireLocal('insert platform_admin row');
  const { data: prof, error: pe } = await adminDb().from('profiles').select('phone_e164').eq('id', userId).single();
  if (pe || !prof || !THROWAWAY_PHONE.test(String(prof.phone_e164))) {
    throw new Error('platform-admins: platform_admin rows are inserted for +91 90000 5xxxx throwaways only');
  }
  const { data, error } = await adminDb()
    .from('role_assignments')
    .insert({ user_id: userId, role: 'platform_admin', center_id: null, created_by: createdBy })
    .select('id')
    .single();
  if (error || !data) throw new Error(`platform-admins: insert platform_admin failed: ${error?.message ?? 'no row'}`);
  return String(data.id);
}

/** A throwaway platform admin (5xxxx, fixture PIN, tracked for deletion). `pending` flags a forced PIN change. */
export async function throwawayPa(o: { pending?: boolean; createdBy?: string | null } = {}): Promise<ThrowawayUser & { assignmentId: string }> {
  requireLocal('throwaway platform admin');
  const u = await createThrowawayUser();
  const assignmentId = await insertPlatformAdminRow(u.id, o.createdBy ?? null);
  if (o.pending) {
    const { error } = await adminDb().from('auth_pins').update({ must_change_pin: true }).eq('user_id', u.id);
    if (error) throw new Error(`platform-admins: flag pending failed: ${error.message}`);
  }
  return { ...u, assignmentId };
}

/** Revokes one platform_admin row of a 5xxxx throwaway; revoked_at = max(created_at, now) (S3 determinism rule). */
export async function revokeThrowawayPa(assignmentId: string): Promise<void> {
  requireLocal('revoke platform_admin row');
  const db = adminDb();
  const { data, error } = await db
    .from('role_assignments')
    .select('id, user_id, created_at, role, revoked_at')
    .eq('id', assignmentId)
    .single();
  if (error || !data) throw new Error(`platform-admins: read assignment failed: ${error?.message ?? 'no row'}`);
  if (data.role !== 'platform_admin') throw new Error('platform-admins: not a platform_admin row');
  if (data.revoked_at !== null) return;
  const { data: prof } = await db.from('profiles').select('phone_e164').eq('id', String(data.user_id)).single();
  if (!prof || !THROWAWAY_PHONE.test(String(prof.phone_e164))) throw new Error('platform-admins: refusing to revoke a non-throwaway platform admin');
  const at = new Date(Math.max(Date.parse(String(data.created_at)) + 1, Date.now())).toISOString();
  const up = await db.from('role_assignments').update({ revoked_at: at }).eq('id', assignmentId).is('revoked_at', null);
  if (up.error) throw new Error(`platform-admins: revoke failed: ${up.error.message}`);
}

/**
 * Restores the active platform-admin set to the non-throwaway baseline: revokes every active platform_admin row whose
 * user is a +91 90000 5xxxx account (tracking it for deletion). Never touches any other row. Returns the remaining set.
 */
export async function restorePlatformAdmins(keep: readonly string[] = []): Promise<ActivePa[]> {
  requireLocal('restore platform admins');
  for (const pa of await activePlatformAdmins()) {
    if (!THROWAWAY_PHONE.test(pa.phone) || keep.includes(pa.assignmentId)) continue;
    await trackUserByPhone(pa.phone);
    await revokeThrowawayPa(pa.assignmentId);
  }
  const left = await activePlatformAdmins();
  expect(
    left.filter((p) => THROWAWAY_PHONE.test(p.phone)).map((p) => p.assignmentId).sort(),
    'only the kept throwaway platform admins stay active',
  ).toEqual([...keep].sort());
  return left;
}

/**
 * A throwaway platform admin that the test deletes itself (AC-10 `not_found`: target deleted before submit). Recorded
 * only in the run ledger (global-teardown skips users already gone), never in admin-db's in-memory delete list, so
 * no afterAll tries to delete it twice.
 */
export async function ledgerOnlyThrowawayPa(): Promise<ThrowawayUser & { assignmentId: string }> {
  requireLocal('ledger-only throwaway');
  const admin = adminDb();
  const phoneE164 = throwawayPhone();
  const res = await admin.auth.admin.createUser({ phone: phoneE164, phone_confirm: true });
  if (res.error || !res.data.user) throw new Error(`platform-admins: createUser failed: ${res.error?.message ?? 'no user'}`);
  const id = res.data.user.id;
  fs.appendFileSync(ledgerPath('users'), `${id}\n`);
  const upd = await admin.auth.admin.updateUserById(id, { email: `u-${id}@users.wellnesspass.invalid`, email_confirm: true });
  if (upd.error) throw new Error(`platform-admins: set synthetic email failed: ${upd.error.message}`);
  const name = `E2E Tmp PA ${runId()} ${Math.floor(Math.random() * 9000) + 1000}`;
  const p1 = await admin.from('profiles').insert({ id, display_name: name, phone_e164: phoneE164 });
  if (p1.error) throw new Error(`platform-admins: insert profile failed: ${p1.error.message}`);
  const p2 = await admin.from('auth_pins').insert({ user_id: id, pin_hash: bcrypt.hashSync(FIXTURE_PIN, BCRYPT_COST) });
  if (p2.error) throw new Error(`platform-admins: insert auth_pins failed: ${p2.error.message}`);
  const assignmentId = await insertPlatformAdminRow(id);
  return { id, phoneE164, local: phoneE164.slice(3), name, assignmentId };
}

/** Deletes a ledger-only throwaway now (its role rows cascade). */
export async function deleteLedgerOnlyUser(userId: string): Promise<void> {
  requireLocal('delete ledger-only throwaway');
  const { data } = await adminDb().from('profiles').select('phone_e164').eq('id', userId).single();
  if (!data || !THROWAWAY_PHONE.test(String(data.phone_e164))) throw new Error('platform-admins: refusing to delete a non-throwaway user');
  const { error } = await adminDb().auth.admin.deleteUser(userId);
  if (error) throw new Error(`platform-admins: delete user failed: ${error.message}`);
}

/** Local precondition: the baseline is exactly the fixture platform admin (the ephemeral stack's seed). */
export async function expectFixtureOnlyBaseline(): Promise<ActivePa> {
  const base = await restorePlatformAdmins();
  const fixtureId = await fixtureUserId(PHONES.platformAdmin);
  expect(base.map((p) => p.userId), 'precondition: the only active platform admin is the fixture …0004').toEqual([fixtureId]);
  return base[0]!;
}

export async function mustChangePinOf(userId: string): Promise<boolean> {
  const { data, error } = await adminDb().from('auth_pins').select('must_change_pin').eq('user_id', userId).single();
  if (error || !data) throw new Error(`platform-admins: read auth_pins failed: ${error?.message ?? 'no row'}`);
  return Boolean(data.must_change_pin);
}

export type PaAudit = { action: string; actor_id: string | null; actor_role: string; center_id: string | null; reason: string | null; object_id: string | null };

/** Audit rows written by `actorId` since `sinceIso` (service role), oldest first. */
/**
 * Audit watermark (S7 fix): the highest audit_events id that exists right now (0 if none). Taken at the start of a
 * case, it bounds `auditBy` to the rows written after it, so a previous case's row by the same viewer (a time window
 * caught AC-3's and AC-9's rows) never leaks in, while every row the actor writes during the case still counts.
 * Workers: 1 and identity ids, so an id above the mark was written after the mark was taken.
 */
export async function auditMark(): Promise<number> {
  const { data, error } = await adminDb().from('audit_events').select('id').order('id', { ascending: false }).limit(1);
  if (error) throw new Error(`platform-admins: read audit watermark failed: ${error.message}`);
  return data && data.length ? Number(data[0]!.id) : 0;
}

/** Every audit row by `actorId` with id above `mark` (from `auditMark()`), in id order. */
export async function auditBy(actorId: string, mark: number): Promise<PaAudit[]> {
  const { data, error } = await adminDb()
    .from('audit_events')
    .select('action, actor_id, actor_role, center_id, reason, object_id')
    .eq('actor_id', actorId)
    .gt('id', mark)
    .order('id');
  if (error) throw new Error(`platform-admins: read audit_events failed: ${error.message}`);
  return (data ?? []) as PaAudit[];
}
export const paReason = (what: string) => `E2E pa ${what}`;

// ---------------------------------------------------------------------------------------------------------------
// Signed-in throwaway viewer (one paced pin-login call each)

export type Viewer = { user: ThrowawayUser & { assignmentId: string }; context: BrowserContext };

/** A throwaway platform admin signed in through the console form in a fresh context (bypass cookie only). */
export async function signedInThrowawayPa(browser: Browser, o: { centerAdminAt?: string } = {}): Promise<Viewer> {
  const user = await throwawayPa();
  if (o.centerAdminAt) {
    const { error } = await adminDb().from('role_assignments').insert({ user_id: user.id, role: 'center_admin', center_id: o.centerAdminAt });
    if (error) throw new Error(`platform-admins: center_admin row failed: ${error.message}`);
  }
  const context = await browser.newContext({ storageState: STORAGE });
  const page = await context.newPage();
  const outcome = await signInPaced(page, user.local, pinLoginBudget);
  expect(outcome, 'throwaway platform admin signs in').toBe('console');
  await page.close();
  return { user, context };
}

// ---------------------------------------------------------------------------------------------------------------
// Page helpers

export const main = (page: Page) => page.getByRole('main');
export const nav = (page: Page) => page.getByRole('navigation', { name: 'Console' });
export const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
export const table = (page: Page) => main(page).getByRole('table', { name: COPY.caption });
export const rowOf = (page: Page, name: string) => table(page).getByRole('row').filter({ hasText: name });
export const addButton = (page: Page) => main(page).getByRole('button', { name: COPY.add, exact: true });
export const openDialog = (page: Page) => page.locator('dialog[open]');
export const dialogAlert = (page: Page, text: string) => openDialog(page).getByRole('alert').filter({ hasText: text });
export const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

/** Asserts the page guard first: "12 platform-admins page not built" until S7's code lands (404 before). */
export async function guardPage(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: COPY.h1, exact: true }), '12 platform-admins page not built (h1 "Platform admins")').toBeVisible();
}

export async function openPage(page: Page): Promise<void> {
  await page.goto(PAGE);
  await guardPage(page);
}

/** Server-action POSTs (`next-action` header) sent by the page. */
export function watchActions(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.headers()['next-action'] !== undefined) seen.push(r);
  });
  return seen;
}

/** Fills step 1 of the Add dialog; returns the suggested (prefilled) temporary PIN. */
export async function fillAddStep1(page: Page, v: { name: string; local: string; reason: string }): Promise<string> {
  const d = openDialog(page);
  await d.getByLabel(COPY.nameLabel, { exact: true }).fill(v.name);
  await d.getByLabel(COPY.phoneLabel, { exact: true }).fill(v.local);
  await d.getByLabel(COPY.reasonLabel, { exact: true }).fill(v.reason);
  const pin = await d.getByLabel(COPY.pinLabel, { exact: true }).inputValue();
  expect(pin, 'Temporary PIN prefilled with a 6-digit suggestion').toMatch(/^\d{6}$/);
  return pin;
}

/** Text of the elements named by an element's aria-describedby. */
export async function describedText(loc: Locator): Promise<string> {
  return loc.evaluate((el) =>
    (el.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' | '),
  );
}

/** Cell texts (th + td, innerText) of the table row holding `name`. */
export async function rowCells(page: Page, name: string): Promise<string[]> {
  const row = rowOf(page, name);
  await expect(row, `one table row for ${name}`).toHaveCount(1);
  return row.evaluate((tr) => Array.from(tr.querySelectorAll('th, td')).map((c) => (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
}

/** formatAdded (StaffTable): "23 Dec 2026", Asia/Kolkata. */
export const sinceText = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** True when the focused element is `loc` or inside it. */
export async function holdsFocus(loc: Locator): Promise<boolean> {
  return loc.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
}

/**
 * Overflow diagnostic (S7 fix, UX-AC-17): the deepest visible elements whose right edge passes the viewport, each as
 * `tag.classes right=… w=… text="…" in <ancestor path>`, for the "no horizontal scroll" failure message. Digit runs of
 * 5+ are masked, so no phone can reach the log. Empty string when nothing overflows.
 */
export async function overflowCulprits(page: Page): Promise<string> {
  return page.evaluate(() => {
    const cw = document.documentElement.clientWidth;
    const over = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > cw + 0.5;
    };
    const label = (el: Element) => {
      const role = el.getAttribute('role') ?? el.getAttribute('aria-label');
      const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 5).join('.');
      return `${el.tagName.toLowerCase()}${role ? `[${role}]` : ''}${cls ? `.${cls}` : ''}`;
    };
    const out: string[] = [];
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (!over(el) || Array.from(el.children).some(over)) continue;
      const r = el.getBoundingClientRect();
      const path: string[] = [];
      for (let a = el.parentElement; a && a !== document.body && path.length < 5; a = a.parentElement) path.push(label(a));
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40).replace(/\d{5,}/g, '#');
      out.push(`${label(el)} right=${Math.round(r.right)} w=${Math.round(r.width)} text="${text}" in ${path.join(' < ')}`);
      if (out.length >= 8) break;
    }
    return out.join(' | ');
  });
}

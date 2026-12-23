// 07-A step A9 (batch WB): the console audit page `/console/audit` (AC-14, UX-AC-13 (pw half), UX-AC-14, UX-AC-15,
// UX-AC-16 (pw), UX-AC-18, UX-AC-19, UX-AC-20 (empty, no match, past the last page), UX-AC-21; spec UX §2, API "Audit
// read", A-4 (a): scopes = active center + "Platform (no center)" for platform admins, no "All centers", no Center
// column; A-8 (a): reasons shown with phone-like digits masked).
// First assertion of every test (plan A9): the guard `heading "Audit log"` ("07 audit page not built"); the page is a
// 404 until A9's code, so every test is red on that guard and nothing else.
// Viewers:
// - a pool center admin (CA, +91 90000 6xxxx–9xxxx, never deleted, D-38) of throwaway center X only, signed in through
//   the console form (paced pin-login, 4 calls in this file);
// - fixture platform admin …0004 (auth.setup storageState, 0 pin-login calls) with wp_active_center set per test;
// - fixture center admin …0003 at E2E Center, read-only (hosted paging, N).
// Data (service key; local stack and hosted dev only; skipped on staging): X = throwaway center with the test menu;
// member M (pool) attached by the CA, a grant, two check-ins through the real `member-checkin`, a staff cancel+refund
// (`queue-action`, reason "Member left"), a staff cancel without refund then a staff refund (`credit.refunded`), an
// adjustment +2 and a pause by the CA. Y = a second throwaway center with its own member, grant and pause written by
// the PA (reason marker `E2E audit <runId> Y …`): never visible from X. Overlap/gap checks use per-run order refs and
// reason markers, never ids, so no id is ever rendered.
// L only (local stack): paging with 60 writes (UX-AC-19, T-6), PA with no active centers (UX-AC-13), day-close row
// (UX-AC-16, timezone trick), Platform scope with a settings change (UX-AC-21). N (hosted): read-only paging at E2E
// Center as the fixture CA. Not @smoke: writes data.
// Testability IDs (tester list, builder adds): `audit-entry` (each `<tr>` / `<li>` entry), `audit-result-line`,
// `audit-empty`, `audit-load-error` (not used here: the read error is covered by audit-query.test.ts).
import { PRIVACY_NOTICE_VERSION, formatToken } from '@wp/domain';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { FIXTURE_PIN, PHONES, signInPaced, storageFor } from './helpers';
import {
  activeCenterIds,
  adjustPoolCredits,
  adminDb,
  attachPoolMember,
  createPoolMember,
  createGuestVisit,
  createThrowawayCenter,
  deactivateThrowawayCenters,
  endGuestVisit,
  fixtureUserId,
  hasServiceKey,
  pinLoginBudget,
  recordPoolGrant,
  recordPoolGrants,
  runId,
  setCentersActive,
  setPoolMembershipStatus,
  type ThrowawayCenter,
  type ThrowawayUser,
} from './test-utils/admin-db';
import { checkIn, checkinCenter, sessionTokenFor, type CheckInCenter, type CheckInMember } from './test-utils/checkin';
import { cancelWithRefund, freshPoolStaff, postQueueAction } from './test-utils/queue-action';

const NEEDS_KEY = 'needs a service key for throwaway centers, pool accounts and their writes (local and dev only)';
const BASE_URL = process.env.WP_BASE_URL ?? 'http://localhost:3000';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL);
const LOCAL_ONLY = 'local stack only (spec Test strategy §3a, T-6)';

const DOT = ' · ';
const ARROW = ' → ';
const DASH = '—';
const HEADERS = ['Time', 'Who', 'Action', 'About', 'Reason', 'Details'] as const;
type Header = (typeof HEADERS)[number];
type Entry = Record<Header, string>;

const COPY = {
  introCenter: (c: string) => `Who changed what at ${c}, newest first. Entries can't be edited or deleted.`,
  introPlatform: "Platform changes that belong to no center, newest first. Entries can't be edited or deleted.",
  empty: (c: string) => `Nothing recorded at ${c} yet. Changes made in the console and at the counter appear here.`,
  noMatch: 'No entries match these filters.',
  toBeforeFrom: 'The end date must be on or after the start date.',
  platformOption: 'Platform (no center)',
  older: 'Older entries →',
  newer: '← Newer entries',
};

const TIME = /^\d{1,2} [A-Z][a-z]{2,3} \d{4}, \d{1,2}:\d{2}\s?(am|pm)$/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const UUID_G = new RegExp(UUID.source, 'gi');
/** UX-AC-15 phone regex, anchored so it never matches inside a longer digit run. */
const PHONE_AC15 = /(?<!\d)\+?91[ -]?\d{5}[ -]?\d{5}(?!\d)/;
const TEST_RANGE = /90000[\s.-]?\d{5}/;

const norm = (t: string) => t.replace(/\s+/g, ' ').trim();

// ---------- locators ----------

const main = (page: Page) => page.getByRole('main');
const nav = (page: Page) => page.getByRole('navigation');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const entries = (page: Page) => page.getByTestId('audit-entry').locator('visible=true');
const resultLine = (page: Page) => page.getByTestId('audit-result-line');
const emptyText = (page: Page) => page.getByTestId('audit-empty').locator('visible=true');
const link = (page: Page, name: string) => main(page).getByRole('link', { name, exact: true });

/** Plan A9 guard: the first assertion of every test. */
async function guard(page: Page) {
  await expect(page.getByRole('heading', { name: 'Audit log' }), '07 audit page not built').toBeVisible();
}

async function setActiveCenterCookie(context: BrowserContext, value: string) {
  const u = new URL(BASE_URL);
  await context.clearCookies({ name: 'wp_active_center' });
  await context.addCookies([
    { name: 'wp_active_center', value, domain: u.hostname, path: '/console', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' },
  ]);
}

async function openAudit(page: Page, query = '') {
  const path = `/console/audit${query}`;
  const res = await page.goto(path);
  expect(res?.status(), `${path} status`).toBe(200);
  await expect(h1(page)).toHaveText('Audit log');
  return res!;
}

/** Visible entries of the table (≥ 768 px), cells mapped by the exact header list. */
async function tableEntries(page: Page): Promise<Entry[]> {
  const headers = (await main(page).locator('table thead th').allInnerTexts()).map(norm);
  expect(headers, 'table headers = Time · Who · Action · About · Reason · Details (no Center column, A-4 (a))').toEqual([...HEADERS]);
  const rows = entries(page);
  const n = await rows.count();
  const out: Entry[] = [];
  for (let i = 0; i < n; i++) {
    const cells = (await rows.nth(i).locator(':scope > th, :scope > td').allInnerTexts()).map(norm);
    expect(cells.length, `entry ${i}: one cell per header`).toBe(HEADERS.length);
    out.push(Object.fromEntries(HEADERS.map((h, k) => [h, cells[k]!])) as Entry);
  }
  return out;
}

const actions = (es: Entry[]) => es.map((e) => e.Action);
const orderRef = (e: Entry) => /order (\S+)/.exec(e.Details)?.[1] ?? null;

/** Center-local "YYYY-MM-DD" of now. */
function today(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function dayBefore(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function centerTimezone(centerId: string): Promise<string> {
  const { data, error } = await adminDb().from('centers').select('timezone').eq('id', centerId).single();
  if (error || !data) throw new Error(`audit-log: read center timezone failed: ${error?.message ?? 'no row'}`);
  return String(data.timezone);
}

async function setCenterTimezone(centerId: string, tz: string) {
  const { error } = await adminDb().from('centers').update({ timezone: tz }).eq('id', centerId);
  if (error) throw new Error(`audit-log: set timezone ${tz} failed: ${error.message}`);
}

/** member-checkin with the member's own session, without checkIn()'s "no active visit" pre-check (UX-AC-16 L). */
async function checkInOverStaleVisit(m: CheckInMember): Promise<void> {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('audit-log: SUPABASE_URL / SUPABASE_ANON_KEY not set');
  const token = await sessionTokenFor(m.user.id);
  const res = await fetch(`${url}/functions/v1/member-checkin`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, apikey: anonKey, 'content-type': 'application/json', 'x-region': 'ap-south-1' },
    body: JSON.stringify({ idempotencyKey: randomUUID(), centerSlug: m.center.slug, surprise: false, ...m.center.menu }),
  });
  const body = (await res.json().catch(() => null)) as { ok?: boolean; code?: string } | null;
  if (res.status !== 200 || !body?.ok) throw new Error(`audit-log: member-checkin over a stale visit → ${res.status} ${body?.code ?? 'non-JSON'}`);
}

// ---------- the shared world: X (CA's center) and Y (another center) ----------

type World = {
  x: CheckInCenter;
  y: ThrowawayCenter;
  ca: ThrowawayUser;
  staff: ThrowawayUser;
  member: ThrowawayUser;
  membershipId: string;
  paId: string;
  tokens: [string, string];
  grantRef: string;
  adjustReason: string;
  pauseReason: string;
  yMember: ThrowawayUser;
  yGrantRef: string;
  yMarker: string;
  /** UUID ids that must never reach the page HTML/RSC (membership id allowed only inside member-link hrefs). */
  forbiddenIds: string[];
  /** bigint `audit_events.id`s of X's rows: never in main's visible text or accessible names (UX-AC-15). */
  auditIds: string[];
};

let worldP: Promise<World> | null = null;
function world(): Promise<World> {
  worldP ??= buildWorld().catch((e) => {
    worldP = null;
    throw e;
  });
  return worldP;
}

async function buildWorld(): Promise<World> {
  const rid = runId();
  const paId = await fixtureUserId(PHONES.platformAdmin);
  const x = await checkinCenter();
  const y = await createThrowawayCenter();
  const ca = await createPoolMember({ role: 'center_admin', centerId: x.id });
  const staff = await freshPoolStaff(x);
  const member = await createPoolMember();

  // Oldest first: attach, grant, check-in 1, cancel+refund, check-in 2, cancel (no refund), refund, adjust, pause.
  const membershipId = await attachPoolMember({ user: member, center: x, actorId: ca.id });
  const grantRef = `E2E-AUDIT-${rid}-G`;
  await recordPoolGrant({ membershipId, credits: 5, orderId: grantRef, actorId: ca.id });
  const m: CheckInMember = { user: member, membershipId, center: x };
  const v1 = await checkIn(m);
  await cancelWithRefund({ staff, visitId: v1.visitId, reason: 'Member left' });
  const v2 = await checkIn(m);
  const cancel = await postQueueAction(staff, { action: 'cancel', idempotencyKey: randomUUID(), visitId: v2.visitId, reason: 'Member left', refund: false });
  if (cancel.status !== 200 || cancel.body?.ok !== true) throw new Error(`audit-log: cancel → ${cancel.status} ${String(cancel.body?.code)}`);
  const refund = await postQueueAction(staff, { action: 'refund', idempotencyKey: randomUUID(), visitId: v2.visitId, reason: 'Member left' });
  if (refund.status !== 200 || refund.body?.ok !== true) throw new Error(`audit-log: refund → ${refund.status} ${String(refund.body?.code)}`);
  const adjustReason = `E2E adjust ${rid} audit 1`;
  await adjustPoolCredits({ membershipId, quantity: 2, reason: adjustReason, actorId: ca.id });
  const pauseReason = `E2E audit ${rid} 1 pause`;
  await setPoolMembershipStatus({ membershipId, status: 'paused', reason: pauseReason, actorId: ca.id });

  // Y: written by the PA; never visible from X.
  const yMarker = `E2E audit ${rid} Y`;
  const yMember = await createPoolMember();
  const yMembershipId = await attachPoolMember({ user: yMember, center: y, actorId: paId });
  const yGrantRef = `E2E-AUDIT-${rid}-Y`;
  await recordPoolGrant({ membershipId: yMembershipId, credits: 3, orderId: yGrantRef, actorId: paId });
  await setPoolMembershipStatus({ membershipId: yMembershipId, status: 'paused', reason: `${yMarker} pause`, actorId: paId });

  // Ids of X's objects and audit rows (service role), for the UX-AC-15 scan.
  const db = adminDb();
  const ledger = await db.from('credit_ledger').select('id').eq('membership_id', membershipId);
  const audit = await db.from('audit_events').select('id, object_id, request_id').eq('center_id', x.id);
  if (ledger.error || audit.error) throw new Error('audit-log: read ids failed');
  const forbiddenIds = [
    member.id,
    ca.id,
    staff.id,
    paId,
    v1.visitId,
    v2.visitId,
    // X's own id is in the console shell's props (active center, a layout concern); Y's must never appear.
    y.id,
    yMember.id,
    ...(ledger.data ?? []).map((r) => String(r.id)),
    ...(audit.data ?? []).flatMap((r) => [String(r.object_id ?? ''), String(r.request_id ?? '')]),
  ].filter((v) => v && v !== membershipId);
  // A8/A9 fix: audit ids are bigints ("67", "128"); as raw digits they occur anywhere in HTML (chunk names, hashes),
  // so they are checked as whole tokens in main's visible text and accessible names, not in the raw payload.
  const auditIds = (audit.data ?? []).map((r) => String(r.id));
  if (auditIds.length !== 9 || !auditIds.every((v) => /^[1-9]\d*$/.test(v))) throw new Error(`audit-log: expected 9 bigint audit ids at X, got ${auditIds.length}`);
  if (!forbiddenIds.every((v) => UUID.test(v))) throw new Error('audit-log: every forbidden payload id is a UUID');

  return {
    x,
    y,
    ca,
    staff,
    member,
    membershipId,
    paId,
    tokens: [formatToken(v1.tokenNo), formatToken(v2.tokenNo)],
    grantRef,
    adjustReason,
    pauseReason,
    yMember,
    yGrantRef,
    yMarker,
    forbiddenIds: [...new Set(forbiddenIds)],
    auditIds,
  };
}

/** UX-AC-14: X's rows, newest first, as a center admin (or a platform admin) reads them. */
function expectedX(w: World): Entry[] {
  const [t1, t2] = w.tokens;
  const name = w.member.name;
  const ca = `${w.ca.name} Center admin`;
  const staff = `${w.staff.name} Staff`;
  return [
    { Time: '', Who: ca, Action: 'Membership paused', About: name, Reason: w.pauseReason, Details: `Active${ARROW}Paused` },
    { Time: '', Who: ca, Action: 'Credits adjusted', About: name, Reason: w.adjustReason, Details: `+2 credits${DOT}balance after 7` },
    { Time: '', Who: staff, Action: 'Credit refunded', About: name, Reason: 'Member left', Details: `+1 credit${DOT}token ${t2}${DOT}balance after 5` },
    { Time: '', Who: staff, Action: 'Visit cancelled', About: `${name}${DOT}token ${t2}`, Reason: 'Member left', Details: `Token ${t2}${DOT}no refund` },
    { Time: '', Who: 'Member', Action: 'Checked in', About: `${name}${DOT}token ${t2}`, Reason: DASH, Details: `Token ${t2}${DOT}1 credit used` },
    { Time: '', Who: staff, Action: 'Visit cancelled', About: `${name}${DOT}token ${t1}`, Reason: 'Member left', Details: `Token ${t1}${DOT}credit refunded` },
    { Time: '', Who: 'Member', Action: 'Checked in', About: `${name}${DOT}token ${t1}`, Reason: DASH, Details: `Token ${t1}${DOT}1 credit used` },
    { Time: '', Who: ca, Action: 'Subscription recorded', About: name, Reason: DASH, Details: `+5 credits${DOT}order ${w.grantRef}${DOT}balance after 5` },
    { Time: '', Who: ca, Action: 'Member added (existing account)', About: name, Reason: DASH, Details: `Privacy notice v${PRIVACY_NOTICE_VERSION} confirmed` },
  ];
}

function expectEntriesMatch(got: Entry[], want: Entry[], what: string) {
  expect(actions(got), `${what}: actions newest first`).toEqual(actions(want));
  got.forEach((g, i) => {
    const w = want[i]!;
    expect(g.Time, `${what} #${i} Time "12 Dec 2026, 10:15 am"`).toMatch(TIME);
    if (w.Who === 'Member') expect(g.Who, `${what} #${i} Who`).toMatch(/^Member\b/);
    else expect(g.Who, `${what} #${i} Who (name + role line)`).toBe(w.Who);
    expect(g.About, `${what} #${i} About`).toBe(w.About);
    expect(g.Reason, `${what} #${i} Reason`).toBe(w.Reason);
    expect(g.Details, `${what} #${i} Details`).toBe(w.Details);
  });
}

async function signInCa(page: Page, w: World) {
  await signInPaced(page, w.ca.local, pinLoginBudget);
}

// ======================= pool center admin of X (4 paced sign-ins) =======================

test.describe('07 audit page: pool center admin of throwaway center X', () => {
  test.beforeAll(async () => {
    if (!hasServiceKey()) return;
    // AC-14 1 + UX-AC-13 1 + UX-AC-15 1 + UX-AC-18 (CA scope) 1
    await pinLoginBudget.prepare(4);
  });
  // No afterAll here: X and Y are reused by the platform-admin block below, whose afterAll deactivates them
  // (global-teardown also deactivates this run's e2e-tmp centers).

  test('AC-14 / UX-AC-14 / UX-AC-16 (check-in rows): X rows newest first with Who/Action/About/Reason/Details; no Y row; read-only', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    await signInCa(page, w);
    await page.goto('/console/audit');
    await guard(page);

    await expect(main(page).getByText(COPY.introCenter(w.x.name), { exact: true }), 'center-scope intro').toBeVisible();
    await expect(main(page).getByText(`Times in Asia/Kolkata. Phone numbers and PINs are never recorded here.`, { exact: true }), 'footer').toBeVisible();
    await expect(entries(page)).toHaveCount(expectedX(w).length);
    expectEntriesMatch(await tableEntries(page), expectedX(w), 'X as CA');

    // Intent metric 2 / AC-11: nothing of Y reaches X's page.
    const text = await main(page).innerText();
    for (const s of [w.yMarker, w.yGrantRef, w.yMember.name, w.y.name]) expect(text, `no Y content: ${s}`).not.toContain(s);

    // About links to member detail only for X memberships (center scope).
    const memberLinks = main(page).getByRole('link', { name: w.member.name, exact: true });
    expect(await memberLinks.count(), 'member names link to member detail').toBeGreaterThan(0);
    await expect(memberLinks.first()).toHaveAttribute('href', `/console/members/${w.membershipId}`);

    // Read-only: the only form is the GET filter form; the only button is "Apply filters".
    const methods = await main(page).locator('form').evaluateAll((fs) => fs.map((f) => (f.getAttribute('method') ?? 'get').toLowerCase()));
    expect(methods, 'one GET filter form, no other form').toEqual(['get']);
    await expect(main(page).getByRole('form', { name: 'Filter the audit log' })).toHaveCount(1);
    expect((await main(page).getByRole('button').allInnerTexts()).map(norm), 'no write button').toEqual(['Apply filters']);
    // CA: no Scope select (platform admins only, A-4 (a)).
    await expect(main(page).getByLabel('Scope')).toHaveCount(0);
  });

  test('UX-AC-13: CA nav shows "Audit log" right after "Members"; opening it marks it aria-current="page"', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    await signInCa(page, w);
    await page.goto('/console/audit');
    await guard(page);

    const links = (await nav(page).getByRole('link').allInnerTexts()).map(norm);
    const members = links.indexOf('Members');
    expect(members, 'Members link present').toBeGreaterThanOrEqual(0);
    expect(links[members + 1], '"Audit log" directly after "Members"').toBe('Audit log');
    const audit = nav(page).getByRole('link', { name: 'Audit log', exact: true });
    await expect(audit).toHaveAttribute('href', '/console/audit');
    await expect(audit).toHaveAttribute('aria-current', 'page');
    await expect(nav(page).getByRole('link', { name: 'Members', exact: true })).not.toHaveAttribute('aria-current', 'page');

    // From another console page the link navigates here.
    await page.goto('/console/members');
    await nav(page).getByRole('link', { name: 'Audit log', exact: true }).click();
    await expect(page).toHaveURL(/\/console\/audit$/);
    await expect(h1(page)).toHaveText('Audit log');
  });

  test('UX-AC-15: page HTML, RSC payload, visible text and accessible names hold no phone, PIN, request_id, raw JSON key or stray UUID', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    await signInCa(page, w);
    await page.goto('/console/audit');
    await guard(page);
    await expect(entries(page)).toHaveCount(expectedX(w).length);

    const res = await page.request.get('/console/audit');
    expect(res.status(), 'HTML status').toBe(200);
    const html = (await res.text()) + (await page.content());
    const rsc = await (await page.request.get('/console/audit', { headers: { RSC: '1' } })).text();
    expect(rsc.length, 'RSC payload fetched').toBeGreaterThan(0);

    const phones = [w.member, w.ca, w.staff].flatMap((u) => [u.phoneE164, u.local, `${u.local.slice(0, 5)} ${u.local.slice(5)}`]);
    for (const [label, body] of [['HTML', html], ['RSC', rsc]] as const) {
      expect(body.match(PHONE_AC15), `${label}: no phone (UX-AC-15 regex)`).toBeNull();
      expect(body.match(TEST_RANGE), `${label}: no +91 90000 number`).toBeNull();
      expect(body, `${label}: no masked phone`).not.toContain('•••');
      for (const p of phones) expect(body, `${label}: no phone of the run`).not.toContain(p);
      expect(body, `${label}: no PIN of the run`).not.toMatch(new RegExp(`(?<![0-9a-f])${FIXTURE_PIN}(?![0-9a-f])`, 'i'));
      expect(body, `${label}: no request_id`).not.toContain('request_id');
      expect(body, `${label}: no "before" key`).not.toContain('"before"');
      expect(body, `${label}: no "after" key`).not.toContain('"after"');
      expect(body, `${label}: no membership_id key`).not.toContain('membership_id');
      for (const id of w.forbiddenIds) expect(body, `${label}: a UUID of X's objects/actors/requests is not in the payload`).not.toContain(id);
      const withoutMemberHrefs = body.split(`/console/members/${w.membershipId}`).join('');
      expect(withoutMemberHrefs, `${label}: membership id only inside member-link hrefs`).not.toContain(w.membershipId);
    }

    // No UUID in main's visible text or in any accessible name.
    const visible = await main(page).innerText();
    expect(visible.match(UUID), 'no UUID in main innerText').toBeNull();
    for (const p of phones) expect(visible).not.toContain(p);
    const names = await main(page).evaluate((root) => {
      const out: string[] = [];
      const byId = (id: string) => document.getElementById(id)?.textContent ?? '';
      for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
        const label = el.getAttribute('aria-label');
        if (label) out.push(label);
        for (const attr of ['aria-describedby', 'aria-labelledby']) {
          const ids = el.getAttribute(attr);
          if (ids) for (const id of ids.split(/\s+/)) out.push(byId(id));
        }
        if (el instanceof HTMLAnchorElement || el instanceof HTMLButtonElement) out.push(el.textContent ?? '');
        const title = el.getAttribute('title');
        if (title) out.push(title);
      }
      return out;
    });
    for (const n of names) expect(n.match(UUID), `accessible name "${n}" holds no UUID`).toBeNull();
    for (const id of w.forbiddenIds) expect(visible, 'no UUID of X in main innerText').not.toContain(id);

    // Bigint audit ids (A8/A9 fix): never in visible text or accessible names. Every entry cell is pinned exactly
    // (expectEntriesMatch), so no id can hide in a cell; the rest of main's text (intro, filters, footer; the result
    // line is dates only) and every accessible name, except the member's own link name, is checked token by token.
    expectEntriesMatch(await tableEntries(page), expectedX(w), 'X as CA (privacy)');
    const outside = await main(page).evaluate((root) => {
      const clone = root.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('[data-testid="audit-entry"], [data-testid="audit-result-line"]').forEach((e) => e.remove());
      return clone.textContent ?? '';
    });
    const token = (id: string) => new RegExp(`(?<![\\w.:-])${id}(?![\\w.:-])`);
    for (const id of w.auditIds) {
      expect(outside, `audit id ${id} not in main's text outside the entries`).not.toMatch(token(id));
      for (const n of names.filter((x) => x.trim() !== w.member.name)) expect(n, `audit id ${id} not in accessible name "${n}"`).not.toMatch(token(id));
    }
    const attrs = await main(page).evaluate((root) =>
      [root, ...Array.from(root.querySelectorAll('*'))].flatMap((el) =>
        Array.from(el.attributes).filter((a) => a.name !== 'href' && a.name !== 'class' && a.name !== 'style').map((a) => a.value),
      ),
    );
    for (const id of w.auditIds) for (const v of attrs) expect(v, `audit id ${id} not in a non-href attribute`).not.toMatch(token(id));

    // Every UUID in main's markup sits inside a member-link or paging-link href.
    const stray = await main(page).evaluate((root, src) => {
      const re = new RegExp(src, 'gi');
      const clone = root.cloneNode(true) as HTMLElement;
      for (const a of Array.from(clone.querySelectorAll('a[href]'))) {
        const href = a.getAttribute('href') ?? '';
        const member = /^\/console\/members\/[0-9a-f-]{36}$/i.test(href);
        const paging = /^\/console\/audit\?/.test(href) && /(?:^|[?&])(?:before|after)=/.test(href);
        if (member || paging) a.removeAttribute('href');
      }
      return clone.outerHTML.match(re) ?? [];
    }, UUID_G.source);
    expect(stray, 'UUIDs outside member/paging hrefs in main').toEqual([]);
  });

  test('UX-AC-18 (CA): ?scope=all and ?scope=platform from a center admin are ignored: X rows, no error, no echo', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    await signInCa(page, w);
    await page.goto('/console/audit');
    await guard(page);

    for (const scope of ['all', 'platform', w.y.id]) {
      await openAudit(page, `?scope=${encodeURIComponent(scope)}`);
      await expect(main(page).getByText(COPY.introCenter(w.x.name), { exact: true }), `scope=${scope}: center intro`).toBeVisible();
      expect(actions(await tableEntries(page)), `scope=${scope}: X rows`).toEqual(actions(expectedX(w)));
      await expect(main(page).getByRole('alert'), `scope=${scope}: no error`).toHaveCount(0);
      // A8/A9 fix: Next 16 serialises the request URL into the router state of the HTML (like an href), so the
      // non-echo is asserted on the rendered page content (main's markup and text), as UX-AC-15/18 require.
      if (scope === w.y.id) expect(await main(page).evaluate((el) => el.outerHTML), 'the raw scope value is never rendered').not.toContain(w.y.id);
      expect(await main(page).innerText()).not.toContain(w.yMarker);
    }
  });
});

// ======================= fixture platform admin …0004 (storageState) =======================

test.describe('07 audit page: platform admin …0004 (storageState)', () => {
  test.use({ storageState: storageFor('pa') });

  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('UX-AC-18: Credits + From/To = today → only credit rows, filters in the URL, result line "Credits · …", focus on h1', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    const day = today(await centerTimezone(w.x.id));
    await setActiveCenterCookie(context, w.x.id);
    await openAudit(page);
    expectEntriesMatch(await tableEntries(page), expectedX(w), 'X as PA (all categories)');

    await main(page).getByLabel('Category').selectOption({ label: 'Credits' });
    await main(page).getByLabel('From').fill(day);
    await main(page).getByLabel('To').fill(day);
    await main(page).getByRole('button', { name: 'Apply filters', exact: true }).click();
    await expect(page).toHaveURL((u) => {
      const p = new URL(u).searchParams;
      return p.get('category') === 'credit' && p.get('from') === day && p.get('to') === day;
    });
    await expect(entries(page)).toHaveCount(3);
    expect(actions(await tableEntries(page)), 'only credit actions of today').toEqual(['Credits adjusted', 'Credit refunded', 'Subscription recorded']);
    await expect(resultLine(page)).toHaveAttribute('role', 'status');
    await expect(resultLine(page)).toHaveText(/^Credits · /);
    await expect(h1(page), 'focus on the h1 after filtering').toBeFocused();
    await expect(main(page).getByLabel('Category').locator('option:checked')).toHaveText('Credits');
    await expect(link(page, 'Clear filters'), 'Clear filters shown once a filter is set').toHaveAttribute('href', '/console/audit');

    // To before From → error under To, focus there.
    await openAudit(page);
    await main(page).getByLabel('From').fill(day);
    await main(page).getByLabel('To').fill(dayBefore(day));
    await main(page).getByRole('button', { name: 'Apply filters', exact: true }).click();
    await expect(main(page).getByText(COPY.toBeforeFrom, { exact: true })).toBeVisible();
    await expect(main(page).getByLabel('To'), 'focus on To').toBeFocused();

    // Bad URL values are ignored, never echoed.
    const marker = `bogus${runId()}`;
    for (const q of [`?category=${marker}`, `?from=2026-02-31&to=${marker}`, `?scope=all`]) {
      await openAudit(page, q);
      await expect(main(page).getByText(COPY.introCenter(w.x.name), { exact: true }), `${q}: active center scope`).toBeVisible();
      await expect(main(page).getByLabel('Category').locator('option:checked'), `${q}: All categories`).toHaveText('All categories');
      expect(actions(await tableEntries(page)), `${q}: default filters`).toEqual(actions(expectedX(w)));
      await expect(main(page).getByText(COPY.toBeforeFrom), `${q}: no error`).toHaveCount(0);
      // Next 16 puts the request URL into the raw HTML's router state; the rendered page must not echo it (A8/A9 fix).
      expect(await main(page).evaluate((el) => el.outerHTML), `${q}: the bad value is not rendered`).not.toContain(marker);
      expect(await main(page).innerText()).not.toContain(marker);
    }
  });

  test('UX-AC-20: fresh center → "Nothing recorded at {center} yet. …"; no match → "No entries match these filters." + Clear filters; past the last page → "Back to the newest entries"', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const z = await createThrowawayCenter();
    await setActiveCenterCookie(context, z.id);
    await openAudit(page);
    await expect(emptyText(page)).toHaveText(COPY.empty(z.name));
    await expect(entries(page)).toHaveCount(0);
    await expect(link(page, COPY.older)).toHaveCount(0);
    await expect(link(page, COPY.newer)).toHaveCount(0);

    const w = await world();
    await setActiveCenterCookie(context, w.x.id);
    await openAudit(page, '?category=center');
    await expect(entries(page)).toHaveCount(0);
    await expect(emptyText(page)).toHaveText(COPY.noMatch);
    const clear = link(page, 'Clear filters');
    expect(await clear.count(), 'a "Clear filters" link').toBeGreaterThan(0);
    await expect(clear.last()).toHaveAttribute('href', '/console/audit');

    const stale = new URLSearchParams({ before: '2000-01-01T00:00:00.000000+00:00_1' }); // bigint audit id (A8/A9 fix)
    await openAudit(page, `?${stale.toString()}`);
    await expect(entries(page)).toHaveCount(0);
    await expect(emptyText(page)).toHaveText(COPY.noMatch);
    await expect(link(page, 'Back to the newest entries')).toBeVisible();
    await link(page, 'Back to the newest entries').click();
    await expect(page).toHaveURL(/\/console\/audit$/);
    await expect(entries(page)).toHaveCount(expectedX(w).length);
  });

  test('UX-AC-21: PA Scope select = active center + "Platform (no center)" only; no Center column; Platform lists only no-center rows', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    await setActiveCenterCookie(context, w.x.id);
    await openAudit(page);
    const scope = main(page).getByLabel('Scope');
    await expect(scope.locator('option')).toHaveText([w.x.name, COPY.platformOption]);
    await expect(scope.locator('option', { hasText: /All centers/ })).toHaveCount(0);
    await tableEntries(page); // asserts the exact header list (no Center column)
    await expect(main(page).getByRole('table').locator('caption')).toHaveText(`Audit log for ${w.x.name}`);

    await scope.selectOption({ label: COPY.platformOption });
    await main(page).getByRole('button', { name: 'Apply filters', exact: true }).click();
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('scope') === 'platform');
    await expect(main(page).getByText(COPY.introPlatform, { exact: true })).toBeVisible();
    await expect(main(page).getByText(COPY.introCenter(w.x.name), { exact: true })).toHaveCount(0);
    const text = await main(page).innerText();
    for (const s of [w.member.name, w.yMember.name, w.yMarker, w.pauseReason, w.grantRef]) expect(text, `Platform scope shows no center row (${s})`).not.toContain(s);
    if ((await entries(page).count()) > 0) {
      await expect(main(page).getByRole('table').locator('caption')).toHaveText('Platform audit log');
      await tableEntries(page);
    } else {
      await expect(emptyText(page)).toHaveText('No platform changes recorded yet.');
    }
  });

  test('UX-AC-21 (L): a platform-settings change shows in Platform scope only, with its Details', async ({ page }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!LOCAL, LOCAL_ONLY);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const db = adminDb();
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const cur = await db.from('platform_settings').select('staff_poll_interval_ms, tv_poll_interval_ms, tv_served_linger_s').single();
    if (cur.error || !cur.data) throw new Error(`audit-log: read platform_settings failed: ${cur.error?.message}`);
    const s = cur.data as { staff_poll_interval_ms: number; tv_poll_interval_ms: number; tv_served_linger_s: number };
    const next = s.tv_served_linger_s < 600 ? s.tv_served_linger_s + 1 : s.tv_served_linger_s - 1;
    const set = async (linger: number) => {
      const requestId = randomUUID();
      const hash = createHash('sha256').update(JSON.stringify({ fn: 'admin_set_platform_settings', requestId, linger })).digest('hex');
      const { data, error } = await db.rpc('admin_set_platform_settings', {
        p_actor: paId,
        p_request_id: requestId,
        p_request_hash: hash,
        p_staff_poll_interval_ms: s.staff_poll_interval_ms,
        p_tv_poll_interval_ms: s.tv_poll_interval_ms,
        p_tv_served_linger_s: linger,
      });
      if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(`audit-log: admin_set_platform_settings failed: ${error?.message ?? JSON.stringify(data)}`);
    };
    try {
      await set(next);
    } finally {
      await set(s.tv_served_linger_s);
    }
    await openAudit(page, '?scope=platform');
    await expect(main(page).getByText(COPY.introPlatform, { exact: true })).toBeVisible();
    const got = (await tableEntries(page)).slice(0, 2);
    expect(actions(got)).toEqual(['Platform settings changed', 'Platform settings changed']);
    expect(got[0]!.Details).toBe(`TV keeps served orders ${next} s${ARROW}${s.tv_served_linger_s} s`);
    expect(got[1]!.Details).toBe(`TV keeps served orders ${s.tv_served_linger_s} s${ARROW}${next} s`);
    expect(got[0]!.About).toBe('Platform settings');
    expect(got[0]!.Who).toMatch(/Platform admin$/);
  });

  test('UX-AC-21: switching the header center keeps the filters and shows the new center', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    await setActiveCenterCookie(context, w.x.id);
    await openAudit(page, '?category=credit');
    expect(actions(await tableEntries(page))).toEqual(['Credits adjusted', 'Credit refunded', 'Subscription recorded']);
    await page.getByLabel('Active center').selectOption({ label: w.y.name });
    await expect(main(page).getByText(COPY.introCenter(w.y.name), { exact: true })).toBeVisible();
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('category') === 'credit');
    await expect(main(page).getByLabel('Category').locator('option:checked')).toHaveText('Credits');
    await expect(entries(page)).toHaveCount(1);
    const [row] = await tableEntries(page);
    expect(row!.Action).toBe('Subscription recorded');
    expect(row!.Details).toBe(`+3 credits${DOT}order ${w.yGrantRef}${DOT}balance after 3`);
    expect(await main(page).innerText()).not.toContain(w.member.name);
  });

  // A12b (owner ruling 13 Dec 14:03 IST, reviewer #1, D-4; UX-AC-21 "resets to the first page"): on an older page
  // (`before=` cursor) a header center switch drops `before`/`after` and keeps the filters. Expected RED today: the
  // cursor survives the switch (CenterPicker refreshes the same URL), so the new center reads "rows older than X's
  // cursor": none of Y's rows (written after it) show. The cursor is X's "Credits adjusted" row (service-role read of
  // its occurred_at and id; nothing rendered), so X's page 2 shows the two older credit rows.
  test('UX-AC-21 (A12b #1): on an older page (before= cursor), switching the header center drops the cursor and shows the new center\'s first page; filters kept', async ({
    page,
    context,
  }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const w = await world();
    const { data, error } = await adminDb()
      .from('audit_events')
      .select('id, occurred_at, action')
      .eq('center_id', w.x.id)
      .eq('action', 'credit.adjusted')
      .order('occurred_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .single();
    if (error || !data) throw new Error(`audit-log: read X's adjustment audit row failed: ${error?.message ?? 'no row'}`);
    const cursor = `${String(data.occurred_at)}_${String(data.id)}`;

    await setActiveCenterCookie(context, w.x.id);
    await openAudit(page, `?${new URLSearchParams({ category: 'credit', before: cursor }).toString()}`);
    expect(actions(await tableEntries(page)), 'X page 2: the credit rows older than "Credits adjusted"').toEqual(['Credit refunded', 'Subscription recorded']);
    await expect(link(page, COPY.newer), 'an older page offers "← Newer entries"').toBeVisible();

    await page.getByLabel('Active center').selectOption({ label: w.y.name });
    await expect(main(page).getByText(COPY.introCenter(w.y.name), { exact: true })).toBeVisible();
    await expect(page, 'the switch drops the before/after cursor (UX-AC-21: first page)').toHaveURL((u) => {
      const p = new URL(u).searchParams;
      return !p.has('before') && !p.has('after');
    });
    await expect(page, 'the switch keeps the filters').toHaveURL((u) => new URL(u).searchParams.get('category') === 'credit');
    await expect(main(page).getByLabel('Category').locator('option:checked')).toHaveText('Credits');
    await expect(entries(page), "Y's first page: its one credit row").toHaveCount(1);
    const [row] = await tableEntries(page);
    expect(row!.Action).toBe('Subscription recorded');
    expect(row!.Details).toBe(`+3 credits${DOT}order ${w.yGrantRef}${DOT}balance after 3`);
    await expect(link(page, COPY.newer), 'first page: no "← Newer entries"').toHaveCount(0);
    await expect(link(page, 'Back to the newest entries'), 'not "past the last page"').toHaveCount(0);
  });

  test('A-8 (a): a reason with a phone-like number is shown masked; the digits never reach the page', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const c = await createThrowawayCenter();
    const u = await createPoolMember();
    const mId = await attachPoolMember({ user: u, center: c, actorId: paId });
    const marker = `E2E audit ${runId()} mask`;
    await setPoolMembershipStatus({ membershipId: mId, status: 'paused', reason: `${marker} called +91 90000 01234`, actorId: paId });
    await setActiveCenterCookie(context, c.id);
    const res = await openAudit(page);
    const [row] = await tableEntries(page);
    expect(row!.Action).toBe('Membership paused');
    expect(row!.Reason).toBe(`${marker} called +91 •••••• 1234`);
    const html = (await res.text()) + (await page.content());
    expect(html).not.toMatch(/90000[\s.-]?01234/);
  });

  test('UX-AC-16 (L): a day-close row reads Who "System" / "Automatic", Action "Visit ended at day close"', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!LOCAL, LOCAL_ONLY);
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(120_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const d = await checkinCenter();
    // Timezone trick (05 §8, throwaway centers only): check in at UTC−11, then move the center to UTC+14, so the visit
    // belongs to an earlier service day; the member's next check-in closes it (D-54 lazy close, system audit row).
    await setCenterTimezone(d.id, 'Pacific/Pago_Pago');
    const u = await createPoolMember();
    const mId = await attachPoolMember({ user: u, center: d, actorId: paId });
    await recordPoolGrant({ membershipId: mId, credits: 3, orderId: `E2E-AUDIT-${runId()}-D`, actorId: paId });
    const v1 = await checkIn({ user: u, membershipId: mId, center: d });
    await setCenterTimezone(d.id, 'Pacific/Kiritimati');
    // The member's next check-in closes the stale visit (D-54 lazy close). test-utils checkIn() refuses while a visit
    // is active (H-2), so this one call goes to member-checkin directly (A8/A9 fix).
    await checkInOverStaleVisit({ user: u, membershipId: mId, center: d });
    const t1 = formatToken(v1.tokenNo);

    await setActiveCenterCookie(context, d.id);
    await openAudit(page, '?category=visit');
    const rows = await tableEntries(page);
    const closed = rows.filter((r) => r.Action === 'Visit ended at day close');
    expect(closed, 'one day-close row').toHaveLength(1);
    expect(closed[0]!.Who).toBe('System Automatic');
    expect(closed[0]!.About).toBe(`${u.name}${DOT}token ${t1}`);
    expect(closed[0]!.Details).toBe(`Token ${t1}${DOT}not served${DOT}no refund`);
    expect(closed[0]!.Reason).toBe(DASH);
  });

  test('UX-AC-13 (L): PA with no active centers: "Audit log" is an enabled link and the page opens in Platform scope', async ({ page }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!LOCAL, 'local stack only: deactivates every active center (spec Test strategy §6)');
    test.skip(!hasServiceKey(), NEEDS_KEY);
    const restore = await activeCenterIds();
    try {
      await setCentersActive(restore, false);
      await openAudit(page);
      const audit = nav(page).getByRole('link', { name: 'Audit log', exact: true });
      await expect(audit).toBeVisible();
      await expect(audit).toHaveAttribute('aria-current', 'page');
      await expect(nav(page).locator('[aria-disabled="true"]').filter({ hasText: 'Audit log' })).toHaveCount(0);
      await expect(main(page).getByText(COPY.introPlatform, { exact: true })).toBeVisible();
      await expect(main(page).getByLabel('Scope').locator('option')).toHaveText([COPY.platformOption]);
    } finally {
      await setCentersActive(restore, true);
    }
  });

  test('UX-AC-19 (L): 60 credit rows → 50 + 10, Older/Newer keyset with no overlap or gap, filters kept, focus on h1', async ({ page, context }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(!LOCAL, 'local stack only: 60 writes (T-6); hosted runs the read-only case below');
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const paId = await fixtureUserId(PHONES.platformAdmin);
    const p = await createThrowawayCenter();
    const u = await createPoolMember();
    const mId = await attachPoolMember({ user: u, center: p, actorId: paId });
    const prefix = `E2E-AUDIT-${runId()}-P`;
    expect(await recordPoolGrants({ membershipId: mId, count: 60, credits: 1, orderPrefix: prefix, actorId: paId })).toBe(60);
    const all = new Set(Array.from({ length: 60 }, (_, k) => `${prefix}-${k + 1}`));

    await setActiveCenterCookie(context, p.id);
    await openAudit(page, '?category=credit');
    await expect(entries(page)).toHaveCount(50);
    await expect(link(page, COPY.newer), 'no "← Newer entries" on the first page').toHaveCount(0);
    const page1 = (await tableEntries(page)).map(orderRef);
    expect(page1.every((r) => r !== null)).toBe(true);

    await link(page, COPY.older).click();
    await expect(page).toHaveURL((x) => new URL(x).searchParams.has('before'));
    await expect(page).toHaveURL((x) => new URL(x).searchParams.get('category') === 'credit');
    await expect(h1(page), 'focus on the h1 after "Older entries →"').toBeFocused();
    await expect(entries(page)).toHaveCount(10);
    await expect(link(page, COPY.older), 'no "Older entries →" on the last page').toHaveCount(0);
    const page2 = (await tableEntries(page)).map(orderRef);
    const seen = [...page1, ...page2];
    expect(new Set(seen).size, 'no overlap').toBe(60);
    expect(new Set(seen), 'no gap: every grant once').toEqual(all);
    await expect(resultLine(page)).toHaveText(/^Credits · /);

    await link(page, COPY.newer).click();
    await expect(page).toHaveURL((x) => new URL(x).searchParams.has('after'));
    await expect(page).toHaveURL((x) => new URL(x).searchParams.get('category') === 'credit');
    await expect(h1(page), 'focus on the h1 after "← Newer entries"').toBeFocused();
    await expect(entries(page)).toHaveCount(50);
    expect((await tableEntries(page)).map(orderRef), 'back to the same first 50').toEqual(page1);
    await expect(link(page, COPY.newer), 'no newer rows above the newest').toHaveCount(0);
    await expect(link(page, COPY.older)).toBeVisible();
  });
});

// ======================= fixture center admin …0003, read-only (N) =======================

test.describe('07 audit page: center admin …0003 at E2E Center, read-only', () => {
  test.use({ storageState: storageFor('ca') });

  test('UX-AC-19 (N, read-only): paging at E2E Center: 50 per page, Older then Newer returns the same page, focus on h1', async ({ page }) => {
    await page.goto('/console/audit');
    await guard(page);
    test.skip(LOCAL, 'hosted only: the local run covers paging with writes (UX-AC-19 L)');
    await expect(main(page).getByText(COPY.introCenter('E2E Center'), { exact: true })).toBeVisible();
    // maint staging-regression R1 (owner-approved test change, 17 Dec 2026): paging needs ≥ 51 audit entries at E2E
    // Center. A fresh hosted environment (first staging run 50051645023: 4 rows) has fewer; dev has months of history.
    // Wait for the first page (an entry or the empty state), then skip only when the first page is not full (< 50) or
    // is full with no "Older entries →" (exactly 50). With ≥ 51 entries every assertion below runs unchanged.
    await expect(entries(page).first().or(emptyText(page))).toBeVisible();
    const firstPageCount = await entries(page).count();
    const hasOlder = (await link(page, COPY.older).count()) > 0;
    test.skip(
      firstPageCount < 50 || !hasOlder,
      'hosted: E2E Center has fewer than 51 audit entries (fresh environment, e.g. new staging); paging is covered by UX-AC-19 (L)',
    );
    await expect(entries(page)).toHaveCount(50);
    await expect(link(page, COPY.newer)).toHaveCount(0);
    const page1 = (await tableEntries(page)).map((e) => JSON.stringify(e));
    await link(page, COPY.older).click();
    await expect(page).toHaveURL((x) => new URL(x).searchParams.has('before'));
    await expect(h1(page)).toBeFocused();
    const page2 = (await tableEntries(page)).map((e) => JSON.stringify(e));
    expect(page2.length).toBeGreaterThan(0);
    expect(page2.length).toBeLessThanOrEqual(50);
    await link(page, COPY.newer).click();
    await expect(page).toHaveURL((x) => new URL(x).searchParams.has('after'));
    await expect(h1(page)).toBeFocused();
    expect((await tableEntries(page)).map((e) => JSON.stringify(e)), 'Newer returns the first page').toEqual(page1);
  });
});

// ======================= 07-B B8b: guest rows (UX-AC-B17 pw; spec UX §B8.1) =======================
// Data (service key; local stack and hosted dev, so N too; skipped on staging): G = a fresh throwaway center (not
// X/Y above, whose row counts the tests above pin) with a menu whose codes carry the run id, a pool center admin
// (paced sign-in, 1 call) and pool staff (T-B7: never the fixture staff, never E2E Center). One guest visit is created
// by the staff through `queue_create_guest_visit` (createGuestVisit) and cancelled by the same staff with reason
// "Guest left", refund false (endGuestVisit); `finally` ends it if any step failed in between (spec §10). No member,
// no wallet. Expected first result: GREEN on arrival (plan B8b, P-B12: copy from B8, `visit_kind` from B5); a red case
// is a builder fix in B8's source rows.

test.describe('07-B audit page: guest rows at a throwaway center', () => {
  test.beforeAll(async () => {
    if (!hasServiceKey()) return;
    await pinLoginBudget.prepare(1);
  });
  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('audit log: UX-AC-B17 guest created and cancelled by pool staff at a throwaway center', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const rid = runId();
    const g = await createThrowawayCenter();
    // Run-marked codes (menu_items code: ^[a-z0-9]+(-[a-z0-9]+)*$, ≤ 40), so "no code in the page" is not vacuous.
    const codes = { tea_flavor: `b17-tea-${rid}`, tea_temperature: `b17-temp-${rid}`, shake: `b17-shake-${rid}` };
    for (const [kind, code] of Object.entries(codes)) {
      const label = kind === 'tea_flavor' ? 'Ginger' : kind === 'tea_temperature' ? 'Hot' : 'Vanilla';
      const { data, error } = await adminDb().rpc('ops_upsert_menu_item', {
        p_center_id: g.id,
        p_kind: kind,
        p_code: code,
        p_label: label,
        p_sort_order: 1,
        p_is_active: true,
      });
      if (error || !data) throw new Error(`audit-log B17: ops_upsert_menu_item failed: ${error?.message ?? 'no id'}`);
    }
    const ca = await createPoolMember({ role: 'center_admin', centerId: g.id });
    const staff = await freshPoolStaff(g);

    let guest: { visitId: string; tokenNo: number } | null = null;
    try {
      guest = await createGuestVisit(g.id, staff.id);
      expect(await endGuestVisit({ visitId: guest.visitId, actorId: staff.id, reason: 'Guest left' }), 'the guest visit was cancelled here').toBe(true);
    } finally {
      if (guest) await endGuestVisit({ visitId: guest.visitId, actorId: staff.id });
    }
    const t = formatToken(guest.tokenNo);

    await signInPaced(page, ca.local, pinLoginBudget);
    await page.goto('/console/audit');
    await guard(page);
    await expect(main(page).getByText(COPY.introCenter(g.name), { exact: true }), 'G is the active center').toBeVisible();

    await main(page).getByLabel('Category').selectOption({ label: 'Queue and visits' });
    await main(page).getByRole('button', { name: 'Apply filters', exact: true }).click();
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('category') === 'visit');
    await expect(entries(page)).toHaveCount(2);

    const staffWho = `${staff.name} Staff`;
    const want: Entry[] = [
      { Time: '', Who: staffWho, Action: 'Visit cancelled', About: `Guest${DOT}token ${t}`, Reason: 'Guest left', Details: `Token ${t}${DOT}guest` },
      { Time: '', Who: staffWho, Action: 'Guest visit added', About: `Guest${DOT}token ${t}`, Reason: DASH, Details: `Token ${t}${DOT}guest${DOT}no credit used` },
    ];
    expectEntriesMatch(await tableEntries(page), want, 'G guest rows as CA');
    // §B8.1: never "no refund" on a guest cancel (no choice existed).
    expect(await main(page).innerText(), 'no "no refund" on the guest rows').not.toContain('no refund');

    // No tea_code / shake_code (nor temperature_code) value of G's menu in the page: visible text, HTML, RSC payload.
    const html = (await (await page.request.get('/console/audit?category=visit')).text()) + (await page.content());
    const rsc = await (await page.request.get('/console/audit?category=visit', { headers: { RSC: '1' } })).text();
    expect(rsc.length, 'RSC payload fetched').toBeGreaterThan(0);
    const visible = await main(page).innerText();
    for (const code of Object.values(codes)) {
      expect(visible, `visible text: no menu code ${code}`).not.toContain(code);
      expect(html, `HTML: no menu code ${code}`).not.toContain(code);
      expect(rsc, `RSC: no menu code ${code}`).not.toContain(code);
    }
  });
});

// ======================= 11 A6: Marked ready and Took over rows (E-14 pw half; spec API → Console "Audit copy") ====
// Data (service key; local stack and hosted dev; skipped without a key): a fresh throwaway center T with the test menu
// (createThrowawayCenter + ops_upsert_menu_item), a pool center admin (paced sign-in, 1 call) and two pool staff S1,
// S2 (never the fixture staff, never E2E Center). One guest visit (no member, no wallet): S1 starts its tea and marks
// it ready over `queue-action` (`start`, `step preparing`), S2 takes it over (`takeover`, expectedOwnerId S1), then S2
// cancels the visit (reason "Guest left", no refund). `finally` ends the visit if a step failed in between.
// Expected RED before 11-A6 (CI web e2e): the `takeover` answer is 400 invalid_request (asserted 200), so the test
// fails there, before the page is read.
test.describe('11 audit page: Marked ready and Took over at a throwaway center', () => {
  test.beforeAll(async () => {
    if (!hasServiceKey()) return;
    await pinLoginBudget.prepare(1);
  });
  test.afterAll(async () => {
    if (hasServiceKey()) await deactivateThrowawayCenters();
  });

  test('audit log: order.advanced to ready → "Marked ready", order.taken_over → "Took over" (guest tea, two pool staff)', async ({ page }) => {
    test.skip(!hasServiceKey(), NEEDS_KEY);
    test.setTimeout(180_000);
    const g = await createThrowawayCenter();
    for (const [kind, code, label] of [
      ['tea_flavor', 'a6-ginger', 'Ginger'],
      ['tea_temperature', 'a6-hot', 'Hot'],
      ['shake', 'a6-vanilla', 'Vanilla'],
    ] as const) {
      const { data, error } = await adminDb().rpc('ops_upsert_menu_item', {
        p_center_id: g.id,
        p_kind: kind,
        p_code: code,
        p_label: label,
        p_sort_order: 1,
        p_is_active: true,
      });
      if (error || !data) throw new Error(`audit-log A6: ops_upsert_menu_item failed: ${error?.message ?? 'no id'}`);
    }
    const ca = await createPoolMember({ role: 'center_admin', centerId: g.id });
    const s1 = await freshPoolStaff(g);
    const s2 = await freshPoolStaff(g);

    let guest: { visitId: string; tokenNo: number } | null = null;
    try {
      guest = await createGuestVisit(g.id, s1.id);
      const tea = await adminDb().from('orders').select('id').eq('visit_id', guest.visitId).eq('kind', 'tea').single();
      if (tea.error || !tea.data) throw new Error(`audit-log A6: tea order read failed: ${tea.error?.code ?? 'no row'}`);
      const teaId = String(tea.data.id);
      const st = await postQueueAction(s1, { action: 'start', idempotencyKey: randomUUID(), orderId: teaId });
      expect([st.status, st.body?.state], 'S1 starts the guest tea').toEqual([200, 'preparing']);
      const rd = await postQueueAction(s1, { action: 'step', idempotencyKey: randomUUID(), orderId: teaId, expectedState: 'preparing' });
      expect([rd.status, rd.body?.state], 'S1 marks it ready').toEqual([200, 'ready']);
      const tk = await postQueueAction(s2, { action: 'takeover', idempotencyKey: randomUUID(), orderId: teaId, expectedOwnerId: s1.id });
      expect([tk.status, tk.body?.ok, tk.body?.ownerId], `S2 takes it over (${JSON.stringify(tk.body)})`).toEqual([200, true, s2.id]);
      expect(await endGuestVisit({ visitId: guest.visitId, actorId: s2.id, reason: 'Guest left' }), 'the guest visit was cancelled here').toBe(true);
    } finally {
      if (guest) await endGuestVisit({ visitId: guest.visitId, actorId: s2.id });
    }
    const t = formatToken(guest.tokenNo);

    await signInPaced(page, ca.local, pinLoginBudget);
    await page.goto('/console/audit');
    await guard(page);
    await expect(main(page).getByText(COPY.introCenter(g.name), { exact: true }), 'T is the active center').toBeVisible();

    await main(page).getByLabel('Category').selectOption({ label: 'Queue and visits' });
    await main(page).getByRole('button', { name: 'Apply filters', exact: true }).click();
    await expect(page).toHaveURL((u) => new URL(u).searchParams.get('category') === 'visit');
    await expect(entries(page)).toHaveCount(5);

    const who1 = `${s1.name} Staff`;
    const who2 = `${s2.name} Staff`;
    const about = `Guest${DOT}token ${t}`;
    const want: Entry[] = [
      { Time: '', Who: who2, Action: 'Visit cancelled', About: about, Reason: 'Guest left', Details: `Token ${t}${DOT}guest` },
      { Time: '', Who: who2, Action: 'Took over', About: about, Reason: DASH, Details: `Tea${DOT}token ${t}${DOT}Ready` },
      { Time: '', Who: who1, Action: 'Marked ready', About: about, Reason: DASH, Details: `Tea${DOT}token ${t}${DOT}Preparing${ARROW}Ready` },
      { Time: '', Who: who1, Action: 'Started preparing', About: about, Reason: DASH, Details: `Tea${DOT}token ${t}${DOT}In queue${ARROW}Preparing` },
      { Time: '', Who: who1, Action: 'Guest visit added', About: about, Reason: DASH, Details: `Token ${t}${DOT}guest${DOT}no credit used` },
    ];
    expectEntriesMatch(await tableEntries(page), want, 'T order rows as CA');
    // No owner id (S1, S2) anywhere in the visible text.
    const visible = await main(page).innerText();
    for (const id of [s1.id, s2.id]) expect(visible, `visible text: no owner id ${id}`).not.toContain(id);
  });
});

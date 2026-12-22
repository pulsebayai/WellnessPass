// 06 TV board on the real stack (plan step 4b, batch W2; spec AC-13, UX-AC-8, UX-AC-21, UX-AC-27; Test strategy §7).
// The page polls the real local stack (PR) or hosted dev as anon: needs 06-M1 (anon EXECUTE on tv_board, tv_settings).
// Data: throwaway centers e2e-tmp-<runId>-<n> with the test menu (checkinCenter), deactivated in afterAll; open orders
// come from fresh member-pool accounts (+91 90000 6xxxx–9xxxx, never deleted, D-38) attached by the fixture platform
// admin …0004 with their own grant and checked in through the real member-checkin. Fixture E2E Center and the fixture
// wallets are never checked in or written. UX-AC-8's inactive center is made here (the seed has none): a check-in
// first (so it holds an open order today), then setCenterActive(false).
// Service key only (local + hosted dev): skipped on staging/prod. Not @smoke (writes data).
// Expected first result (RED, CI `web e2e`): each test fails at its named guard (`06 TV board not built`): the page
// tests on `tv-board` attached, UX-AC-27 on the raw body holding `data-state="starting"`. Set-up (centers, members,
// check-ins) uses existing helpers and must pass on the red run.
// 09 amendments (owner OK 21 Dec 18:59, 09 spec Test strategy §2; architect ruling P-12): the board also reads the
// center name as anon (rpc/tv_center, D-60 amended). AC-13 allows that POST and checks every tv_center response body is
// exactly the JSON string of the center name (the request body is AC-7, proven in tv-center.test.ts and
// tv-header.spec.ts); UX-AC-8 replaces the date as well as times, waits for the first name response, and an active
// empty board now differs from an unknown slug by its name only (UX-AC-21); UX-AC-21 (06) expects the center name
// exactly once, as tv-center-name's text, and allows it and the date in the visible text (09 UX-AC-27). UX-AC-27 (06,
// raw server HTML: no center name) is unchanged: it is AC-11's real-stack proof.
import { formatToken } from '@wp/domain';
import { expect, test, type Page, type Request } from '@playwright/test';
import { PHONES } from './helpers';
import {
  createGuestVisit,
  deactivateThrowawayCenters,
  endGuestVisit,
  fixtureUserId,
  hasServiceKey,
  runId,
  setCenterActive,
} from './test-utils/admin-db';
import { checkIn, checkinCenter, freshCheckInMember, type CheckInCenter, type CheckInMember } from './test-utils/checkin';
import { freshPoolStaff } from './test-utils/queue-action';
import { COPY, PRIVACY, board, guardBoard, rowId } from './test-utils/tv';

const NEEDS_KEY = 'needs a service key for throwaway centers, pool members and check-ins (local and dev only)';
const TIME = /\d{1,2}:\d{2}(:\d{2})?/g;
const DATE = /(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/g; // 09 tv-date
const isCenterRead = (r: { url(): string; request(): { method(): string } }) =>
  new URL(r.url()).pathname.endsWith('/rest/v1/rpc/tv_center') && r.request().method() === 'POST';

type Busy = { center: CheckInCenter; members: CheckInMember[]; tokens: number[] };
let busyPromise: Promise<Busy> | null = null;
/** One active throwaway center with two checked-in pool members (two open tea orders today). */
function busyCenter(): Promise<Busy> {
  busyPromise ??= (async () => {
    const center = await checkinCenter();
    const actorId = await fixtureUserId(PHONES.platformAdmin);
    const members: CheckInMember[] = [];
    const tokens: number[] = [];
    for (let i = 0; i < 2; i++) {
      const m = await freshCheckInMember({ center, actorId, credits: 2 });
      const accepted = await checkIn(m);
      members.push(m);
      tokens.push(accepted.tokenNo);
    }
    return { center, members, tokens };
  })();
  return busyPromise;
}

test.afterAll(async () => {
  if (hasServiceKey()) await deactivateThrowawayCenters();
});

async function waitLive(page: Page, what: string): Promise<void> {
  await expect(board(page), `${what}: live`).toHaveAttribute('data-state', 'live', { timeout: 15_000 });
}

test('AC-13 privacy on the wire: rows exactly token_no, kind, state; settings one integer; no other Supabase URL', async ({ page }) => {
  test.skip(!hasServiceKey(), NEEDS_KEY);
  test.setTimeout(90_000);
  const busy = await busyCenter();
  const supabaseRequests: Request[] = [];
  // Raw body text of every finished board / settings POST, routed by URL to its own list. Board bodies are parsed at
  // assertion time, so a readable body that is not JSON still fails "a JSON array". Ignored, never pushed: requests
  // that failed (aborted by the poller's time limit or by page close: `requestfailed`, never `requestfinished`) and
  // bodies that cannot be read because the page has closed. A board body unreadable while the page is open is
  // recorded and fails the test on its own line.
  const boardBodies: string[] = [];
  const settingsBodies: string[] = [];
  const centerBodies: string[] = []; // 09: response bodies of rpc/tv_center
  const boardReadErrors: string[] = [];
  const supa = (u: string) => /\/(rest|auth|functions|realtime|storage)\/v1\//.test(new URL(u).pathname);
  page.on('request', (r) => {
    if (supa(r.url())) supabaseRequests.push(r);
  });
  page.on('requestfinished', async (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    const list = path.endsWith('/rest/v1/rpc/tv_board')
      ? boardBodies
      : path.endsWith('/rest/v1/rpc/tv_settings')
        ? settingsBodies
        : path.endsWith('/rest/v1/rpc/tv_center')
          ? centerBodies
          : null;
    if (list === null) return;
    let text: string;
    try {
      const res = await req.response();
      if (res === null) throw new Error('no response');
      text = await res.text();
    } catch (e) {
      if (page.isClosed()) return; // cut off by page close: not a body the page used
      if (list === boardBodies) boardReadErrors.push(e instanceof Error ? e.message.slice(0, 200) : String(e));
      return;
    }
    list.push(text);
  });

  await page.goto(`/tv/${busy.center.slug}`);
  await guardBoard(page);
  await waitLive(page, busy.center.slug);
  for (const t of busy.tokens) await expect(page.getByTestId(rowId('tea', t)), `token ${formatToken(t)} shown`).toHaveCount(1);
  await expect.poll(() => boardBodies.length, { message: 'at least 2 board responses', timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await expect.poll(() => settingsBodies.length, { message: 'at least 1 settings response' }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => centerBodies.length, { message: '09: at least 1 tv_center response' }).toBeGreaterThanOrEqual(1);

  let rowsSeen = 0;
  expect(boardReadErrors, 'no board response body unreadable while the page was open').toEqual([]);
  const parse = (t: string): unknown => {
    try {
      return JSON.parse(t);
    } catch {
      return `<not JSON: ${t.slice(0, 80)}>`;
    }
  };
  for (const [i, body] of boardBodies.map(parse).entries()) {
    expect(Array.isArray(body), `board response ${i}: a JSON array`).toBe(true);
    for (const r of body as Record<string, unknown>[]) {
      expect(Object.keys(r).sort(), `board response ${i}: row keys exactly token_no, kind, state`).toEqual(['kind', 'state', 'token_no']);
      rowsSeen += 1;
    }
  }
  expect(rowsSeen, 'board responses carried rows (not vacuous)').toBeGreaterThanOrEqual(2);
  for (const [i, text] of settingsBodies.entries()) {
    expect(text.trim(), `settings response ${i}: one JSON integer`).toMatch(/^\d+$/);
    expect(Number.isInteger(JSON.parse(text)), `settings response ${i}: integer`).toBe(true);
  }
  const others = supabaseRequests
    .map((r) => `${r.method()} ${new URL(r.url()).pathname}`)
    .filter((s) => !/^(POST|OPTIONS) .*\/rest\/v1\/rpc\/tv_(board|center|settings)$/.test(s));
  expect(others, 'no other Supabase URL in the page network log').toEqual([]);
  // 09 (P-12): each name response is the PostgREST scalar reply, one JSON string = the center's name, nothing else
  for (const [i, text] of centerBodies.entries()) {
    expect(text.trim(), `tv_center response ${i}: exactly the JSON string of the center name`).toBe(JSON.stringify(busy.center.name));
  }
});

test('UX-AC-8 unknown, inactive and empty-queue boards identical', async ({ page }) => {
  test.skip(!hasServiceKey(), NEEDS_KEY);
  test.setTimeout(90_000);
  const actorId = await fixtureUserId(PHONES.platformAdmin);
  const inactive = await checkinCenter();
  const m = await freshCheckInMember({ center: inactive, actorId, credits: 2 });
  await checkIn(m); // an open order today, so the inactive case is not vacuous
  await setCenterActive(inactive.id, false);
  const empty = await checkinCenter();
  const unknown = `zz-none-${runId()}`;

  const texts: string[] = [];
  for (const [i, slug] of [unknown, inactive.slug, empty.slug].entries()) {
    const nameRead = page.waitForResponse(isCenterRead, { timeout: 15_000 }); // 09: the page's first tv_center response
    const res = await page.goto(`/tv/${slug}`);
    if (i === 0) await guardBoard(page);
    expect(res?.status(), `/tv/${slug}: HTTP 200`).toBe(200);
    await waitLive(page, slug);
    await nameRead;
    await expect(page.getByTestId('tv-empty-tea'), `${slug}: empty tea`).toHaveText(COPY.empty);
    await expect(page.getByTestId('tv-empty-shake'), `${slug}: empty shake`).toHaveText(COPY.empty);
    if (i === 2) await expect(page.getByTestId('tv-center-name'), `${slug}: active center shows its name`).toHaveText(empty.name);
    else await expect(page.getByTestId('tv-center-name'), `${slug}: no name`).toHaveText('');
    texts.push((await board(page).innerText()).replace(TIME, '<time>').replace(DATE, '<date>'));
  }
  expect(texts[1], 'inactive center = unknown slug').toBe(texts[0]);
  // 09 (UX-AC-21, amends 06 UX-AC-8): the active empty board differs from the unknown slug by its name only. The name
  // is its own <p> (UX-AC-16), so innerText holds it as one whole line between blank lines (a <p>'s margins give two
  // line breaks on each side, collapsed by innerText to the larger run). Removing it: drop the name line, and at that
  // spot only, merge the blank runs before and after it into one run of the larger length (innerText's own collapse
  // rule, as if the element were display:none). Every other character must then equal the unknown slug's text.
  expect(texts[2]!.split(empty.name).length - 1, 'active center: its name exactly once').toBe(1);
  expect(texts[0], 'unknown slug: no center name').not.toContain(empty.name);
  const lines = texts[2]!.split('\n');
  const at = lines.indexOf(empty.name);
  expect(at, 'active center: the name is a whole line of the board text').toBeGreaterThanOrEqual(0);
  let from = at;
  while (from > 0 && lines[from - 1] === '') from--;
  let to = at + 1;
  while (to < lines.length && lines[to] === '') to++;
  const blank = Math.max(at - from, to - (at + 1));
  const withoutName = [...lines.slice(0, from), ...Array<string>(blank).fill(''), ...lines.slice(to)].join('\n');
  expect(withoutName, 'active center with an empty queue = unknown slug apart from the name line').toBe(texts[0]);
});

test('UX-AC-21 no personal data in the DOM', async ({ page }) => {
  test.skip(!hasServiceKey(), NEEDS_KEY);
  test.setTimeout(90_000);
  const busy = await busyCenter();
  await page.goto(`/tv/${busy.center.slug}`);
  await guardBoard(page);
  await waitLive(page, busy.center.slug);
  for (const t of busy.tokens) await expect(page.getByTestId(rowId('tea', t)), `token ${formatToken(t)} shown`).toHaveCount(1);

  const html = await page.evaluate(() => document.documentElement.outerHTML);
  expect(html, 'no +91').not.toMatch(PRIVACY.plus91);
  expect(html, 'no 10-digit run starting 6–9').not.toMatch(PRIVACY.phone);
  expect(html, 'no UUID').not.toMatch(PRIVACY.uuid);
  for (const m of busy.members) {
    expect(html.includes(m.user.name), 'no member display name').toBe(false);
    expect(html.includes(m.user.local), 'no member phone digits').toBe(false);
  }
  // 09 (UX-AC-27, amends 06 UX-AC-21): the center name appears exactly once, as the text of tv-center-name.
  await expect(page.getByTestId('tv-center-name'), 'tv-center-name shows the center name').toHaveText(busy.center.name);
  const html09 = await page.evaluate(() => document.documentElement.outerHTML);
  expect(html09.split(busy.center.name).length - 1, 'center name exactly once in the DOM').toBe(1);
  const holders = await page.evaluate((name) => {
    const out: string[] = [];
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if ((n.textContent ?? '').includes(name)) out.push(n.parentElement?.getAttribute('data-testid') ?? `<${n.parentElement?.tagName ?? '?'}>`);
    }
    return out;
  }, busy.center.name);
  expect(holders, 'that occurrence is the text of tv-center-name').toEqual(['tv-center-name']);
  expect(await page.getByTestId('tv-center-name').textContent(), 'tv-center-name text is exactly the name').toBe(busy.center.name);

  // Visible text of tv-board: only §4 copy, tokens and times (text nodes, so CSS text-transform does not matter).
  const allowed = new Set<string>([
    COPY.eyebrow, COPY.heading, COPY.tea, COPY.shake, COPY.queued, COPY.preparing, COPY.servedTea, COPY.servedShake,
    COPY.unknown, COPY.empty, COPY.connecting, COPY.reconnectingNoTime, COPY.startingTitle, COPY.startingBody,
    COPY.staleTitle, COPY.staleBody, COPY.staleHelp, COPY.fallbackTitle, COPY.fallbackBody, COPY.fallbackStaff,
    COPY.clockPlaceholder, 'Token', busy.center.name,
  ]);
  const patterns = [/^\d{3,4}$/, /^\d{2}:\d{2}(:\d{2})?$/, /^Live · updated( \d{2}:\d{2}:\d{2})?$/, /^Reconnecting… · last updated( \d{2}:\d{2}:\d{2})?$/, /^\+\d+ more waiting$/,
    /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/];
  const nodes = await board(page).evaluate((el) => {
    const out: string[] = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    }
    return out;
  });
  expect(nodes.length, 'tv-board has text').toBeGreaterThan(0);
  const odd = nodes.filter((t) => !allowed.has(t) && !patterns.some((p) => p.test(t)));
  expect(odd, 'tv-board text is only copy, tokens and times').toEqual([]);
});

test('UX-AC-27 no tokens in the server HTML', async ({ request }) => {
  test.skip(!hasServiceKey(), NEEDS_KEY);
  test.setTimeout(90_000);
  const busy = await busyCenter();
  const res = await request.get(`/tv/${busy.center.slug}`, { headers: { accept: 'text/html' } });
  const body = await res.text();
  expect(body, '06 TV board not built').toContain('data-state="starting"');
  expect(res.status(), 'HTTP 200').toBe(200);
  expect(body, 'no tv-row- test id').not.toContain('tv-row-');
  expect(body, 'no tv-token test id').not.toContain('data-testid="tv-token"');
  expect(body, 'no tv-status test id').not.toContain('data-testid="tv-status"');
  expect(body, 'no token_no (no row data in the RSC payload)').not.toContain('token_no');
  for (const t of busy.tokens) {
    const shown = formatToken(t);
    expect(body, `open token ${shown} not inside a tv-row element`).not.toMatch(new RegExp(`data-testid="tv-row-[a-z]+-${shown}"`));
  }
  for (const m of busy.members) expect(body.includes(m.user.name), 'no member display name').toBe(false);
  expect(body.includes(busy.center.name), 'no center name').toBe(false);
});

// 07-B B8b (UX-AC-B18; spec UX §B8.2 "TV board: no change"): a guest visit at the busy throwaway center (two member
// tokens already queued there) is created by pool staff of that center (createGuestVisit, service role; T-B7) and
// ended in `finally` (spec §10). Its tea row must read exactly like a member's queued tea row: same column, same row
// markup, same status word, token in the same shared sequence; no "Guest" anywhere in the page text.
// Status word: 06 spec §4 `tv.state.queued` = "Waiting" (COPY.queued; UX-AC-B18 erratum, owner 15 Dec, 5982415).
// Expected first result: GREEN on arrival (plan B8b, P-B12: TV unchanged by design).
test('tv real: UX-AC-B18 a guest tea token shows Waiting like a member token, no "Guest"', async ({ page }) => {
  test.skip(!hasServiceKey(), NEEDS_KEY);
  test.setTimeout(90_000);
  const busy = await busyCenter();
  const staff = await freshPoolStaff(busy.center);
  let guest: { visitId: string; tokenNo: number } | null = null;
  try {
    guest = await createGuestVisit(busy.center.id, staff.id);
    expect(busy.tokens, 'guest token follows the member tokens (shared per-center sequence, D-46)').not.toContain(guest.tokenNo);
    expect(guest.tokenNo, 'guest token after the member tokens').toBeGreaterThan(Math.max(...busy.tokens));

    await page.goto(`/tv/${busy.center.slug}`);
    await guardBoard(page);
    await waitLive(page, busy.center.slug);
    const member = page.getByTestId(rowId('tea', busy.tokens[0]!));
    const g = page.getByTestId(rowId('tea', guest.tokenNo));
    await expect(member, 'member tea row shown').toHaveCount(1);
    await expect(g, `guest tea row ${formatToken(guest.tokenNo)} shown`).toHaveCount(1);

    // Same column (Tea), same status word as a member's queued tea.
    await expect(page.getByTestId('tv-column-tea').getByTestId(rowId('tea', guest.tokenNo)), 'guest row in the Tea column').toHaveCount(1);
    await expect(g.getByTestId('tv-status')).toHaveText(COPY.queued);
    await expect(member.getByTestId('tv-status')).toHaveText(COPY.queued);
    await expect(g.getByTestId('tv-token')).toHaveText(formatToken(guest.tokenNo));
    // No shake row for either: both shakes are locked until the tea is done.
    await expect(page.getByTestId(rowId('shake', guest.tokenNo)), 'no guest shake row (locked)').toHaveCount(0);
    await expect(page.getByTestId(rowId('shake', busy.tokens[0]!)), 'no member shake row (locked)').toHaveCount(0);

    // Row markup identical to the member row once the token digits are neutralised (classes, attributes, text).
    const shape = (tok: number) =>
      page.getByTestId(rowId('tea', tok)).evaluate((el, t) => {
        const tokenText = t;
        return el.outerHTML.split(tokenText).join('<token>');
      }, formatToken(tok));
    expect(await shape(guest.tokenNo), 'guest row markup = member row markup').toBe(await shape(busy.tokens[0]!));

    // No "Guest" (any case) in the page's visible text or the board's accessible text.
    const text = await page.evaluate(() => document.body.innerText);
    expect(text, 'page text holds no "Guest"').not.toMatch(/guest/i);
    expect(await board(page).innerText(), 'board text holds no "Guest"').not.toMatch(/guest/i);
    const aria = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[aria-label],[title],[alt]')).flatMap((e) => ['aria-label', 'title', 'alt'].map((a) => e.getAttribute(a) ?? '')),
    );
    expect(aria.join(' '), 'no "Guest" in aria-label/title/alt').not.toMatch(/guest/i);
  } finally {
    if (guest) await endGuestVisit({ visitId: guest.visitId, actorId: staff.id });
  }
});

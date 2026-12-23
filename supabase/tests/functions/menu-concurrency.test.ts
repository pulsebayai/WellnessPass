// 08-B step B5: menu writes and the counter never block each other (NFR-1), menu writes serialise per center and kind
// (advisory class 8), and a center deactivated meanwhile ends a menu write in center_inactive (AC-B10). Spec 08-B
// Test strategy §5 cases 1–5; lock order (spec "Lock order"; architecture.md D-66): idempotency key → center FOR SHARE
// → pg_advisory_xact_lock(8, hashtext(center_id || ':' || kind)) → menu_items rows FOR NO KEY UPDATE.
// Method (spec §5): T1 runs on its own direct Postgres connection (jsr:@db/postgres, the connect04 / openT1 pattern
// of admin-sql-concurrency.test.ts) and stays open; T2 is an HTTP call (member-checkin, queue-action guest or
// console-admin menu.*). A poller samples pg_blocking_pids every 50 ms. "Not blocked" = T2 answers while T1 is still
// open and T1's pid never appears in the blocking pids of a backend running T2's SQL function. "Waits" = such a
// backend is seen with T1's pid in its blocking pids before T1 ends.
// LOCAL STACK ONLY (`ignore: !LOCAL`, direct SUPABASE_DB_URL to 127.0.0.1/localhost; not in regression.yml, R-T6).
// Data: throwaway centers e2e-tmp-<runId>-<n> with TEST_MENU (checkinCenter); pool center admins / staff / members
// (+91 90000 6xxxx–9xxxx, never deleted, D-38); members get their own grants (freshCheckInMember); the platform admin
// only at throwaway centers. Every visit started here is ended in `finally` through the real writer (staff cancel
// without refund, endVisit); every T1 is committed or rolled back in `finally`; connections closed. New labels carry
// the run marker `E2E menu <runId>`. No fixture center or wallet is touched.
// Expected RED before B5's code: the console-admin `menu.*` calls (cases 3, 4, 5) answer 400 invalid_request (unknown
// action) where 200 / 409 is expected, and the "waits" assertions of cases 4 and 5 find no waiter (the 400 comes back
// before any SQL). Green on arrival (listed in the handoff): cases 1 and 2 (T1 runs the B3 SQL functions directly; T2
// is member-checkin / queue-action, unchanged by B5) and cleanup.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, optional SUPABASE_DB_URL.
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { Client } from 'jsr:@db/postgres@0.19.5';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession } from './test-utils/session.ts';
import {
  callCheckin, checkinBody, checkinCenter, freshCheckInMember, type Res, sha256Hex,
} from './test-utils/checkin.ts';
import { callQueue, endVisit } from './test-utils/queue.ts';
import { guestBody } from './test-utils/guest.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_LOCAL = /^postgres(ql)?:\/\/[^@/]*@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DB_URL);
const ADMIN_FN = `${URL_}/functions/v1/console-admin`;
const OPTS = { ignore: !LOCAL, sanitizeOps: false, sanitizeResources: false };
/** T2 must answer within this while T1 is open ("not blocked"); a waiter must be seen within this ("waits"). */
const ANSWER_MS = 8_000;
const POLL_MS = 50;

const personas = new Personas();
const admin = personas.admin;
const MARK = `E2E menu ${personas.runId}`;
const label = (suffix: string) => `${MARK} ${suffix}`;
const startedVisits = new Set<string>();
/** Staff (or center admin) id per visit, for endVisit. */
const visitEnder = new Map<string, string>();

type Actor = Persona & { s: TestSession };
async function actor(p: Persona): Promise<Actor> {
  return { ...p, s: await sessionFor(p.id, admin) };
}

// ---------------------------------------------------------------------------------------------------------------
// Direct Postgres (local only)

const opened = new Set<Client>();
async function connect(): Promise<Client> {
  if (!DB_LOCAL) throw new Error('menu-concurrency runs only against the local stack (non-local SUPABASE_DB_URL)');
  const u = new URL(DB_URL);
  const c = new Client({
    hostname: u.hostname, port: Number(u.port || '5432'), user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password), database: u.pathname.slice(1) || 'postgres', tls: { enabled: false },
  });
  await c.connect();
  opened.add(c);
  return c;
}
async function disconnect(c: Client): Promise<void> {
  opened.delete(c);
  await c.end().catch(() => {});
}
async function q<R>(c: Client, text: string, ...args: unknown[]): Promise<R[]> {
  return (await c.queryObject<R>(text, args)).rows;
}
let pollP: Promise<Client> | null = null;
const poller = () => (pollP ??= connect());

type T1 = { pid: number; run: (sql: string, ...args: unknown[]) => Promise<Record<string, unknown>>; commit: () => Promise<void>; close: () => Promise<void> };

/** T1: a transaction held open on its own connection. `run` executes one SQL function call returning jsonb. */
async function openT1(): Promise<T1> {
  const conn = await connect();
  await conn.queryArray('begin');
  const [{ pid }] = await q<{ pid: number }>(conn, 'select pg_backend_pid() as pid');
  let open = true;
  return {
    pid,
    async run(sql: string, ...args: unknown[]) {
      const [row] = await q<{ r: string }>(conn, `select (${sql})::text as r`, ...args);
      return JSON.parse(row.r) as Record<string, unknown>;
    },
    async commit() {
      if (open) {
        open = false;
        await conn.queryArray('commit');
      }
    },
    async close() {
      if (open) {
        open = false;
        await conn.queryArray('rollback').catch(() => {});
      }
      await disconnect(conn);
    },
  };
}

/** Backends running `fn` whose blocking pids contain T1's pid (the poller and T1 excluded). */
async function blockedBy(t1pid: number, fn: string): Promise<number> {
  const [r] = await q<{ n: number }>(await poller(),
    `select count(*)::int as n from pg_stat_activity a
      where $1::int = any (pg_blocking_pids(a.pid)) and strpos(a.query, $2::text) > 0
        and a.pid not in ($1::int, pg_backend_pid())`, t1pid, fn);
  return r.n;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "Not blocked": starts T2, samples every 50 ms until it answers (≤ ANSWER_MS) while T1 stays open; T1's pid is never
 * in the blocking pids of a backend running `fn`. Returns T2's answer. */
async function notBlocked(t1: T1, fn: string, call: () => Promise<Res>, lbl: string): Promise<Res> {
  let done = false;
  let seen = 0;
  let samples = 0;
  const p = call().finally(() => {
    done = true;
  });
  const t0 = Date.now();
  while (!done && Date.now() - t0 < ANSWER_MS) {
    seen += await blockedBy(t1.pid, fn);
    samples++;
    await sleep(POLL_MS);
  }
  assert(done, `${lbl}: no answer within ${ANSWER_MS} ms while T1 (pid ${t1.pid}) is open: blocked (${seen} blocked samples)`);
  assertEquals(seen, 0, `${lbl}: T1 pid ${t1.pid} seen in the blocking pids of a ${fn} backend (${samples} samples)`);
  console.log(`notBlocked ${lbl}: answered in ${Date.now() - t0} ms, ${samples} samples, T1 never blocking`);
  return await p;
}

/** "Waits": starts T2 and returns once a backend running `fn` has T1's pid in its blocking pids (≤ ANSWER_MS); T2 has
 * not answered by then. The caller ends T1 and then awaits `answer` (wrapped, so awaiting waits() never awaits T2). */
async function waits(t1: T1, fn: string, call: () => Promise<Res>, lbl: string): Promise<{ answer: Promise<Res> }> {
  let done = false;
  let early: Res | null = null;
  const p = call().then((r) => {
    done = true;
    early = r;
    return r;
  });
  const t0 = Date.now();
  for (;;) {
    if ((await blockedBy(t1.pid, fn)) > 0) break;
    if (done) assert(false, `${lbl}: answered before waiting on T1 (pid ${t1.pid}): ${(early as Res | null)?.status} ${(early as Res | null)?.text.slice(0, 200)}`);
    assert(Date.now() - t0 < ANSWER_MS, `${lbl}: no ${fn} backend blocked by T1 (pid ${t1.pid}) within ${ANSWER_MS} ms`);
    await sleep(POLL_MS);
  }
  assert(!done, `${lbl}: answered while T1 is open`);
  console.log(`waits ${lbl}: ${fn} backend blocked by T1 pid ${t1.pid} after ${Date.now() - t0} ms`);
  return { answer: p };
}

// ---------------------------------------------------------------------------------------------------------------
// Transport and SQL calls

async function callAdmin(token: string, body: Record<string, unknown>): Promise<Res> {
  const res = await fetch(ADMIN_FN, {
    method: 'POST',
    headers: { apikey: ANON, 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

const H = () => sha256Hex(crypto.randomUUID());

/** Read order of one kind (kind, sort_order, id), as the web read and admin_reorder_menu_items see it. */
async function kindIds(centerId: string, kind: string): Promise<string[]> {
  const { data, error } = await admin.from('menu_items').select('id').eq('center_id', centerId).eq('kind', kind)
    .order('sort_order').order('id');
  if (error) throw new Error(`menu read: ${error.message}`);
  return (data as { id: string }[]).map((r) => r.id);
}
async function itemOf(id: string) {
  const { data, error } = await admin.from('menu_items').select('label, sort_order, is_active').eq('id', id).single();
  if (error) throw new Error(`menu item read: ${error.message}`);
  return data as { label: string; sort_order: number; is_active: boolean };
}

async function t1Rename(t1: T1, actorId: string, centerId: string, itemId: string, expected: string, lbl: string) {
  const r = await t1.run('public.admin_rename_menu_item($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::text, $7::text)',
    actorId, crypto.randomUUID(), await H(), centerId, itemId, expected, lbl);
  assertEquals(r.ok, true, `T1 rename: ${JSON.stringify(r)}`);
}
async function t1SetActive(t1: T1, actorId: string, centerId: string, itemId: string, active: boolean) {
  const r = await t1.run('public.admin_set_menu_item_active($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::boolean)',
    actorId, crypto.randomUUID(), await H(), centerId, itemId, active);
  assertEquals(r.ok, true, `T1 set active ${active}: ${JSON.stringify(r)}`);
}
async function t1Reorder(t1: T1, actorId: string, centerId: string, kind: string, expected: string[], ids: string[]) {
  const r = await t1.run('public.admin_reorder_menu_items($1::uuid, $2::uuid, $3::text, $4::uuid, $5::public.menu_item_kind, $6::uuid[], $7::uuid[])',
    actorId, crypto.randomUUID(), await H(), centerId, kind, expected, ids);
  assertEquals(r.ok, true, `T1 reorder: ${JSON.stringify(r)}`);
}

function track(visitId: string, enderId: string): void {
  startedVisits.add(visitId);
  visitEnder.set(visitId, enderId);
}
async function endTracked(visitId: string): Promise<void> {
  const by = visitEnder.get(visitId);
  if (by) await endVisit(admin, by, visitId);
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Check-in during a menu write (NFR-1)

Deno.test({
  ...OPTS,
  name: '§5.1 NFR-1 check-in during a menu write: T1 holds admin_rename_menu_item / admin_set_menu_item_active(false) / admin_reorder_menu_items on Ginger (tea_flavor) uncommitted; a pool member\'s member-checkin naming Ginger → 200 while T1 is open, never blocked, tea.label = the label before T1 (MVCC); after the rename commits the next check-in carries the new label; after the deactivation commits → menu_item_unavailable',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const ca = await personas.poolMember({ role: 'center_admin', centerId: a.id });
    const m = await freshCheckInMember(personas, [{ center: a, credits: 5 }]);
    const ms = await sessionFor(m.id, admin);
    const checkIn = async (lbl: string, during: T1 | null, tea: 'ginger' | 'lemon' = 'ginger'): Promise<Res> => {
      const call = () => callCheckin(ms.accessToken, checkinBody(a, { tea }));
      const r = during ? await notBlocked(during, 'member_check_in', call, lbl) : await call();
      if (r.status === 200 && r.body?.ok === true) track(r.body.visitId, ca.id);
      return r;
    };
    const visits: string[] = [];
    const ok = (r: Res, lbl: string) => {
      assertEquals(r.status, 200, `${lbl}: ${r.text.slice(0, 300)}`);
      visits.push(r.body.visitId);
    };
    try {
      // rename
      let t1 = await openT1();
      try {
        await t1Rename(t1, ca.id, a.id, a.items.ginger, 'Ginger', label('Ginger'));
        const r = await checkIn('check-in ∥ rename', t1);
        ok(r, 'check-in ∥ rename');
        assertEquals(r.body.tea.label, 'Ginger', 'old label while the rename is uncommitted (MVCC)');
        await t1.commit();
      } finally {
        await t1.close();
      }
      await endTracked(visits[visits.length - 1]);
      const after = await checkIn('check-in after the rename', null);
      ok(after, 'check-in after the rename');
      assertEquals(after.body.tea.label, label('Ginger'), 'new label after commit');
      await endTracked(visits[visits.length - 1]);

      // reorder
      t1 = await openT1();
      try {
        const cur = await kindIds(a.id, 'tea_flavor');
        await t1Reorder(t1, ca.id, a.id, 'tea_flavor', cur, [...cur].reverse());
        ok(await checkIn('check-in ∥ reorder', t1), 'check-in ∥ reorder');
        await t1.commit();
      } finally {
        await t1.close();
      }
      await endTracked(visits[visits.length - 1]);

      // deactivate
      t1 = await openT1();
      try {
        await t1SetActive(t1, ca.id, a.id, a.items.ginger, false);
        const r = await checkIn('check-in ∥ deactivate', t1);
        ok(r, 'check-in ∥ deactivate');
        assertEquals(r.body.tea.label, label('Ginger'), 'still offered while the deactivation is uncommitted');
        await t1.commit();
      } finally {
        await t1.close();
      }
      await endTracked(visits[visits.length - 1]);
      const gone = await checkIn('check-in after the deactivation', null);
      assertEquals(gone.body?.code, 'menu_item_unavailable', `after commit: ${gone.status} ${gone.text.slice(0, 200)}`);
    } finally {
      for (const v of visits) await endTracked(v);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Guest visit during a menu write

Deno.test({
  ...OPTS,
  name: '§5.2 NFR-1 guest visit during a menu write: T1 holds admin_rename_menu_item, then admin_set_menu_item_active(false), on Ginger uncommitted; queue-action guest (pool staff) naming Ginger → 200 while T1 is open, never blocked; each guest visit ended',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const ca = await personas.poolMember({ role: 'center_admin', centerId: a.id });
    const staff = await actor(await personas.poolMember({ role: 'staff', centerId: a.id }));
    const visits: string[] = [];
    try {
      for (const [lbl, write] of [
        ['guest ∥ rename', (t1: T1) => t1Rename(t1, ca.id, a.id, a.items.ginger, 'Ginger', label('Guest ginger'))],
        ['guest ∥ deactivate', (t1: T1) => t1SetActive(t1, ca.id, a.id, a.items.ginger, false)],
      ] as [string, (t1: T1) => Promise<void>][]) {
        const t1 = await openT1();
        try {
          await write(t1);
          const r = await notBlocked(t1, 'queue_create_guest_visit', () => callQueue(staff.s.accessToken, guestBody(a)), lbl);
          assertEquals(r.status, 200, `${lbl}: ${r.text.slice(0, 300)}`);
          visits.push(r.body.visitId);
          track(r.body.visitId, staff.id);
          await t1.commit();
        } finally {
          await t1.close();
        }
      }
    } finally {
      for (const v of visits) await endTracked(v);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Menu write during a check-in

Deno.test({
  ...OPTS,
  name: '§5.3 NFR-1 menu write during a check-in: T1 holds member_check_in naming Ginger uncommitted (center FOR SHARE, FOR KEY SHARE on the menu rows); console-admin menu.rename and then menu.deactivate of Ginger (pool CA) → 200 while T1 is open, never blocked; T1 rolled back (no visit kept)',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: a.id }));
    const m = await freshCheckInMember(personas, [{ center: a, credits: 2 }]);
    const t1 = await openT1();
    try {
      const r = await t1.run('public.member_check_in($1::uuid, $2::uuid, $3::text, $4::text, $5::uuid, false, $6::uuid, $7::uuid, null)',
        m.id, crypto.randomUUID(), await H(), a.slug, a.items.ginger, a.items.hot, a.items.vanilla);
      assertEquals(r.ok, true, `T1 check-in: ${JSON.stringify(r)}`);
      const rn = await notBlocked(t1, 'admin_rename_menu_item', () => callAdmin(ca.s.accessToken, {
        action: 'menu.rename', idempotencyKey: crypto.randomUUID(), centerId: a.id, itemId: a.items.ginger,
        expectedLabel: 'Ginger', label: label('Ginger x'),
      }), 'menu.rename ∥ check-in');
      assertEquals([rn.status, rn.body], [200, { ok: true, itemId: a.items.ginger, label: label('Ginger x') }], `menu.rename: ${rn.text.slice(0, 200)}`);
      const off = await notBlocked(t1, 'admin_set_menu_item_active', () => callAdmin(ca.s.accessToken, {
        action: 'menu.deactivate', idempotencyKey: crypto.randomUUID(), centerId: a.id, itemId: a.items.ginger,
      }), 'menu.deactivate ∥ check-in');
      assertEquals(off.status, 200, `menu.deactivate: ${off.text.slice(0, 200)}`);
      assertEquals(off.body?.isActive, false, 'deactivated');
    } finally {
      await t1.close();
    }
    const v = await admin.from('visits').select('id', { count: 'exact', head: true }).eq('center_id', a.id);
    assertEquals(v.count, 0, 'T1 rolled back: no visit at A');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Menu writes serialise per center and kind

Deno.test({
  ...OPTS,
  name: '§5.4 menu writes serialise per center and kind: T1 holds a rename at A/tea_flavor; a console-admin menu.reorder at A/tea_flavor waits (T1 in its blocking pids) and answers 200 after the commit (the rename kept the order); meanwhile menu.add at A/shake and at B/tea_flavor → 200, not blocked. Then T1 holds a reorder at A/tea_flavor; a menu.reorder with the order read before T1 waits and answers 409 state_changed',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const b = await checkinCenter(personas, true);
    const caA = await actor(await personas.poolMember({ role: 'center_admin', centerId: a.id }));
    const caB = await actor(await personas.poolMember({ role: 'center_admin', centerId: b.id }));
    // (a) rename held, reorder waits → ok
    let t1 = await openT1();
    let pending: Promise<Res> | null = null;
    try {
      await t1Rename(t1, caA.id, a.id, a.items.ginger, 'Ginger', label('Serial'));
      const cur = await kindIds(a.id, 'tea_flavor');
      const want = [...cur].reverse();
      pending = (await waits(t1, 'admin_reorder_menu_items', () => callAdmin(caA.s.accessToken, {
        action: 'menu.reorder', idempotencyKey: crypto.randomUUID(), centerId: a.id, kind: 'tea_flavor', expectedItemIds: cur, itemIds: want,
      }), 'menu.reorder A/tea_flavor ∥ rename A/tea_flavor')).answer;
      const shake = await notBlocked(t1, 'admin_add_menu_item', () => callAdmin(caA.s.accessToken, {
        action: 'menu.add', idempotencyKey: crypto.randomUUID(), centerId: a.id, kind: 'shake', label: label('A shake'),
      }), 'menu.add A/shake ∥ rename A/tea_flavor');
      assertEquals(shake.status, 200, `A/shake: ${shake.text.slice(0, 200)}`);
      const other = await notBlocked(t1, 'admin_add_menu_item', () => callAdmin(caB.s.accessToken, {
        action: 'menu.add', idempotencyKey: crypto.randomUUID(), centerId: b.id, kind: 'tea_flavor', label: label('B tea'),
      }), 'menu.add B/tea_flavor ∥ rename A/tea_flavor');
      assertEquals(other.status, 200, `B/tea_flavor: ${other.text.slice(0, 200)}`);
      await t1.commit();
      const r = await pending;
      pending = null;
      assertEquals([r.status, r.body], [200, { ok: true, kind: 'tea_flavor', itemIds: want }], `reorder after the rename: ${r.text.slice(0, 200)}`);
    } finally {
      await t1.close();
      if (pending) await pending.catch(() => {});
    }
    // (b) reorder held, a reorder with the old expected order waits → state_changed
    t1 = await openT1();
    try {
      const cur = await kindIds(a.id, 'tea_flavor');
      await t1Reorder(t1, caA.id, a.id, 'tea_flavor', cur, [cur[1], cur[0], ...cur.slice(2)]);
      pending = (await waits(t1, 'admin_reorder_menu_items', () => callAdmin(caA.s.accessToken, {
        action: 'menu.reorder', idempotencyKey: crypto.randomUUID(), centerId: a.id, kind: 'tea_flavor', expectedItemIds: cur, itemIds: [...cur].reverse(),
      }), 'menu.reorder A/tea_flavor ∥ reorder A/tea_flavor')).answer;
      await t1.commit();
      const r = await pending;
      pending = null;
      assertEquals([r.status, r.body], [409, { ok: false, code: 'state_changed' }], `reorder after T1's reorder: ${r.text.slice(0, 200)}`);
    } finally {
      await t1.close();
      if (pending) await pending.catch(() => {});
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 5. AC-B10 center deactivated meanwhile

Deno.test({
  ...OPTS,
  name: '§5.5 AC-B10 center deactivated meanwhile: T1 holds admin_set_center_active(A, false) uncommitted (platform admin); a console-admin menu.rename at A (pool CA) waits (T1 in its blocking pids) and after the commit answers 409 center_inactive; the key is stored (same key replays 409 center_inactive); no menu row changed and no menu.* audit row written',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: a.id }));
    const pa = await personas.platformAdmin();
    const before = await itemOf(a.items.ginger);
    const body = {
      action: 'menu.rename', idempotencyKey: crypto.randomUUID(), centerId: a.id, itemId: a.items.ginger,
      expectedLabel: 'Ginger', label: label('Late'),
    };
    const t1 = await openT1();
    let pending: Promise<Res> | null = null;
    try {
      const r = await t1.run('public.admin_set_center_active($1::uuid, $2::uuid, $3::text, $4::uuid, false, $5::text)',
        pa.id, crypto.randomUUID(), await H(), a.id, 'E2E menu concurrency');
      assertEquals(r.ok, true, `T1 deactivate: ${JSON.stringify(r)}`);
      pending = (await waits(t1, 'admin_rename_menu_item', () => callAdmin(ca.s.accessToken, body), 'menu.rename ∥ center deactivation')).answer;
      await t1.commit();
      const res = await pending;
      pending = null;
      assertEquals([res.status, res.body], [409, { ok: false, code: 'center_inactive' }], `after the commit: ${res.text.slice(0, 200)}`);
    } finally {
      await t1.close();
      if (pending) await pending.catch(() => {});
    }
    const idem = await admin.from('idempotency_keys').select('action').eq('actor_id', ca.id).eq('key', body.idempotencyKey);
    assertEquals(idem.data, [{ action: 'menu.rename' }], 'key stored');
    const replay = await callAdmin(ca.s.accessToken, body);
    assertEquals([replay.status, replay.body], [409, { ok: false, code: 'center_inactive' }], 'same key replays 409');
    assertEquals(await itemOf(a.items.ginger), before, 'Ginger unchanged');
    const audit = await admin.from('audit_events').select('id', { count: 'exact', head: true }).eq('center_id', a.id).like('action', 'menu.%');
    assertEquals(audit.count, 0, 'no menu.* audit row');
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 10 step S5: AC-15 member half (10 spec AC-15, D-68). The last active shake_ice item is deactivated by a center
// admin while a member checks in with it. Lock order unchanged: the admin write takes center FOR SHARE → class 8 →
// the item FOR NO KEY UPDATE; the check-in takes center FOR SHARE and FOR KEY SHARE on the item (order FK), so neither
// blocks the other and each sees the other's committed state only. Both commit orders: (a) the check-in commits while
// the deactivation is open → 200 with ice (MVCC: item still active); after the deactivation commits ice is no longer
// offered → the same iceId is menu_item_unavailable and iceId null is accepted without ice; (b) the check-in holds
// (direct SQL, 10-argument member_check_in with p_ice_id) while console-admin menu.deactivate commits → 200, then the
// check-in commits with the ice snapshot. Never a 500. Local stack only (OPTS); the guest half is S6.
// Expected RED before S5's code: in (a) member-checkin drops iceId, so SQL sees no ice at a centre that offers it →
// 409 menu_item_unavailable (want 200 with shake.iceId/iceLabel). (b) is green on arrival (SQL path from S3).

Deno.test({
  ...OPTS,
  name: '§10.1 (10 AC-15 member half) last ice item deactivated ∥ check-in with it, both commit orders, never 500: (a) T1 holds admin_set_menu_item_active(With ice, false) uncommitted; member-checkin with iceId = With ice → 200 while T1 is open, not blocked, shake.iceId/iceLabel = With ice; after T1 commits the same iceId → 409 menu_item_unavailable and iceId null → 200 without ice keys; (b) With ice reactivated; T1 holds member_check_in with p_ice_id = With ice uncommitted; console-admin menu.deactivate of it → 200 while T1 is open, not blocked; T1 commits → its shake order keeps the ice snapshot',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const up = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: a.id, p_kind: 'shake_ice', p_code: 'with-ice', p_label: 'With ice', p_sort_order: 10, p_is_active: true,
    });
    assert(!up.error && typeof up.data === 'string', `setup: shake_ice item: ${up.error?.code ?? 'no id'}`);
    const ice = up.data as string;
    const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: a.id }));
    const m = await freshCheckInMember(personas, [{ center: a, credits: 5 }]);
    const ms = await sessionFor(m.id, admin);
    const visits: string[] = [];
    const checkIn = (iceId: string | null) => callCheckin(ms.accessToken, checkinBody(a, {}, { iceId }));
    const no500 = (r: Res, lbl: string) => assert(r.status < 500, `${lbl}: ${r.status} ${r.text.slice(0, 200)}`);
    try {
      // (a) deactivation open, check-in commits first
      let t1 = await openT1();
      try {
        await t1SetActive(t1, ca.id, a.id, ice, false);
        const r = await notBlocked(t1, 'member_check_in', () => checkIn(ice), 'check-in with ice ∥ deactivate last ice');
        no500(r, 'check-in ∥ deactivate');
        assertEquals(r.status, 200, `check-in ∥ deactivate: ${r.text.slice(0, 300)}`);
        visits.push(r.body.visitId);
        track(r.body.visitId, ca.id);
        assertEquals([r.body.shake.iceId, r.body.shake.iceLabel], [ice, 'With ice'], 'ice kept (item active in the check-in\'s snapshot)');
        await t1.commit();
      } finally {
        await t1.close();
      }
      await endTracked(visits[visits.length - 1]);
      const gone = await checkIn(ice);
      no500(gone, 'after deactivation, with ice');
      assertEquals([gone.status, gone.body], [409, { ok: false, code: 'menu_item_unavailable' }], 'ice no longer offered: the ice id is refused');
      const plain = await checkIn(null);
      no500(plain, 'after deactivation, iceId null');
      assertEquals(plain.status, 200, `iceId null once ice is not offered: ${plain.text.slice(0, 300)}`);
      visits.push(plain.body.visitId);
      track(plain.body.visitId, ca.id);
      assertEquals(['iceId' in plain.body.shake, 'iceLabel' in plain.body.shake], [false, false], 'no ice keys');
      await endTracked(plain.body.visitId);

      // (b) check-in open, deactivation commits first
      t1 = await openT1();
      try {
        await t1SetActive(t1, ca.id, a.id, ice, true);
        await t1.commit();
      } finally {
        await t1.close();
      }
      t1 = await openT1();
      let held: string | null = null;
      try {
        const r = await t1.run('public.member_check_in($1::uuid, $2::uuid, $3::text, $4::text, $5::uuid, false, $6::uuid, $7::uuid, null, $8::uuid)',
          m.id, crypto.randomUUID(), await H(), a.slug, a.items.ginger, a.items.hot, a.items.vanilla, ice);
        assertEquals(r.ok, true, `T1 check-in with ice: ${JSON.stringify(r)}`);
        held = r.visitId as string;
        const off = await notBlocked(t1, 'admin_set_menu_item_active', () => callAdmin(ca.s.accessToken, {
          action: 'menu.deactivate', idempotencyKey: crypto.randomUUID(), centerId: a.id, itemId: ice,
        }), 'menu.deactivate last ice ∥ check-in with it');
        no500(off, 'menu.deactivate ∥ check-in');
        assertEquals(off.status, 200, `menu.deactivate: ${off.text.slice(0, 200)}`);
        assertEquals(off.body?.isActive, false, 'deactivated (shake_ice is exempt from last_active_item)');
        await t1.commit();
      } finally {
        await t1.close();
      }
      assert(held, 'T1 visit id');
      visits.push(held);
      track(held, ca.id);
      const o = await admin.from('orders').select('ice_id, ice_code, ice_label').eq('visit_id', held).eq('kind', 'shake').single();
      assertEquals(o.data, { ice_id: ice, ice_code: 'with-ice', ice_label: 'With ice' }, 'committed check-in keeps the ice it read');
    } finally {
      for (const v of visits) await endTracked(v);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// 10 step S6: AC-15 guest half (10 spec AC-15, AC-9, D-68). As §10.1 for queue-action `guest`: the last active
// shake_ice item is deactivated by a center admin while staff create a guest visit with it. Guest lock order
// unchanged: key → center FOR SHARE → class 4; the guest's order insert takes FOR KEY SHARE on the item (order FK), the
// admin write center FOR SHARE → class 8 → the item FOR NO KEY UPDATE, so neither blocks the other. Both commit orders:
// (a) the guest create commits while the deactivation is open → 200 with ice; after the deactivation commits the same
// iceId → 409 menu_item_unavailable and iceId null → 200 without ice keys; (b) T1 holds the 9-argument
// queue_create_guest_visit with p_ice_id (direct SQL) while console-admin menu.deactivate commits → 200, then T1
// commits with the ice snapshot. Never a 500. Local stack only (OPTS). Every guest visit is ended in `finally`.
// Expected RED before S6's code: in (a) queue-action refuses the 8-key guest body → 400 invalid_request (want 200 with
// shake.iceId/iceLabel). (b) is green on arrival (SQL path from S3).

Deno.test({
  ...OPTS,
  name: '§10.2 (10 AC-15 guest half) last ice item deactivated ∥ guest create with it, both commit orders, never 500: (a) T1 holds admin_set_menu_item_active(With ice, false) uncommitted; queue-action guest with iceId = With ice → 200 while T1 is open, not blocked, shake.iceId/iceLabel = With ice; after T1 commits the same iceId → 409 menu_item_unavailable and iceId null → 200 without ice keys; (b) With ice reactivated; T1 holds queue_create_guest_visit with p_ice_id = With ice uncommitted; console-admin menu.deactivate of it → 200 while T1 is open, not blocked; T1 commits → its shake order keeps the ice snapshot',
  fn: async () => {
    const a = await checkinCenter(personas, true);
    const up = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: a.id, p_kind: 'shake_ice', p_code: 'with-ice', p_label: 'With ice', p_sort_order: 10, p_is_active: true,
    });
    assert(!up.error && typeof up.data === 'string', `setup: shake_ice item: ${up.error?.code ?? 'no id'}`);
    const ice = up.data as string;
    const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: a.id }));
    const staff = await actor(await personas.poolMember({ role: 'staff', centerId: a.id }));
    const visits: string[] = [];
    const guest = (iceId: string | null) => callQueue(staff.s.accessToken, guestBody(a, {}, { iceId }));
    const no500 = (r: Res, lbl: string) => assert(r.status < 500, `${lbl}: ${r.status} ${r.text.slice(0, 200)}`);
    const keep = (r: Res) => {
      if (r.status === 200 && r.body?.ok === true) {
        visits.push(r.body.visitId);
        track(r.body.visitId, staff.id);
      }
    };
    try {
      // (a) deactivation open, guest create commits first
      let t1 = await openT1();
      try {
        await t1SetActive(t1, ca.id, a.id, ice, false);
        const r = await notBlocked(t1, 'queue_create_guest_visit', () => guest(ice), 'guest with ice ∥ deactivate last ice');
        keep(r);
        no500(r, 'guest ∥ deactivate');
        assertEquals(r.status, 200, `guest ∥ deactivate: ${r.text.slice(0, 300)}`);
        assertEquals([r.body.shake.iceId, r.body.shake.iceLabel], [ice, 'With ice'], 'ice kept (item active in the guest create\'s snapshot)');
        await t1.commit();
      } finally {
        await t1.close();
      }
      const gone = await guest(ice);
      keep(gone);
      no500(gone, 'after deactivation, with ice');
      assertEquals([gone.status, gone.body], [409, { ok: false, code: 'menu_item_unavailable' }], 'ice no longer offered: the ice id is refused');
      const plain = await guest(null);
      keep(plain);
      no500(plain, 'after deactivation, iceId null');
      assertEquals(plain.status, 200, `iceId null once ice is not offered: ${plain.text.slice(0, 300)}`);
      assertEquals(['iceId' in plain.body.shake, 'iceLabel' in plain.body.shake], [false, false], 'no ice keys');

      // (b) guest create open, deactivation commits first
      t1 = await openT1();
      try {
        await t1SetActive(t1, ca.id, a.id, ice, true);
        await t1.commit();
      } finally {
        await t1.close();
      }
      t1 = await openT1();
      let held: string | null = null;
      try {
        const r = await t1.run('public.queue_create_guest_visit($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, false, $6::uuid, $7::uuid, $8::uuid)',
          staff.id, crypto.randomUUID(), await H(), a.id, a.items.ginger, a.items.hot, a.items.vanilla, ice);
        assertEquals(r.ok, true, `T1 guest create with ice: ${JSON.stringify(r)}`);
        held = r.visitId as string;
        const off = await notBlocked(t1, 'admin_set_menu_item_active', () => callAdmin(ca.s.accessToken, {
          action: 'menu.deactivate', idempotencyKey: crypto.randomUUID(), centerId: a.id, itemId: ice,
        }), 'menu.deactivate last ice ∥ guest create with it');
        no500(off, 'menu.deactivate ∥ guest create');
        assertEquals(off.status, 200, `menu.deactivate: ${off.text.slice(0, 200)}`);
        assertEquals(off.body?.isActive, false, 'deactivated (shake_ice is exempt from last_active_item)');
        await t1.commit();
      } finally {
        await t1.close();
      }
      assert(held, 'T1 visit id');
      visits.push(held);
      track(held, staff.id);
      const o = await admin.from('orders').select('ice_id, ice_code, ice_label').eq('visit_id', held).eq('kind', 'shake').single();
      assertEquals(o.data, { ice_id: ice, ice_code: 'with-ice', ice_label: 'With ice' }, 'committed guest create keeps the ice it read');
    } finally {
      for (const v of visits) await endTracked(v);
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------
// End state, cleanup

Deno.test({
  ...OPTS,
  name: 'no visit started by this file is left active; connections closed; cleanup (this run\'s centers deactivated, 5xxxx users deleted; pool users never deleted, D-38)',
  fn: async () => {
    for (const id of startedVisits) {
      await endTracked(id);
      const v = await admin.from('visits').select('status').eq('id', id).single();
      assertEquals(v.data?.status !== 'active', true, `visit ${id} left active`);
    }
    for (const c of [...opened]) await disconnect(c);
    pollP = null;
    assertEquals(await personas.cleanup(), []);
  },
});

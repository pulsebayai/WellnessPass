// 08-B step B5: console-admin actions `menu.add`, `menu.rename`, `menu.deactivate`, `menu.reactivate`, `menu.reorder`
// over HTTP (spec 08-B API §1 "console-admin actions", §2 "Responses and error codes"; Test strategy §4; AC-B1, AC-B4,
// AC-B8, AC-B12 (HTTP half), NFR-6 / D-32).
// Sequence under test (console-admin index.ts; auth, rate limit and hashing unchanged): method → Bearer shape → getUser
// → hit_rate_limit → JSON object → action + UUID idempotencyKey (else invalid_request) → the menu.* plan: synchronous
// shape checks (UUIDs; kind ∈ the local ['tea_flavor','tea_temperature','shake']; strings; arrays of 1–50 UUID strings,
// unique case-insensitively) → 400 invalid_request BEFORE any SQL call → rpc admin_*_menu_* with p_actor, p_request_id,
// p_request_hash (the existing canonical hash: array order counts) → map (ok 200; known code → its status, body
// verbatim; STATUS gains state_changed 409, last_active_item 409, menu_full 409).
// LOCAL STACK ONLY (spec §4 "L"; not in regression.yml, R-T6): every case but the self-check and the token-less case
// is `ltest`. Data (spec §4, docs/test-data.md 08-B lines): throwaway centers e2e-tmp-<runId>-<n> with TEST_MENU
// (checkinCenter, test-utils/checkin.ts), never a fixture center (checked unchanged at the end); a pool center admin
// (+91 90000 6xxxx–9xxxx, never deleted, D-38) per center; the fixture platform admin only at throwaway centers;
// throwaway 5xxxx users for staff and pending-PIN (deleted at cleanup). Every new label this file sends carries the run
// marker `E2E menu <runId>` (TEST_MENU's own labels are sent only as expectedLabel / unchanged labels); the
// functions-log case scans for it (D-32: a label is never logged).
// Wrong-reason guard: this file imports only test-utils (never console-admin/index.ts).
// Expected RED before B5's code: every `menu.*` action is unknown to console-admin → 400 {ok:false,
// code:'invalid_request'} wherever 200 / 400 invalid_name / 403 / 404 / 409 is expected; the log scan fails its
// precondition (no menu.* 200 answers). Green before the code (listed in the handoff): self-check, token-less,
// setup, the shape cases (400 invalid_request, no idempotency row), fixture menus unchanged, cleanup.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import { assert, assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import { Personas, type Persona } from './test-utils/personas.ts';
import { sessionFor, type TestSession } from './test-utils/session.ts';
import { canonical, checkinCenter, type CheckinCenter, type Res, sha256Hex } from './test-utils/checkin.ts';
import { gatewayTest } from './test-utils/gateway.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(URL_) && SERVICE !== '';
const FN = `${URL_}/functions/v1/console-admin`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FIXTURE_SLUGS = ['e2e-center', 'e2e-center-b'];

function ltest(name: string, fn: () => Promise<void>): void {
  Deno.test({ name, ignore: !LOCAL, fn });
}

const personas = new Personas();
const admin = personas.admin;
/** Spec §4 / D-32: the run marker every label of this file carries (≤ 20 chars, so marker + suffix ≤ 40). */
const MARK = `E2E menu ${personas.runId}`;
const label = (suffix: string) => `${MARK} ${suffix}`;

const filePersonas: Persona[] = [];
/** menu.* 200 answers of this file (the log scan needs them, D-32). */
let menuOk = 0;
let fixtureMenusAtStart: string | null = null;

type Actor = Persona & { s: TestSession };

// ---------------------------------------------------------------------------------------------------------------
// Context: center X (most cases), Y (another center: CA@Y, item of Y), Z (inactive), L (limits), each with TEST_MENU

type Ctx = {
  x: CheckinCenter;
  y: CheckinCenter;
  caX: Actor; // pool center admin at X
  caY: Actor; // pool center admin at Y
  staffX: Actor; // throwaway staff at X
  pa: Actor; // the active platform admin (fixture on a seeded stack), used at throwaway centers only
};
let ctxP: Promise<Ctx> | null = null;

async function actor(p: Persona): Promise<Actor> {
  filePersonas.push(p);
  return { ...p, s: await sessionFor(p.id, admin) };
}

function ctx(): Promise<Ctx> {
  ctxP ??= (async () => {
    const x = await checkinCenter(personas, true);
    const y = await checkinCenter(personas, true);
    const caX = await actor(await personas.poolMember({ role: 'center_admin', centerId: x.id }));
    const caY = await actor(await personas.poolMember({ role: 'center_admin', centerId: y.id }));
    const staffX = await actor(await personas.user({ role: 'staff', centerId: x.id }));
    const paP = await personas.platformAdmin();
    const pa = { ...paP, s: await sessionFor(paP.id, admin) };
    return { x, y, caX, caY, staffX, pa };
  })();
  return ctxP;
}

// ---------------------------------------------------------------------------------------------------------------
// Transport, bodies, reads

/** POSTs to console-admin. `token` null → no Authorization header; `raw` sends that string as the body. */
async function callAdmin(token: string | null, body: unknown, opts: { raw?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await fetch(FN, { method: 'POST', headers, body: opts.raw ?? JSON.stringify(body) });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

async function menu(who: { s: TestSession }, body: unknown): Promise<Res> {
  const r = await callAdmin(who.s.accessToken, body);
  if (r.status === 200 && r.body?.ok === true) menuOk++;
  return r;
}

type Body = Record<string, unknown>;
const key = () => crypto.randomUUID();
const addBody = (centerId: unknown, kind: unknown, lbl: unknown, k = key()): Body =>
  ({ action: 'menu.add', idempotencyKey: k, centerId, kind, label: lbl });
const renameBody = (centerId: unknown, itemId: unknown, expectedLabel: unknown, lbl: unknown, k = key()): Body =>
  ({ action: 'menu.rename', idempotencyKey: k, centerId, itemId, expectedLabel, label: lbl });
const activeBody = (action: 'menu.deactivate' | 'menu.reactivate', centerId: unknown, itemId: unknown, k = key()): Body =>
  ({ action, idempotencyKey: k, centerId, itemId });
const reorderBody = (centerId: unknown, kind: unknown, expectedItemIds: unknown, itemIds: unknown, k = key()): Body =>
  ({ action: 'menu.reorder', idempotencyKey: k, centerId, kind, expectedItemIds, itemIds });

/** Spec API §1: request_hash = SHA-256 of the canonical body without idempotencyKey (and tempPin; none here). */
function menuHash(body: Body): Promise<string> {
  const { idempotencyKey: _k, tempPin: _p, ...rest } = body;
  return sha256Hex(canonical(rest));
}

/** Spec SQL §3 code generation (expected value only): lower, non-[a-z0-9] runs → '-', trim '-', first 32, trim '-'. */
function expectedBaseCode(lbl: string): string {
  const trim = (s: string) => s.replace(/^-+|-+$/g, '');
  const b = trim(trim(lbl.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 32));
  return b === '' ? 'item' : b;
}

type MenuRow = { id: string; kind: string; code: string; label: string; sort_order: number; is_active: boolean };

/** Every menu row of a center (service role), in the web read order (kind, sort_order, id). */
async function menuRows(centerId: string): Promise<MenuRow[]> {
  const { data, error } = await admin.from('menu_items').select('id, kind, code, label, sort_order, is_active')
    .eq('center_id', centerId).order('kind').order('sort_order').order('id');
  if (error) throw new Error(`menu read: ${error.message}`);
  return data as MenuRow[];
}
const idsOf = (rows: MenuRow[], kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.id);
const rowOf = async (centerId: string, id: string) => (await menuRows(centerId)).find((r) => r.id === id);

type Snap = { menu: string; audit: number; idem: number };
/** What a menu call may write: the center's menu rows (all columns), its audit rows, and the actor's idempotency rows. */
async function snap(centerId: string, actorId: string): Promise<Snap> {
  const rows = await menuRows(centerId);
  const a = await admin.from('audit_events').select('id', { count: 'exact', head: true }).eq('center_id', centerId);
  const i = await admin.from('idempotency_keys').select('key', { count: 'exact', head: true }).eq('actor_id', actorId);
  if (a.error || i.error) throw new Error('snap: count failed');
  return { menu: JSON.stringify(rows), audit: a.count ?? -1, idem: i.count ?? -1 };
}
/** Runs `fn` and returns [menu rows changed, audit rows added, idempotency rows added] at `centerId` / `actorId`. */
async function delta(centerId: string, actorId: string, fn: () => Promise<void>): Promise<[boolean, number, number]> {
  const a = await snap(centerId, actorId);
  await fn();
  const b = await snap(centerId, actorId);
  return [a.menu !== b.menu, b.audit - a.audit, b.idem - a.idem];
}
const NOTHING: [boolean, number, number] = [false, 0, 0]; // not stored, nothing written
const STORED: [boolean, number, number] = [false, 0, 1]; // stored refusal: the idempotency row only
const WROTE: [boolean, number, number] = [true, 1, 1]; // one change, one audit row, one idempotency row

async function idemRow(actorId: string, k: string) {
  const { data, error } = await admin.from('idempotency_keys').select('action, request_hash, response')
    .eq('actor_id', actorId).eq('key', k);
  if (error) throw new Error(`idempotency read: ${error.message}`);
  return data;
}
async function auditFor(k: string) {
  const { data, error } = await admin.from('audit_events').select('actor_id, actor_role, action, object_type, object_id, center_id')
    .eq('request_id', k);
  if (error) throw new Error(`audit read: ${error.message}`);
  return data;
}

/** One accepted call: its idempotency row (action, the spec hash, stored response = body) and one audit row. */
async function assertAccepted(r: Res, body: Body, who: { id: string }, centerId: string, claim: string, auditAction: string,
  object: [string, string], role: string, lbl: string) {
  const k = body.idempotencyKey as string;
  const idem = await idemRow(who.id, k);
  assertEquals(idem.length, 1, `${lbl}: one idempotency row`);
  assertEquals(idem[0].action, claim, `${lbl}: idempotency action`);
  assertEquals(idem[0].request_hash, await menuHash(body), `${lbl}: request_hash = SHA-256 of the canonical body without idempotencyKey`);
  assertEquals(idem[0].response, r.body, `${lbl}: stored response = body`);
  assertEquals(await auditFor(k), [{
    actor_id: who.id, actor_role: role, action: auditAction, object_type: object[0], object_id: object[1], center_id: centerId,
  }], `${lbl}: one ${auditAction} audit row`);
}

function assertCode(r: Res, status: number, body: Record<string, unknown>, lbl: string) {
  assertEquals(r.status, status, `${lbl}: status (body ${r.text.slice(0, 200)})`);
  assertEquals(r.body, body, lbl);
}

// ---------------------------------------------------------------------------------------------------------------
// Self-check, token-less, setup

gatewayTest('self-check (no network): run marker fits a 40-char label; request hash = SHA-256 of the canonical body without idempotencyKey; itemIds order and expectedItemIds change it (array order counts)', async () => {
  assert(MARK.length <= 20, `marker ${MARK.length} chars`);
  assert(label('Rose 2').length <= 40);
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  const c = '00000000-0000-4000-8000-000000000001';
  const h1 = await menuHash(reorderBody(c, 'tea_flavor', [a, b], [b, a]));
  assertEquals(h1, await menuHash({ itemIds: [b, a], kind: 'tea_flavor', centerId: c, action: 'menu.reorder', expectedItemIds: [a, b], idempotencyKey: key() }));
  assertMatch(h1, /^[0-9a-f]{64}$/);
  assertNotEquals(h1, await menuHash(reorderBody(c, 'tea_flavor', [a, b], [a, b])), 'itemIds order counts');
  assertNotEquals(h1, await menuHash(reorderBody(c, 'tea_flavor', [b, a], [b, a])), 'expectedItemIds order counts');
  assertEquals(await menuHash(addBody(c, 'shake', 'Rose')), await sha256Hex(`{"action":"menu.add","centerId":"${c}","kind":"shake","label":"Rose"}`));
  assertEquals(expectedBaseCode('  Ginger lemon '), 'ginger-lemon');
  assertEquals(expectedBaseCode('இஞ்சி'), 'item');
});

gatewayTest('token-less (writes nothing): POST {action:"menu.add"} without Authorization → 401 {ok:false, code:"unauthorized"}', async () => {
  assertCode(await callAdmin(null, { action: 'menu.add' }), 401, { ok: false, code: 'unauthorized' }, 'POST without bearer');
});

ltest('setup: fixture center menus snapshot; throwaway centers X and Y with the test menu; pool center admins at X and Y, staff at X, platform admin sessions', async () => {
  fixtureMenusAtStart = await fixtureMenus();
  const c = await ctx();
  assertEquals((await menuRows(c.x.id)).length, 9, 'X has the 9 TEST_MENU rows');
  for (const a of [c.caX, c.caY, c.staffX, c.pa]) assertMatch(a.id, UUID_RE);
});

async function fixtureMenus(): Promise<string> {
  const { data, error } = await admin.from('centers').select('id, slug').in('slug', FIXTURE_SLUGS).order('slug');
  if (error) throw new Error(`fixture centers: ${error.message}`);
  const out: string[] = [];
  for (const ctr of data) out.push(`${ctr.slug}:${JSON.stringify(await menuRows(ctr.id as string))}`);
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Shapes, refused before SQL (spec §4 bullet 1)

ltest('shape (all five actions) → 400 invalid_request, never 500, and no idempotency_keys row for the key: bad / trailing-space / numeric / null / missing kind, non-UUID ids, non-string labels, bad itemIds / expectedItemIds (not an array, [], 51 UUIDs, a non-UUID element, one UUID twice in different case)', async () => {
  const c = await ctx();
  const x = c.x.id;
  const g = c.x.items.ginger;
  const l = c.x.items.lemon;
  const u51 = Array.from({ length: 51 }, () => crypto.randomUUID());
  const dup = [g.toUpperCase(), g];
  const without = (b: Body, k: string) => {
    const o = { ...b };
    delete o[k];
    return o;
  };
  const cases: [string, Body][] = [
    ['add kind "Tea"', addBody(x, 'Tea', label('a'))],
    ['add kind "tea_flavor " (trailing space)', addBody(x, 'tea_flavor ', label('a'))],
    ['add kind 7', addBody(x, 7, label('a'))],
    ['add kind null', addBody(x, null, label('a'))],
    ['add kind missing', without(addBody(x, 'shake', label('a')), 'kind')],
    ['add centerId not a UUID', addBody('center-x', 'shake', label('a'))],
    ['add label 5', addBody(x, 'shake', 5)],
    ['add label null', addBody(x, 'shake', null)],
    ['rename itemId not a UUID', renameBody(x, 'item-1', 'Ginger', label('b'))],
    ['rename expectedLabel missing', without(renameBody(x, g, 'Ginger', label('b')), 'expectedLabel')],
    ['rename expectedLabel 5', renameBody(x, g, 5, label('b'))],
    ['rename label null', renameBody(x, g, 'Ginger', null)],
    ['rename centerId not a UUID', renameBody('x', g, 'Ginger', label('b'))],
    ['deactivate itemId not a UUID', activeBody('menu.deactivate', x, 'lemon')],
    ['deactivate itemId missing', without(activeBody('menu.deactivate', x, l), 'itemId')],
    ['deactivate centerId not a UUID', activeBody('menu.deactivate', 'x', l)],
    ['reactivate itemId not a UUID', activeBody('menu.reactivate', x, 7)],
    ['reactivate centerId missing', without(activeBody('menu.reactivate', x, l), 'centerId')],
    ['reorder kind "Shake"', reorderBody(x, 'Shake', [g, l], [l, g])],
    ['reorder centerId not a UUID', reorderBody('x', 'tea_flavor', [g, l], [l, g])],
    ['reorder itemIds not an array', reorderBody(x, 'tea_flavor', [g, l], g)],
    ['reorder itemIds []', reorderBody(x, 'tea_flavor', [g, l], [])],
    ['reorder itemIds 51 UUIDs', reorderBody(x, 'tea_flavor', [g, l], u51)],
    ['reorder itemIds with a non-UUID element', reorderBody(x, 'tea_flavor', [g, l], [g, 'lemon'])],
    ['reorder itemIds the same UUID twice (different case)', reorderBody(x, 'tea_flavor', [g, l], dup)],
    ['reorder itemIds missing', without(reorderBody(x, 'tea_flavor', [g, l], [l, g]), 'itemIds')],
    ['reorder expectedItemIds not an array', reorderBody(x, 'tea_flavor', null, [l, g])],
    ['reorder expectedItemIds []', reorderBody(x, 'tea_flavor', [], [l, g])],
    ['reorder expectedItemIds 51 UUIDs', reorderBody(x, 'tea_flavor', u51, [l, g])],
    ['reorder expectedItemIds with a non-UUID element', reorderBody(x, 'tea_flavor', [g, 5], [l, g])],
    ['reorder expectedItemIds the same UUID twice (different case)', reorderBody(x, 'tea_flavor', dup, [l, g])],
  ];
  const d = await delta(x, c.caX.id, async () => {
    for (const [lbl, body] of cases) {
      assertCode(await menu(c.caX, body), 400, { ok: false, code: 'invalid_request' }, lbl);
      assertEquals(await idemRow(c.caX.id, body.idempotencyKey as string), [], `${lbl}: no idempotency row (refused before SQL)`);
    }
  });
  assertEquals(d, NOTHING, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// ok answers (API §2) and replay (AC-B12)

let roseId = '';

ltest('AC-B1 menu.add (CA@X, tea_flavor) → 200 {ok, itemId, kind, code, label (trimmed), sortOrder = max + 1, isActive:true}; the row equals it; 1 menu.item_added audit row; idempotency row menu.add with the spec hash; replay same key + body → same 200 body, nothing written', async () => {
  const c = await ctx();
  const before = await menuRows(c.x.id);
  const max = Math.max(...before.filter((r) => r.kind === 'tea_flavor').map((r) => r.sort_order));
  const lbl = label('Rose');
  const body = addBody(c.x.id, 'tea_flavor', `  ${lbl} `);
  let r = null as Res | null;
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    r = await menu(c.caX, body);
  }), WROTE, 'one row, one audit row, one idempotency row');
  assertEquals(r!.status, 200, r!.text.slice(0, 300));
  assertMatch(String(r!.body?.itemId), UUID_RE);
  assertMatch(String(r!.body?.code), CODE_RE);
  assertEquals(r!.body, {
    ok: true, itemId: r!.body.itemId, kind: 'tea_flavor', code: expectedBaseCode(lbl), label: lbl, sortOrder: max + 1, isActive: true,
  }, 'exact body');
  roseId = r!.body.itemId;
  assertEquals(await rowOf(c.x.id, roseId), { id: roseId, kind: 'tea_flavor', code: r!.body.code, label: lbl, sort_order: max + 1, is_active: true });
  await assertAccepted(r!, body, c.caX, c.x.id, 'menu.add', 'menu.item_added', ['menu_item', roseId], 'center_admin', 'add');
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    const again = await menu(c.caX, body);
    assertCode(again, 200, r!.body, 'replay');
  }), NOTHING, 'replay: nothing written');
});

ltest('AC-B2 menu.rename (CA@X) → 200 {ok, itemId, label}; only label changes; 1 menu.item_renamed audit row; idempotency row menu.rename', async () => {
  const c = await ctx();
  assert(roseId !== '', 'needs the AC-B1 add');
  const old = (await rowOf(c.x.id, roseId))!;
  const body = renameBody(c.x.id, roseId, old.label, label('Rose 2'));
  let r = null as Res | null;
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    r = await menu(c.caX, body);
  }), WROTE, 'one change, one audit row, one idempotency row');
  assertCode(r!, 200, { ok: true, itemId: roseId, label: label('Rose 2') }, 'rename');
  assertEquals(await rowOf(c.x.id, roseId), { ...old, label: label('Rose 2') }, 'only the label changed');
  await assertAccepted(r!, body, c.caX, c.x.id, 'menu.rename', 'menu.item_renamed', ['menu_item', roseId], 'center_admin', 'rename');
});

ltest('AC-B3 menu.deactivate then menu.reactivate (CA@X, Lemon) → 200 {ok, itemId, isActive:false, sortOrder kept}, then 200 {ok, itemId, isActive:true, sortOrder = max of the others + 1}; one audit row each (menu.item_deactivated / menu.item_reactivated); idempotency actions menu.deactivate / menu.reactivate', async () => {
  const c = await ctx();
  const lemon = c.x.items.lemon;
  const old = (await rowOf(c.x.id, lemon))!;
  const off = activeBody('menu.deactivate', c.x.id, lemon);
  let r = null as Res | null;
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    r = await menu(c.caX, off);
  }), WROTE, 'deactivate: one change, one audit row, one idempotency row');
  assertCode(r!, 200, { ok: true, itemId: lemon, isActive: false, sortOrder: old.sort_order }, 'deactivate');
  await assertAccepted(r!, off, c.caX, c.x.id, 'menu.deactivate', 'menu.item_deactivated', ['menu_item', lemon], 'center_admin', 'deactivate');
  const others = (await menuRows(c.x.id)).filter((x) => x.kind === 'tea_flavor' && x.id !== lemon).map((x) => x.sort_order);
  const on = activeBody('menu.reactivate', c.x.id, lemon);
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    r = await menu(c.caX, on);
  }), WROTE, 'reactivate: one change, one audit row, one idempotency row');
  assertCode(r!, 200, { ok: true, itemId: lemon, isActive: true, sortOrder: Math.max(...others) + 1 }, 'reactivate → end');
  await assertAccepted(r!, on, c.caX, c.x.id, 'menu.reactivate', 'menu.item_reactivated', ['menu_item', lemon], 'center_admin', 'reactivate');
});

ltest('AC-B5 / AC-B12 menu.reorder (CA@X, tea_flavor reversed) → 200 {ok, kind, itemIds}; sort_order = positions; 1 menu.reordered audit row (center); replay → same body, nothing written; same key with itemIds permuted → 409 idempotency_conflict, nothing written; the same order again (new key) → 409 no_change, stored', async () => {
  const c = await ctx();
  const expected = idsOf(await menuRows(c.x.id), 'tea_flavor');
  assert(expected.length >= 3, 'tea_flavor has at least 3 items');
  const wanted = [...expected].reverse();
  const body = reorderBody(c.x.id, 'tea_flavor', expected, wanted);
  let r = null as Res | null;
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    r = await menu(c.caX, body);
  }), WROTE, 'one change, one audit row, one idempotency row');
  assertCode(r!, 200, { ok: true, kind: 'tea_flavor', itemIds: wanted }, 'reorder');
  const after = (await menuRows(c.x.id)).filter((x) => x.kind === 'tea_flavor');
  assertEquals(after.map((x) => x.id), wanted, 'read order = itemIds');
  assertEquals(after.map((x) => x.sort_order), wanted.map((_, i) => i), 'sort_order = 0…n−1');
  await assertAccepted(r!, body, c.caX, c.x.id, 'menu.reorder', 'menu.reordered', ['center', c.x.id], 'center_admin', 'reorder');
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, body), 200, r!.body, 'replay');
  }), NOTHING, 'replay: nothing written');
  const permuted = { ...body, itemIds: [wanted[1], wanted[0], ...wanted.slice(2)] };
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, permuted), 409, { ok: false, code: 'idempotency_conflict' }, 'same key, itemIds permuted');
  }), NOTHING, 'conflict: nothing written');
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, reorderBody(c.x.id, 'tea_flavor', wanted, wanted)), 409, { ok: false, code: 'no_change' }, 'same order again');
  }), STORED, 'no_change: stored, nothing else written');
});

ltest('PA (no center role) at throwaway X: menu.add → 200, audit actor_role platform_admin', async () => {
  const c = await ctx();
  const body = addBody(c.x.id, 'shake', label('PA shake'));
  const r = await menu(c.pa, body);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  await assertAccepted(r, body, c.pa, c.x.id, 'menu.add', 'menu.item_added', ['menu_item', r.body.itemId], 'platform_admin', 'PA add');
});

// ---------------------------------------------------------------------------------------------------------------
// Status per code (API §2)

ltest('invalid_name 400 (from SQL): menu.add with a 41-char label and menu.rename to "   " → 400 {ok:false, code:"invalid_name"}, not stored, nothing written', async () => {
  const c = await ctx();
  const long = (MARK + ' ' + 'x'.repeat(40)).slice(0, 41);
  assertEquals(long.length, 41);
  const d = await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, addBody(c.x.id, 'shake', long)), 400, { ok: false, code: 'invalid_name' }, '41 chars');
    assertCode(await menu(c.caX, renameBody(c.x.id, c.x.items.vanilla, 'Vanilla', '   ')), 400, { ok: false, code: 'invalid_name' }, 'blank');
  });
  assertEquals(d, NOTHING, 'not stored, nothing written');
});

ltest('forbidden 403: staff at X and CA@Y naming X (add, rename, deactivate, reorder) → 403 {ok:false, code:"forbidden"}, not stored, nothing written', async () => {
  const c = await ctx();
  const g = c.x.items.ginger;
  for (const [who, name] of [[c.staffX, 'staff at X'], [c.caY, 'CA@Y']] as [Actor, string][]) {
    const ids = idsOf(await menuRows(c.x.id), 'shake');
    const d = await delta(c.x.id, who.id, async () => {
      for (const [lbl, body] of [
        ['add', addBody(c.x.id, 'shake', label('F'))],
        ['rename', renameBody(c.x.id, g, 'Ginger', label('F'))],
        ['deactivate', activeBody('menu.deactivate', c.x.id, g)],
        ['reorder', reorderBody(c.x.id, 'shake', ids, [...ids].reverse())],
      ] as [string, Body][]) {
        assertCode(await menu(who, body), 403, { ok: false, code: 'forbidden' }, `${name} ${lbl}`);
      }
    });
    assertEquals(d, NOTHING, `${name}: nothing written`);
  }
});

ltest('pin_change_required 403: a center admin at X with a pending PIN change (session issued before the flag) → 403 {ok:false, code:"pin_change_required"}, nothing written', async () => {
  const c = await ctx();
  const u = await personas.user({ role: 'center_admin', centerId: c.x.id });
  filePersonas.push(u);
  const s = await sessionFor(u.id, admin);
  const flag = await admin.from('auth_pins').update({ must_change_pin: true }).eq('user_id', u.id);
  assertEquals(flag.error, null);
  const d = await delta(c.x.id, u.id, async () => {
    assertCode(await callAdmin(s.accessToken, addBody(c.x.id, 'shake', label('P'))), 403, { ok: false, code: 'pin_change_required' }, 'pending PIN');
  });
  assertEquals(d, NOTHING, 'nothing written');
});

ltest('not_found 404: PA naming an unknown center; CA@X renaming / deactivating an item of Y with centerId X → 404 {ok:false, code:"not_found"}, not stored, nothing written', async () => {
  const c = await ctx();
  assertEquals(await delta(c.x.id, c.pa.id, async () => {
    assertCode(await menu(c.pa, addBody(crypto.randomUUID(), 'shake', label('N'))), 404, { ok: false, code: 'not_found' }, 'PA, unknown center');
  }), NOTHING, 'PA: nothing written');
  const yItem = c.y.items.ginger;
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, renameBody(c.x.id, yItem, 'Ginger', label('N'))), 404, { ok: false, code: 'not_found' }, 'rename, item of Y');
    assertCode(await menu(c.caX, activeBody('menu.deactivate', c.x.id, yItem)), 404, { ok: false, code: 'not_found' }, 'deactivate, item of Y');
  }), NOTHING, 'CA: nothing written');
  assertEquals((await rowOf(c.y.id, yItem))?.label, 'Ginger', 'Y unchanged');
});

ltest('center_inactive 409: PA at an inactive throwaway center Z → 409 {ok:false, code:"center_inactive"}, not stored (no idempotency row)', async () => {
  const c = await ctx();
  const z = await checkinCenter(personas, false);
  const d = await delta(z.id, c.pa.id, async () => {
    assertCode(await menu(c.pa, addBody(z.id, 'shake', label('Z'))), 409, { ok: false, code: 'center_inactive' }, 'PA at inactive Z');
  });
  assertEquals(d, NOTHING, 'not stored, nothing written');
});

ltest('name_taken 409 {itemId}: CA@X adds a label, then the same label in another case (and with spaces) → 409 {ok:false, code:"name_taken", itemId: the first}, stored, nothing else written; a rename onto it → name_taken too', async () => {
  const c = await ctx();
  const first = await menu(c.caX, addBody(c.x.id, 'shake', label('Clash')));
  assertEquals(first.status, 200, first.text.slice(0, 300));
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, addBody(c.x.id, 'shake', `  ${label('CLASH')} `)), 409,
      { ok: false, code: 'name_taken', itemId: first.body.itemId }, 'add, case + spaces');
  }), STORED, 'add name_taken: stored');
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, renameBody(c.x.id, c.x.items.vanilla, 'Vanilla', label('clash'))), 409,
      { ok: false, code: 'name_taken', itemId: first.body.itemId }, 'rename onto it');
  }), STORED, 'rename name_taken: stored');
});

ltest('no_change 409: rename to the stored label; deactivate an inactive item; reactivate an active item → 409 {ok:false, code:"no_change"}, stored, nothing else written', async () => {
  const c = await ctx();
  for (const [lbl, body] of [
    ['rename to the same label', renameBody(c.x.id, c.x.items.vanilla, 'Vanilla', 'Vanilla')],
    ['deactivate Old Choco (inactive)', activeBody('menu.deactivate', c.x.id, c.x.items.oldchoco)],
    ['reactivate Vanilla (active)', activeBody('menu.reactivate', c.x.id, c.x.items.vanilla)],
  ] as [string, Body][]) {
    assertEquals(await delta(c.x.id, c.caX.id, async () => {
      assertCode(await menu(c.caX, body), 409, { ok: false, code: 'no_change' }, lbl);
    }), STORED, `${lbl}: stored`);
  }
});

ltest('state_changed 409 (new STATUS entry): rename with a stale expectedLabel; reorder with the right set but a stale expectedItemIds order; reorder whose itemIds miss an item → 409 {ok:false, code:"state_changed"}, stored, nothing else written', async () => {
  const c = await ctx();
  const shakes = idsOf(await menuRows(c.x.id), 'shake');
  assert(shakes.length >= 3);
  const stale = [shakes[1], shakes[0], ...shakes.slice(2)];
  for (const [lbl, body] of [
    ['rename, stale expectedLabel', renameBody(c.x.id, c.x.items.mango, 'Mango (old)', label('Mango'))],
    ['reorder, stale expectedItemIds order', reorderBody(c.x.id, 'shake', stale, [...shakes].reverse())],
    ['reorder, itemIds miss an item', reorderBody(c.x.id, 'shake', shakes, shakes.slice(1))],
  ] as [string, Body][]) {
    assertEquals(await delta(c.x.id, c.caX.id, async () => {
      assertCode(await menu(c.caX, body), 409, { ok: false, code: 'state_changed' }, lbl);
    }), STORED, `${lbl}: stored`);
  }
});

ltest('last_active_item 409 {kind} (new STATUS entry): at a fresh throwaway center, deactivate Warm (ok), then Hot, the last active tea temperature → 409 {ok:false, code:"last_active_item", kind:"tea_temperature"}, stored, nothing else written', async () => {
  const w = await checkinCenter(personas, true);
  const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: w.id }));
  const ok = await menu(ca, activeBody('menu.deactivate', w.id, w.items.warm));
  assertEquals(ok.status, 200, `Warm: ${ok.text.slice(0, 200)}`);
  assertEquals(await delta(w.id, ca.id, async () => {
    assertCode(await menu(ca, activeBody('menu.deactivate', w.id, w.items.hot)), 409,
      { ok: false, code: 'last_active_item', kind: 'tea_temperature' }, 'last active temperature');
  }), STORED, 'stored, nothing else written');
});

ltest('menu_full 409 {kind, limit:50} (new STATUS entry): a fresh throwaway center topped up to 50 shakes by tooling (ops_upsert_menu_item, inactive) → menu.add shake → 409 {ok:false, code:"menu_full", kind:"shake", limit:50}, stored; a tea_flavor add there still → 200', async () => {
  const f = await checkinCenter(personas, true);
  const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: f.id }));
  const have = (await menuRows(f.id)).filter((r) => r.kind === 'shake').length;
  for (let i = have; i < 50; i++) {
    const r = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: f.id, p_kind: 'shake', p_code: `full-${i}`, p_label: label(`Full ${i}`), p_sort_order: 100 + i, p_is_active: false,
    });
    if (r.error) throw new Error(`setup ops_upsert_menu_item: ${r.error.code}`);
  }
  assertEquals((await menuRows(f.id)).filter((r) => r.kind === 'shake').length, 50, 'precondition: 50 shakes');
  assertEquals(await delta(f.id, ca.id, async () => {
    assertCode(await menu(ca, addBody(f.id, 'shake', label('One more'))), 409, { ok: false, code: 'menu_full', kind: 'shake', limit: 50 }, '51st shake');
  }), STORED, 'stored, nothing else written');
  const t = await menu(ca, addBody(f.id, 'tea_flavor', label('Tea ok')));
  assertEquals(t.status, 200, `tea_flavor add: ${t.text.slice(0, 200)}`);
});

ltest('idempotency_conflict 409: same key, other body (add with another label; deactivate key reused for reactivate) → 409 {ok:false, code:"idempotency_conflict"}, nothing written', async () => {
  const c = await ctx();
  const body = addBody(c.x.id, 'tea_temperature', label('Tepid'));
  const r = await menu(c.caX, body);
  assertEquals(r.status, 200, r.text.slice(0, 300));
  const k = key();
  const off = await menu(c.caX, activeBody('menu.deactivate', c.x.id, r.body.itemId, k));
  assertEquals(off.status, 200, off.text.slice(0, 300));
  assertEquals(await delta(c.x.id, c.caX.id, async () => {
    assertCode(await menu(c.caX, { ...body, label: label('Tepid 2') }), 409, { ok: false, code: 'idempotency_conflict' }, 'add, other label');
    assertCode(await menu(c.caX, activeBody('menu.reactivate', c.x.id, r.body.itemId, k)), 409, { ok: false, code: 'idempotency_conflict' }, 'deactivate key reused for reactivate');
  }), NOTHING, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// 10 S7 (spec AC-19, AC-12 last item): kind `shake_ice`. LOCAL ONLY (rule T-2: these cases create throwaway centres
// and write menus). Throwaway centres I, R and J (TEST_MENU, which has no shake_ice item); a pool center admin per centre.
// Expected RED before S7's code: console-admin's local MENU_KINDS lacks 'shake_ice', so menu.add / menu.reorder with
// kind "shake_ice" → 400 {ok:false, code:"invalid_request"} before any SQL. Green on arrival (guards): the deactivate
// case (no kind in the body; SQL exemption from S3) and the other-invalid-kinds case.

type IceCtx = { i: CheckinCenter; ca: Actor };
let iceP: Promise<IceCtx> | null = null;
function iceCtx(): Promise<IceCtx> {
  iceP ??= (async () => {
    const i = await checkinCenter(personas, true);
    const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: i.id }));
    return { i, ca };
  })();
  return iceP;
}

ltest('10 AC-19 menu.add kind "shake_ice" (CA@I, throwaway centre with no ice) → 200 {ok, itemId, kind:"shake_ice", code, label, sortOrder, isActive:true}; one menu.item_added audit row; idempotency row menu.add; a second ice add → 200 with sortOrder + 1', async () => {
  const { i, ca } = await iceCtx();
  assertEquals(idsOf(await menuRows(i.id), 'shake_ice'), [], 'precondition: no ice item at I');
  let prevSort: number | null = null;
  for (const suffix of ['With ice', 'Without ice']) {
    const lbl = label(suffix);
    const body = addBody(i.id, 'shake_ice', lbl);
    let r = null as Res | null;
    assertEquals(await delta(i.id, ca.id, async () => {
      r = await menu(ca, body);
      assertEquals(r.status, 200, `${suffix}: status (body ${r.text.slice(0, 300)})`);
    }), WROTE, `${suffix}: one row, one audit row, one idempotency row`);
    assertMatch(String(r!.body?.itemId), UUID_RE);
    assertEquals(typeof r!.body?.sortOrder, 'number', `${suffix}: sortOrder is a number`);
    assertEquals(r!.body, {
      ok: true, itemId: r!.body.itemId, kind: 'shake_ice', code: expectedBaseCode(lbl), label: lbl, sortOrder: r!.body.sortOrder, isActive: true,
    }, `${suffix}: exact body`);
    if (prevSort !== null) assertEquals(r!.body.sortOrder, prevSort + 1, `${suffix}: sortOrder = max + 1`);
    prevSort = r!.body.sortOrder;
    const id = r!.body.itemId as string;
    assertEquals(await rowOf(i.id, id), { id, kind: 'shake_ice', code: r!.body.code, label: lbl, sort_order: r!.body.sortOrder, is_active: true });
    await assertAccepted(r!, body, ca, i.id, 'menu.add', 'menu.item_added', ['menu_item', id], 'center_admin', `add ${suffix}`);
  }
});

ltest('10 AC-19 menu.reorder kind "shake_ice" (CA@R, throwaway centre, two ice items by tooling, reversed) → 200 {ok, kind:"shake_ice", itemIds}; sort_order = positions; one menu.reordered audit row (center); idempotency row menu.reorder', async () => {
  // Own throwaway centre R with two ice items written by tooling, so this case does not depend on the add case.
  const i = await checkinCenter(personas, true);
  const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: i.id }));
  for (const [n, code] of ['ice-a', 'ice-b'].entries()) {
    const up = await admin.rpc('ops_upsert_menu_item', {
      p_center_id: i.id, p_kind: 'shake_ice', p_code: code, p_label: label(`Ice ${n}`), p_sort_order: n, p_is_active: true,
    });
    if (up.error || typeof up.data !== 'string') throw new Error(`setup ops_upsert_menu_item shake_ice: ${up.error?.code ?? 'no id'}`);
  }
  const expected = idsOf(await menuRows(i.id), 'shake_ice');
  assertEquals(expected.length, 2, 'precondition: two ice items');
  const wanted = [...expected].reverse();
  const body = reorderBody(i.id, 'shake_ice', expected, wanted);
  let r = null as Res | null;
  assertEquals(await delta(i.id, ca.id, async () => {
    r = await menu(ca, body);
    assertEquals(r.status, 200, `reorder shake_ice: status (body ${r.text.slice(0, 300)})`);
  }), WROTE, 'one change, one audit row, one idempotency row');
  assertCode(r!, 200, { ok: true, kind: 'shake_ice', itemIds: wanted }, 'reorder shake_ice');
  const after = (await menuRows(i.id)).filter((x) => x.kind === 'shake_ice');
  assertEquals(after.map((x) => x.id), wanted, 'read order = itemIds');
  assertEquals(after.map((x) => x.sort_order), wanted.map((_, n) => n), 'sort_order = 0…n−1');
  await assertAccepted(r!, body, ca, i.id, 'menu.reorder', 'menu.reordered', ['center', i.id], 'center_admin', 'reorder shake_ice');
});

ltest('10 AC-19 / AC-12 menu.deactivate of the only active shake_ice item (CA@J, throwaway centre, ice item by tooling) → 200 {ok, itemId, isActive:false, sortOrder kept} (no last_active_item); one menu.item_deactivated audit row; J then has no active ice item', async () => {
  const j = await checkinCenter(personas, true);
  const ca = await actor(await personas.poolMember({ role: 'center_admin', centerId: j.id }));
  const up = await admin.rpc('ops_upsert_menu_item', {
    p_center_id: j.id, p_kind: 'shake_ice', p_code: 'ice-only', p_label: label('Ice only'), p_sort_order: 0, p_is_active: true,
  });
  if (up.error || typeof up.data !== 'string') throw new Error(`setup ops_upsert_menu_item shake_ice: ${up.error?.code ?? 'no id'}`);
  const id = up.data;
  assertEquals((await menuRows(j.id)).filter((x) => x.kind === 'shake_ice' && x.is_active).map((x) => x.id), [id], 'precondition: one active ice item');
  const body = activeBody('menu.deactivate', j.id, id);
  let r = null as Res | null;
  assertEquals(await delta(j.id, ca.id, async () => {
    r = await menu(ca, body);
  }), WROTE, 'one change, one audit row, one idempotency row');
  assertCode(r!, 200, { ok: true, itemId: id, isActive: false, sortOrder: 0 }, 'deactivate the only ice item');
  await assertAccepted(r!, body, ca, j.id, 'menu.deactivate', 'menu.item_deactivated', ['menu_item', id], 'center_admin', 'deactivate ice');
  assertEquals((await menuRows(j.id)).filter((x) => x.kind === 'shake_ice' && x.is_active), [], 'no active ice item left');
});

ltest('10 AC-19 other kinds still refused: menu.add / menu.reorder with "Shake_ice", "SHAKE_ICE", "shake_ice " (trailing space), " shake_ice", "shake-ice", "ice", "" → 400 invalid_request, no idempotency row, nothing written', async () => {
  const { i, ca } = await iceCtx();
  const g = i.items.ginger;
  const l = i.items.lemon;
  const d = await delta(i.id, ca.id, async () => {
    for (const k of ['Shake_ice', 'SHAKE_ICE', 'shake_ice ', ' shake_ice', 'shake-ice', 'ice', '']) {
      for (const [lbl, body] of [
        [`add kind ${JSON.stringify(k)}`, addBody(i.id, k, label('Bad kind'))],
        [`reorder kind ${JSON.stringify(k)}`, reorderBody(i.id, k, [g, l], [l, g])],
      ] as [string, Body][]) {
        assertCode(await menu(ca, body), 400, { ok: false, code: 'invalid_request' }, lbl);
        assertEquals(await idemRow(ca.id, body.idempotencyKey as string), [], `${lbl}: no idempotency row (refused before SQL)`);
      }
    }
  });
  assertEquals(d, NOTHING, 'nothing written');
});

// ---------------------------------------------------------------------------------------------------------------
// D-32 log scan (last case before cleanup), end state, cleanup

ltest('D-32 / NFR-6 /tmp/functions.log holds no label of this file (run marker), none of this file\'s phones (every format) and no display name (needs this file\'s menu.* 200 answers)', async () => {
  assert(menuOk >= 8, `expected this file's menu.* 200 answers before the scan (got ${menuOk})`);
  const strip = (text: string) => text.split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, '')).join('\n');
  const log = strip(await Deno.readTextFile('/tmp/functions.log'));
  assert(log.trim().length > 0, '/tmp/functions.log is empty');
  assert(!log.includes(MARK), 'functions log holds this run\'s label marker');
  assert(!log.toLowerCase().includes(MARK.toLowerCase().replace(/ /g, '-')), 'functions log holds a code derived from a label of this run');
  for (const p of filePersonas) {
    const national = p.phone.replace(/^\+91/, '');
    assert(!new RegExp(`(?<!\\d)(?:\\+?91|0091|0)?${national}(?!\\d)`).test(log), 'functions log holds a phone of this file');
    assert(!log.includes(p.displayName), 'functions log holds a display name of this file');
  }
});

ltest('fixture center menus (e2e-center, e2e-center-b) unchanged', async () => {
  assert(fixtureMenusAtStart !== null, 'setup snapshot taken');
  assertEquals(await fixtureMenus(), fixtureMenusAtStart);
});

ltest('cleanup: deactivate this run\'s e2e-tmp centers; delete this run\'s 5xxxx users (pool users are never deleted, D-38)', async () => {
  assertEquals(await personas.cleanup(), []);
});

// 04 step A9: helpers for member-checkin function tests (plan Tests-first conventions H-1..H-3; spec Test strategy §6).
// - checkinCenter(): a throwaway center e2e-tmp-<runId>-<n> (personas.center) with a test-owned placeholder menu
//   written through public.ops_upsert_menu_item (A6; MENU_DEFAULT does not exist before A11, H-3). Deactivated by
//   personas.cleanup() at the end of the file (D-40 then hides its visits from the member).
// - freshCheckInMember() / attachMember(): a member-pool user (+91 90000 6xxxx–9xxxx, "E2E Tmp Member <runId> <n>",
//   never deleted, D-38) with a membership and its OWN grant per center, written through the real 03 SQL functions
//   (admin_create_or_attach_member, admin_record_grant; actor = the active platform admin). Fixture wallets are never
//   read for writing and never checked in (H-1).
// - assertNoActiveVisit(): O-5 guard before a member's first check-in at a center: an active visit left from an
//   earlier run fails with "O-5 leftover" (never read as active_visit_exists, H-2).
// - transport (callCheckin), request hash (spec API: canonical body without idempotencyKey and scanToSubmitMs),
//   row counts, fixture-wallet snapshot and the AC-2 reconciliation over a set of centers.
// No helper logs a phone, name, PIN or token. Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.2';
import { PRIVACY_NOTICE_VERSION } from '../../../functions/_shared/members.ts';
import type { Persona, Personas, TmpCenter, UserOpts } from './personas.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
export const CHECKIN_FN = `${URL_}/functions/v1/member-checkin`;
export const SETUP_REASON = 'E2E member-checkin test';

// ---------------------------------------------------------------------------------------------------------------
// Menu (placeholders; labels pass the menu_items label CHECK)

export type MenuKind = 'tea_flavor' | 'tea_temperature' | 'shake';
export type MenuKey = 'ginger' | 'lemon' | 'oldmint' | 'hot' | 'warm' | 'iced' | 'vanilla' | 'mango' | 'oldchoco';
type MenuRow = { key: MenuKey; kind: MenuKind; code: string; label: string; sortOrder: number; active: boolean };

/** Test-owned placeholder menu: 2 active + 1 inactive item per kind. */
export const TEST_MENU: readonly MenuRow[] = [
  { key: 'ginger', kind: 'tea_flavor', code: 'ginger', label: 'Ginger', sortOrder: 10, active: true },
  { key: 'lemon', kind: 'tea_flavor', code: 'lemon', label: 'Lemon', sortOrder: 20, active: true },
  { key: 'oldmint', kind: 'tea_flavor', code: 'old-mint', label: 'Old Mint', sortOrder: 30, active: false },
  { key: 'hot', kind: 'tea_temperature', code: 'hot', label: 'Hot', sortOrder: 10, active: true },
  { key: 'warm', kind: 'tea_temperature', code: 'warm', label: 'Warm', sortOrder: 20, active: true },
  { key: 'iced', kind: 'tea_temperature', code: 'iced', label: 'Iced', sortOrder: 30, active: false },
  { key: 'vanilla', kind: 'shake', code: 'vanilla', label: 'Vanilla', sortOrder: 10, active: true },
  { key: 'mango', kind: 'shake', code: 'mango', label: 'Mango', sortOrder: 20, active: true },
  { key: 'oldchoco', kind: 'shake', code: 'old-choco', label: 'Old Choco', sortOrder: 30, active: false },
];

export const menuRow = (key: MenuKey): MenuRow => TEST_MENU.find((r) => r.key === key)!;

export type CheckinCenter = TmpCenter & { items: Record<MenuKey, string> };

/** Throwaway center with TEST_MENU (written by ops_upsert_menu_item); deactivated afterwards when `active` is false. */
export async function checkinCenter(personas: Personas, active = true): Promise<CheckinCenter> {
  const c = await personas.center(true);
  const items = {} as Record<MenuKey, string>;
  for (const r of TEST_MENU) {
    const res = await personas.admin.rpc('ops_upsert_menu_item', {
      p_center_id: c.id, p_kind: r.kind, p_code: r.code, p_label: r.label, p_sort_order: r.sortOrder, p_is_active: r.active,
    });
    if (res.error || typeof res.data !== 'string') throw new Error(`checkin.ts: ops_upsert_menu_item failed: ${res.error?.code ?? 'no id'}`);
    items[r.key] = res.data;
  }
  if (!active) await setCenterActive(personas.admin, c.id, false);
  return { ...c, items };
}

export async function setCenterActive(admin: SupabaseClient, centerId: string, active: boolean): Promise<void> {
  const r = await admin.from('centers').update({ is_active: active }).eq('id', centerId);
  if (r.error) throw new Error(`checkin.ts: center update failed: ${r.error.message}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Members (pool only; own grants through the real SQL functions)

let orderSeq = 0;

// deno-lint-ignore no-explicit-any
async function rpcOk(admin: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<any> {
  const r = await admin.rpc(fn, { p_request_id: crypto.randomUUID(), p_request_hash: await sha256Hex(crypto.randomUUID()), ...args });
  if (r.error || r.data?.ok !== true) throw new Error(`checkin.ts: setup ${fn}: ${r.error?.code ?? JSON.stringify(r.data?.code ?? null)}`);
  return r.data;
}

/** Membership of `p` at `centerId` (attached by the platform admin), plus its own grant of `credits` (0 = none). */
export async function attachMember(personas: Personas, p: Persona, centerId: string, credits: number): Promise<string> {
  const pa = await personas.platformAdmin();
  const d = await rpcOk(personas.admin, 'admin_create_or_attach_member', {
    p_actor: pa.id, p_center_id: centerId, p_phone_e164: p.phone, p_display_name: p.displayName, p_consent: true,
    p_notice_version: PRIVACY_NOTICE_VERSION, p_new_user_id: null, p_temp_pin_hash: null,
  });
  const membershipId = d.membershipId as string;
  if (credits > 0) {
    await rpcOk(personas.admin, 'admin_record_grant', {
      p_actor: pa.id, p_membership_id: membershipId, p_credits: credits, p_order_ref: `E2E-CK-${personas.runId}-${++orderSeq}`,
    });
  }
  return membershipId;
}

export type CheckInMember = Persona & { memberships: Record<string, string> }; // centerId → membershipId

/** Fresh member-pool user with a membership + own grant at each given center (H-1, H-2). */
export async function freshCheckInMember(
  personas: Personas,
  grants: { center: TmpCenter; credits: number }[],
  opts: UserOpts = {},
): Promise<CheckInMember> {
  const p = await personas.poolMember(opts);
  const memberships: Record<string, string> = {};
  for (const g of grants) memberships[g.center.id] = await attachMember(personas, p, g.center.id, g.credits);
  return { ...p, memberships };
}

export async function pauseMembership(personas: Personas, membershipId: string): Promise<void> {
  const pa = await personas.platformAdmin();
  await rpcOk(personas.admin, 'admin_set_membership_status', {
    p_actor: pa.id, p_membership_id: membershipId, p_status: 'paused', p_reason: SETUP_REASON,
  });
}

/** H-2 / O-5: fails with "O-5 leftover" when the user already has an active visit (at `centerId`, or anywhere). */
export async function assertNoActiveVisit(admin: SupabaseClient, userId: string, centerId?: string): Promise<void> {
  let q = admin.from('visits').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'active');
  if (centerId) q = q.eq('center_id', centerId);
  const { count, error } = await q;
  if (error) throw new Error(`checkin.ts: active visit read failed: ${error.message}`);
  if ((count ?? 0) !== 0) {
    throw new Error(`O-5 leftover: user ${userId} already has ${count} active visit(s)${centerId ? ` at center ${centerId}` : ''}; a pool member is used for one scenario only`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Request body, hash, transport

export type Selection = { tea?: MenuKey | null; surprise?: boolean; temperature?: MenuKey | null; shake?: MenuKey | null };

/** Spec API request body for `center` (ids from its menu); defaults: ginger, hot, vanilla, surprise false. */
export function checkinBody(center: CheckinCenter, sel: Selection = {}, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const id = (k: MenuKey | null | undefined, d: MenuKey) => (k === null ? null : center.items[k ?? d]);
  const surprise = sel.surprise ?? false;
  return {
    idempotencyKey: crypto.randomUUID(),
    centerSlug: center.slug,
    teaFlavorId: surprise && sel.tea === undefined ? null : id(sel.tea, 'ginger'),
    surprise,
    temperatureId: id(sel.temperature, 'hot'),
    shakeId: id(sel.shake, 'vanilla'),
    ...extra,
  };
}

/** A-5 canonical JSON: object keys sorted recursively, no whitespace. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Spec API: request_hash = SHA-256 of the canonical body without idempotencyKey and scanToSubmitMs. */
export function checkinRequestHash(body: Record<string, unknown>): Promise<string> {
  const { idempotencyKey: _k, scanToSubmitMs: _m, ...rest } = body;
  return sha256Hex(canonical(rest));
}

// deno-lint-ignore no-explicit-any
export type Res = { status: number; body: any; text: string; headers: Headers };

/** Calls member-checkin. `token` null → no Authorization header; `authorization` replaces the header value;
 * `raw` sends that string as the body; `method` defaults to POST. */
export async function callCheckin(
  token: string | null,
  body: unknown,
  opts: { method?: string; raw?: string; authorization?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = { apikey: ANON, 'content-type': 'application/json' };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.authorization !== undefined) headers.authorization = opts.authorization;
  const method = opts.method ?? 'POST';
  const res = await fetch(CHECKIN_FN, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : opts.raw ?? JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch { /* not JSON */ }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

/** Keeps each actor under the function's 30 calls / 60 s (spec API): at most `limit` calls in any rolling window. */
export class ActorPacer {
  private readonly calls = new Map<string, number[]>();
  constructor(private readonly limit = 25, private readonly windowMs = 61_000) {}
  async take(actor: string): Promise<void> {
    for (;;) {
      const now = Date.now();
      const recent = (this.calls.get(actor) ?? []).filter((t) => t > now - this.windowMs);
      this.calls.set(actor, recent);
      if (recent.length < this.limit) break;
      await new Promise((r) => setTimeout(r, recent[0] + this.windowMs - now + 1));
    }
    this.calls.get(actor)!.push(Date.now());
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Reads (service role)

/** SUM(credit_ledger.quantity) of a membership. */
export async function balanceOf(admin: SupabaseClient, membershipId: string): Promise<number> {
  const { data, error } = await admin.from('credit_ledger').select('quantity').eq('membership_id', membershipId);
  if (error) throw new Error(`checkin.ts: ledger read failed: ${error.message}`);
  return (data as { quantity: number }[]).reduce((a, r) => a + r.quantity, 0);
}

export type RowCounts = { visits: number; orders: number; ledger: number; audit: number; idem: number };

/** Rows that belong to (or were written by) one user: visits, orders, credit_ledger, audit_events, idempotency_keys. */
export async function rowCounts(admin: SupabaseClient, userId: string): Promise<RowCounts> {
  const n = async (table: string, col: string) => {
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).eq(col, userId);
    if (error) throw new Error(`checkin.ts: count ${table} failed: ${error.message}`);
    return count ?? -1;
  };
  return {
    visits: await n('visits', 'user_id'),
    orders: await n('orders', 'user_id'),
    ledger: await n('credit_ledger', 'user_id'),
    audit: await n('audit_events', 'actor_id'),
    idem: await n('idempotency_keys', 'actor_id'),
  };
}

export const diffCounts = (a: RowCounts, b: RowCounts): RowCounts => ({
  visits: b.visits - a.visits, orders: b.orders - a.orders, ledger: b.ledger - a.ledger, audit: b.audit - a.audit, idem: b.idem - a.idem,
});
export const ZERO: RowCounts = { visits: 0, orders: 0, ledger: 0, audit: 0, idem: 0 };
export const IDEM_ONLY: RowCounts = { visits: 0, orders: 0, ledger: 0, audit: 0, idem: 1 };
export const ACCEPTED: RowCounts = { visits: 1, orders: 2, ledger: 1, audit: 1, idem: 1 };

/** Seed-fixtures wallets (…0001 @ e2e-center, …0001 @ e2e-center-b, …0002 @ e2e-center): "slug:balance:visits" each,
 * in that order; a missing membership reads "missing". Read-only. */
export async function fixtureWallets(admin: SupabaseClient): Promise<string[]> {
  const out: string[] = [];
  for (const [phone, slug] of [['+919000000001', 'e2e-center'], ['+919000000001', 'e2e-center-b'], ['+919000000002', 'e2e-center']]) {
    const p = await admin.from('profiles').select('id').eq('phone_e164', phone).maybeSingle();
    const c = await admin.from('centers').select('id').eq('slug', slug).maybeSingle();
    if (p.error || c.error) throw new Error('checkin.ts: fixture read failed');
    if (!p.data || !c.data) {
      out.push(`${slug}:missing`);
      continue;
    }
    const m = await admin.from('center_memberships').select('id').eq('user_id', p.data.id).eq('center_id', c.data.id).maybeSingle();
    if (m.error) throw new Error('checkin.ts: fixture membership read failed');
    if (!m.data) {
      out.push(`${slug}:missing`);
      continue;
    }
    const v = await admin.from('visits').select('id', { count: 'exact', head: true }).eq('membership_id', m.data.id);
    if (v.error) throw new Error('checkin.ts: fixture visits read failed');
    out.push(`${slug}:${await balanceOf(admin, m.data.id as string)}:${v.count ?? -1}`);
  }
  return out;
}

export type Reconciliation = {
  visits: number;
  debits: number;
  perCenterMismatch: string[]; // center ids where count(debit) ≠ count(visits)
  debitsWithoutVisit: number;
  visitsWithoutOneDebit: string[]; // visit ids without exactly one ledger row = a −1 debit at its own membership
  rosterMismatch: string[]; // membership ids where SUM(ledger) ≠ member_roster.balance
  negative: string[]; // membership ids with SUM < 0
  visitIds: string[];
};

/** AC-2 reconciliation over the given centers (service role; read-only). */
export async function reconcile(admin: SupabaseClient, centerIds: string[]): Promise<Reconciliation> {
  const v = await admin.from('visits').select('id, membership_id, center_id').in('center_id', centerIds);
  const l = await admin.from('credit_ledger').select('id, membership_id, center_id, entry_type, quantity, visit_id').in('center_id', centerIds);
  const r = await admin.from('member_roster').select('id, balance').in('center_id', centerIds);
  if (v.error || l.error || r.error) throw new Error('checkin.ts: reconciliation read failed');
  const visits = v.data as { id: string; membership_id: string; center_id: string }[];
  const ledger = l.data as { id: string; membership_id: string; center_id: string; entry_type: string; quantity: number; visit_id: string | null }[];
  const roster = r.data as { id: string; balance: number }[];
  const debits = ledger.filter((e) => e.entry_type === 'debit');
  const perCenterMismatch = centerIds.filter((c) =>
    visits.filter((x) => x.center_id === c).length !== debits.filter((x) => x.center_id === c).length
  );
  const visitsWithoutOneDebit = visits.filter((x) => {
    const rows = ledger.filter((e) => e.visit_id === x.id);
    return rows.length !== 1 || rows[0].entry_type !== 'debit' || rows[0].quantity !== -1 || rows[0].membership_id !== x.membership_id;
  }).map((x) => x.id);
  const sums = new Map<string, number>();
  for (const e of ledger) sums.set(e.membership_id, (sums.get(e.membership_id) ?? 0) + e.quantity);
  return {
    visits: visits.length,
    debits: debits.length,
    perCenterMismatch,
    debitsWithoutVisit: debits.filter((e) => e.visit_id === null).length,
    visitsWithoutOneDebit,
    rosterMismatch: roster.filter((m) => (sums.get(m.id) ?? 0) !== m.balance).map((m) => m.id),
    negative: [...sums.entries()].filter(([, s]) => s < 0).map(([id]) => id),
    visitIds: visits.map((x) => x.id).sort(),
  };
}

/** Center-local date (YYYY-MM-DD) of an instant, as private.service_day computes it. */
export function localDay(at: string | Date, timeZone = 'Asia/Kolkata'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

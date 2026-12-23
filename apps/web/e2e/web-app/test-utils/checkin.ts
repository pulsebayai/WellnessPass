// 14 pw-web S12 helpers: check-in by link and Done with tea on the web app (Maestro `checkin`, `checkin-ice`,
// `checkin-refusals`, `checkin-recovery`, `member-done-tea` on web; spec T7, T9; ux §0.3, §0.5, §0.9, §1).
// Copy is typed from ux.md and the built screens (04 UX §4–§8, 10 ice copy), never imported from the app.
// Data (spec T9, docs/test-data.md): every write is by a fresh member-pool account (+91 90000 6xxxx–9xxxx, never
// deleted, D-38) at a throwaway centre e2e-tmp-<runId>-<n> (test-owned menu, deactivated in afterAll /
// global-teardown), or — local stack only, as Maestro `checkin-ice` — at the fixture centre `e2e-center-ice`, which has
// no fixture member (10 O-6). Never a fixture wallet. Service key only (local stack and hosted dev).
import type { Locator, Page, Request } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { PRIVACY_NOTICE_VERSION } from '@wp/domain';
import {
  POOL_PHONE,
  adminDb,
  attachPoolMember,
  createPoolMember,
  type ThrowawayCenter,
  type ThrowawayUser,
} from '../../test-utils/admin-db';
import { assertNoActiveVisit, checkinCenter, type CheckInCenter } from '../../test-utils/checkin';
import { expect } from './guard';
import { FIXTURE_PIN, phoneInput, submitSignIn } from './signin';

// ---------- copy (04 UX §4–§8, ux §1; verbatim) ----------
export const CHECK_IN_AT = 'CHECK IN AT';
export const ORDER_H1 = 'Choose your tea and shake';
export const PLACED = 'Order placed.';
export const NO_ANSWER = "We couldn't confirm your order. Your credit is only used if the order went through. Try again to check.";
export const NOT_YOURS_H1 = "You're not a member at this center";
export const NOT_YOURS_BODY = 'Ask the center admin here to add you, or scan the code at your own center.';
export const PAUSED_H1 = (center: string) => `Paused at ${center}`;
export const PAUSED_BODY = (center: string) =>
  `Your membership at ${center} is paused, so you can't order here right now. Your credits are kept. Please speak to the center admin.`;
export const NO_CREDITS_H1 = (center: string) => `No credits left at ${center}`;
export const INACTIVE_H1 = (center: string) => `${center} isn't taking check-ins`;
export const INACTIVE_BODY = 'Check-in is turned off at this center right now. Please ask at the counter.';
export const DONE_WITH_TEA = 'Done with tea';

/** Every key the web client sends to member-checkin (D-48: all keys explicit; no `scanToSubmitMs` on web, spec P-8). */
export const WEB_CHECKIN_KEYS = ['centerSlug', 'iceId', 'idempotencyKey', 'shakeId', 'surprise', 'teaFlavorId', 'temperatureId'];

// ---------- data ----------

export type MenuIds = Record<string, string>; // label → menu item id
export type WebCheckinCenter = CheckInCenter & { labels: MenuIds };

/**
 * A throwaway centre with a menu of several items per group, so the arrow keys have somewhere to go: tea Ginger, Lemon
 * (+ the app's "Surprise me"), temperature Hot, Cold, shake Vanilla, Chocolate. No ice (the centre does not offer it).
 * Written as the service role through ops_upsert_menu_item (throwaway centre only).
 */
export async function webCheckinCenter(): Promise<WebCheckinCenter> {
  const center = await checkinCenter();
  const labels: MenuIds = { Ginger: center.menu.teaFlavorId, Hot: center.menu.temperatureId, Vanilla: center.menu.shakeId };
  const extra = [
    { kind: 'tea_flavor', code: 'lemon', label: 'Lemon', sort: 2 },
    { kind: 'tea_temperature', code: 'cold', label: 'Cold', sort: 2 },
    { kind: 'shake', code: 'chocolate', label: 'Chocolate', sort: 2 },
  ] as const;
  for (const item of extra) {
    const { data, error } = await adminDb().rpc('ops_upsert_menu_item', {
      p_center_id: center.id,
      p_kind: item.kind,
      p_code: item.code,
      p_label: item.label,
      p_sort_order: item.sort,
      p_is_active: true,
    });
    if (error || !data) throw new Error(`web checkin: ops_upsert_menu_item failed: ${error?.message ?? 'no id'}`);
    labels[item.label] = String(data);
  }
  return { ...center, labels };
}

export type PoolMember = { user: ThrowawayUser; membershipId: string; center: { id: string; slug: string; name: string } };

/** A fresh pool account attached (consent) at a throwaway centre with no grant (0 credits). H-2 asserted. */
export async function poolMemberWithoutCredits(center: ThrowawayCenter, actorId: string): Promise<PoolMember> {
  const user = await createPoolMember();
  const membershipId = await attachPoolMember({ user, center, actorId });
  await assertNoActiveVisit(user.id);
  return { user, membershipId, center };
}

const ICE_SLUG = 'e2e-center-ice';

/** True only on the local stack (the e2e-center-ice writes run there only, as Maestro `checkin-ice`). */
export function isLocalStack(): boolean {
  try {
    const h = new URL(process.env.SUPABASE_URL ?? '').hostname;
    return h === '127.0.0.1' || h === 'localhost';
  } catch {
    return false;
  }
}

/** One admin SQL function as `actorId`; throws unless it answers ok. */
async function adminCall(fn: string, actorId: string, params: Record<string, unknown>, args: Record<string, unknown>) {
  const requestId = randomUUID();
  const hash = createHash('sha256').update(JSON.stringify({ fn, requestId, ...params })).digest('hex');
  const { data, error } = await adminDb().rpc(fn, { p_actor: actorId, p_request_id: requestId, p_request_hash: hash, ...args });
  if (error) throw new Error(`web checkin: ${fn} failed: ${error.message}`);
  const res = data as { ok?: boolean; code?: string; membershipId?: string } | null;
  if (!res?.ok) throw new Error(`web checkin: ${fn} returned ${res?.code ?? 'no body'}`);
  return res;
}

/**
 * Local stack only: a fresh pool account attached at the fixture centre `e2e-center-ice` (MENU_DEFAULT + "With ice" /
 * "Without ice") by `actorId` (the fixture platform admin) through the real SQL functions, granted `credits`.
 * Refuses any other target, centre or phone range. Returns the account, membership and the centre's menu by label.
 */
export async function iceCenterMember(actorId: string, credits = 2): Promise<PoolMember & { labels: MenuIds }> {
  if (!isLocalStack()) throw new Error('web checkin: e2e-center-ice writes run on the local stack only');
  const c = await adminDb().from('centers').select('id, slug, name, is_active').eq('slug', ICE_SLUG).single();
  if (c.error || !c.data || c.data.is_active !== true) throw new Error(`web checkin: ${ICE_SLUG} missing or inactive`);
  const center = { id: String(c.data.id), slug: String(c.data.slug), name: String(c.data.name) };
  const user = await createPoolMember();
  if (!POOL_PHONE.test(user.phoneE164)) throw new Error('web checkin: pool phones only');
  const created = await adminCall(
    'admin_create_or_attach_member',
    actorId,
    { centerId: center.id, phone: user.phoneE164, displayName: user.name, consent: true },
    {
      p_center_id: center.id,
      p_phone_e164: user.phoneE164,
      p_display_name: user.name,
      p_consent: true,
      p_notice_version: PRIVACY_NOTICE_VERSION,
      p_new_user_id: null,
      p_temp_pin_hash: null,
    },
  );
  const membershipId = String(created.membershipId);
  await adminCall('admin_record_grant', actorId, { membershipId, credits }, {
    p_membership_id: membershipId,
    p_credits: credits,
    p_order_ref: `E2E-WEB-ICE-${randomUUID().slice(0, 8).toUpperCase()}`,
  });
  await assertNoActiveVisit(user.id);
  const m = await adminDb().from('menu_items').select('id, label').eq('center_id', center.id).eq('is_active', true);
  if (m.error) throw new Error(`web checkin: read menu failed: ${m.error.message}`);
  const labels: MenuIds = {};
  for (const r of m.data ?? []) labels[String(r.label)] = String(r.id);
  return { user, membershipId, center, labels };
}

/** Visits of one user at one centre (service role; read-only). */
export async function visitsAt(userId: string, centerId: string): Promise<{ id: string; status: string; token_no: number }[]> {
  const { data, error } = await adminDb().from('visits').select('id, status, token_no').eq('user_id', userId).eq('center_id', centerId);
  if (error) throw new Error(`web checkin: read visits failed: ${error.message}`);
  return (data ?? []).map((r) => ({ id: String(r.id), status: String(r.status), token_no: Number(r.token_no) }));
}

/** Orders of one visit (service role; read-only). */
export async function ordersOf(visitId: string): Promise<{ id: string; kind: string; state: string; ice_label: string | null }[]> {
  const { data, error } = await adminDb().from('orders').select('id, kind, state, ice_label').eq('visit_id', visitId);
  if (error) throw new Error(`web checkin: read orders failed: ${error.message}`);
  return (data ?? []).map((r) => ({ id: String(r.id), kind: String(r.kind), state: String(r.state), ice_label: r.ice_label == null ? null : String(r.ice_label) }));
}

/** Balance (SUM of the ledger) and debit count of one membership (service role; read-only). */
export async function walletOf(membershipId: string): Promise<{ balance: number; debits: number }> {
  const { data, error } = await adminDb().from('credit_ledger').select('entry_type, quantity').eq('membership_id', membershipId);
  if (error) throw new Error(`web checkin: read ledger failed: ${error.message}`);
  const rows = data ?? [];
  return { balance: rows.reduce((s, r) => s + Number(r.quantity), 0), debits: rows.filter((r) => r.entry_type === 'debit').length };
}

// ---------- browser ----------

/** Signs `user` in on the Sign in screen already shown (/ or /checkin/<slug>); one paced pin-login call. */
export async function signInPool(page: Page, user: ThrowawayUser): Promise<void> {
  await expect(phoneInput(page)).toBeVisible({ timeout: 20_000 });
  const r = await submitSignIn(page, user.local, FIXTURE_PIN, 'click');
  expect(r.status(), 'pin-login 200').toBe(200);
}

const fnPath = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
};
export const isCheckinPost = (r: Request) => r.method() === 'POST' && fnPath(r.url()).endsWith('/functions/v1/member-checkin');
export const isQueueActionPost = (r: Request) => r.method() === 'POST' && fnPath(r.url()).endsWith('/functions/v1/queue-action');

export type SentPost = { t: number; body: Record<string, unknown>; origin: string | undefined; status?: number; acao?: string | null };

/** Records every POST matching `match` from now on: parsed body, Origin header, and (when answered) status + ACAO. */
export function recordPosts(page: Page, match: (r: Request) => boolean): { readonly list: SentPost[] } {
  const box = { list: [] as SentPost[] };
  const byReq = new Map<Request, SentPost>();
  page.on('request', (r) => {
    if (!match(r)) return;
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(r.postData() ?? '{}') as Record<string, unknown>;
    } catch {
      body = { __unparsable: true };
    }
    const sent: SentPost = { t: Date.now(), body, origin: undefined };
    byReq.set(r, sent);
    box.list.push(sent);
    // Chromium leaves security headers (Origin) out of headers(); allHeaders() has them in every browser.
    void r.allHeaders().then(
      (h) => {
        sent.origin = h['origin'];
      },
      () => undefined,
    );
  });
  page.on('response', (res) => {
    const sent = byReq.get(res.request());
    if (!sent) return;
    sent.status = res.status();
    void res.allHeaders().then(
      (h) => {
        sent.acao = h['access-control-allow-origin'] ?? null;
      },
      () => undefined,
    );
  });
  return box;
}

/**
 * AC-3 browser proof for one recorded POST: it carried the web-app origin and its answer allowed it. Local/CI:
 * `WEB_APP_ORIGINS` is empty and the local gateway answers `*` itself (D-71); hosted: the exact origin.
 */
export async function expectCors(sent: SentPost, page: Page): Promise<void> {
  const origin = new URL(page.url()).origin;
  await expect.poll(() => sent.origin, { message: 'Origin = the web-app origin', timeout: 5_000 }).toBe(origin);
  await expect.poll(() => sent.acao !== undefined, { message: 'the answer\'s headers were read', timeout: 5_000 }).toBe(true);
  if (isLocalStack()) expect([origin, '*'], 'ACAO on the answer').toContain(sent.acao);
  else expect(sent.acao, 'ACAO = the exact web-app origin').toBe(origin);
}

/** The radio named `name` inside the radiogroup named `group` (react-native-web: role radio, aria-checked). */
export const radio = (page: Page, group: string, name: string): Locator =>
  page.getByRole('radiogroup', { name: group }).getByRole('radio', { name, exact: true });

/** tabindex of every radio of one group, in DOM order (roving tabindex: exactly one "0"). */
export async function groupTabIndexes(page: Page, group: string): Promise<(string | null)[]> {
  return page
    .getByRole('radiogroup', { name: group })
    .getByRole('radio')
    .evaluateAll((els) => els.map((e) => e.getAttribute('tabindex')));
}

/** What has keyboard focus: role, accessible name (aria-label or text) and aria-checked. */
export async function focused(page: Page): Promise<{ role: string | null; name: string; checked: string | null }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { role: null, name: '', checked: null };
    return {
      role: el.getAttribute('role'),
      name: (el.getAttribute('aria-label') || el.textContent || '').trim(),
      checked: el.getAttribute('aria-checked'),
    };
  });
}

/**
 * Focus is on the radio `name` (hard: S12's keyboard contract) and it is checked (soft: on web the checked state is
 * exposed only as `aria-checked`; react-native-web 0.21 drops `accessibilityState` — design call F-1 of the S12 tester).
 */
export async function expectFocusedRadio(page: Page, name: string | RegExp, msg: string, checked = true): Promise<void> {
  const f = await focused(page);
  expect(f.role, `${msg}: a radio has focus`).toBe('radio');
  if (typeof name === 'string') expect(f.name, `${msg}: focus on ${name}`).toBe(name);
  else expect(f.name, `${msg}: focus on ${String(name)}`).toMatch(name);
  if (checked) expect.soft(f.checked, `${msg}: aria-checked="true" (F-1)`).toBe('true');
}

/** Presses Tab until the focused element matches, at most `max` times; returns the names passed on the way. */
export async function tabUntil(
  page: Page,
  done: (f: { role: string | null; name: string }) => boolean,
  max = 8,
  key: 'Tab' | 'Shift+Tab' = 'Tab',
): Promise<string[]> {
  const passed: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    const f = await focused(page);
    passed.push(`${f.role ?? '-'}:${f.name}`);
    if (done(f)) return passed;
  }
  throw new Error(`focus never reached the target after ${max} × ${key}: ${passed.join(' → ')}`);
}

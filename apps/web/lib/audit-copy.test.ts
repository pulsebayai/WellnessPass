// 07-A A8 (batch WA): audit log copy (plan A8 interfaces; spec UX §2b–§2d, API "Audit read" → "Reason masking"
// (A-8 (a), A-R4); UX-AC-16, UX-AC-17).
// Shapes are the `before`/`after` objects today's definer functions write (supabase/migrations inserts, 07 M2 for
// credit.adjusted); action codes come from the A1 fixture (`__fixtures__/audit-actions-07.json`) plus credit.adjusted.
// Every expected string is typed here from the spec. Special characters sit in named constants: MIDDLE DOT U+00B7, RIGHT ARROW
// U+2192, MINUS SIGN U+2212, BULLET U+2022, EM DASH U+2014.
//
// Loading (06 W1 rule): non-literal specifier + local type; each test fails alone with the missing-module error until
// the builder's pass.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type AuditRow = {
  id: string;
  occurred_at: string;
  center_name: string | null;
  center_timezone: string | null;
  category: string;
  action: string;
  actor_role: string;
  actor_name: string | null;
  object_type: string;
  reason: string | null;
  before: unknown;
  after: unknown;
  subject_membership_id: string | null;
  subject_name: string | null;
  token_no: number | null;
};
type CopyModule = {
  auditActionLabel(action: string, after: unknown): string;
  auditCategoryLabel(category: string): string;
  auditSummary(row: Pick<AuditRow, 'action' | 'before' | 'after' | 'token_no'>): string;
  auditWho(row: Pick<AuditRow, 'actor_role' | 'actor_name' | 'action'>): { name: string; role: string };
  auditAbout(row: Pick<AuditRow, 'object_type' | 'subject_name' | 'token_no' | 'center_name'>): string;
  maskReasonPhones(reason: string | null): string;
};
const COPY_MODULE: string = '@/lib/audit-copy';
async function load(): Promise<CopyModule> {
  return (await import(/* @vite-ignore */ COPY_MODULE)) as CopyModule;
}

const DOT = '·';
const ARROW = '→';
const MINUS = '−';
const MASK = '•••';
const MASKED_3210 = `+91 •••••• 3210`;
const DASH = '—';
const NAME_AT_CENTER = 'E2E Tmp Member';

const UUID_A = '0a000000-0000-4000-8000-00000000000a';
const UUID_B = '0b000000-0000-4000-8000-00000000000b';
const UUID_C = '0c000000-0000-4000-8000-00000000000c';

const FIXTURE = JSON.parse(
  readFileSync(fileURLToPath(new URL('./__fixtures__/audit-actions-07.json', import.meta.url)), 'utf8'),
) as { actions: string[] };
const ALL_ACTIONS = [...FIXTURE.actions, 'credit.adjusted'];

// The view's category expression (spec M3, verbatim logic).
function sqlCategory(action: string): string {
  const head = action.split('.')[0] ?? '';
  if (head === 'account') return 'role';
  if (head === 'order') return 'visit';
  if (head === 'platform') return 'center';
  return head;
}

const CATEGORY_LABEL: Record<string, string> = {
  credit: 'Credits',
  member: 'Members',
  role: 'Staff and accounts',
  visit: 'Queue and visits',
  center: 'Centers and settings',
};

type Shape = {
  label: string;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  token_no: number | null;
  actionShown: string;
  details: string;
};

// UX §2c, one or more shapes per action code.
const SHAPES: Shape[] = [
  {
    label: 'center created',
    action: 'center.created',
    before: null,
    after: { slug: 'e2e-tmp-x', name: 'E2E Tmp Center', location: null, timezone: 'Asia/Kolkata', is_active: true },
    token_no: null,
    actionShown: 'Center created',
    details: 'Timezone Asia/Kolkata',
  },
  {
    label: 'center deactivated',
    action: 'center.deactivated',
    before: { is_active: true },
    after: { is_active: false },
    token_no: null,
    actionShown: 'Center deactivated',
    details: `Active ${ARROW} Inactive`,
  },
  {
    label: 'center reactivated',
    action: 'center.reactivated',
    before: { is_active: false },
    after: { is_active: true },
    token_no: null,
    actionShown: 'Center reactivated',
    details: `Inactive ${ARROW} Active`,
  },
  {
    label: 'platform settings: only changed values',
    action: 'platform.settings_changed',
    before: { staff_poll_interval_ms: 2000, tv_poll_interval_ms: 2000, tv_served_linger_s: 60 },
    after: { staff_poll_interval_ms: 3000, tv_poll_interval_ms: 2000, tv_served_linger_s: 30 },
    token_no: null,
    actionShown: 'Platform settings changed',
    details: `Staff refresh 2 s ${ARROW} 3 s ${DOT} TV keeps served orders 60 s ${ARROW} 30 s`,
  },
  {
    label: 'platform settings: TV refresh only',
    action: 'platform.settings_changed',
    before: { staff_poll_interval_ms: 2000, tv_poll_interval_ms: 2000, tv_served_linger_s: 60 },
    after: { staff_poll_interval_ms: 2000, tv_poll_interval_ms: 5000, tv_served_linger_s: 60 },
    token_no: null,
    actionShown: 'Platform settings changed',
    details: `TV refresh 2 s ${ARROW} 5 s`,
  },
  {
    label: 'role given to an existing account',
    action: 'role.assigned',
    before: null,
    after: { user_id: UUID_A, role: 'staff', center_id: UUID_B, existing_account: true },
    token_no: null,
    actionShown: 'Role given',
    details: `Staff ${DOT} existing account`,
  },
  {
    label: 'role given (02 migration row, platform admin)',
    action: 'role.assigned',
    before: null,
    after: { user_id: UUID_A, role: 'platform_admin' },
    token_no: null,
    actionShown: 'Role given',
    details: 'Platform admin',
  },
  {
    label: 'role removed',
    action: 'role.removed',
    before: { user_id: UUID_A, role: 'center_admin', center_id: UUID_B, revoked: false },
    after: { revoked: true },
    token_no: null,
    actionShown: 'Role removed',
    details: 'Center admin removed',
  },
  {
    label: 'account created',
    action: 'account.created',
    before: null,
    after: { user_id: UUID_A, role: 'staff', center_id: UUID_B, must_change_pin: true },
    token_no: null,
    actionShown: 'Account created',
    details: `Staff ${DOT} must set own PIN`,
  },
  {
    label: 'PIN reset, was locked',
    action: 'account.pin_reset',
    before: { must_change_pin: false, locked: true },
    after: { must_change_pin: true, locked: false },
    token_no: null,
    actionShown: 'PIN reset',
    details: `Temporary PIN set ${DOT} lock cleared`,
  },
  {
    label: 'PIN reset, not locked',
    action: 'account.pin_reset',
    before: { must_change_pin: false, locked: false },
    after: { must_change_pin: true, locked: false },
    token_no: null,
    actionShown: 'PIN reset',
    details: 'Temporary PIN set',
  },
  {
    label: 'PIN changed',
    action: 'account.pin_changed',
    before: { must_change_pin: true },
    after: { must_change_pin: false },
    token_no: null,
    actionShown: 'PIN changed',
    details: 'Own PIN set',
  },
  {
    label: 'member created',
    action: 'member.created',
    before: null,
    after: {
      user_id: UUID_A, center_id: UUID_B, status: 'active', new_account: true, must_change_pin: true,
      consent_confirmed: true, notice_version: '2',
    },
    token_no: null,
    actionShown: 'Member added (new account)',
    details: `Privacy notice v2 confirmed ${DOT} must set own PIN`,
  },
  {
    label: 'member attached',
    action: 'member.attached',
    before: null,
    after: {
      user_id: UUID_A, center_id: UUID_B, status: 'active', existing_account: true, consent_confirmed: true,
      notice_version: '2',
    },
    token_no: null,
    actionShown: 'Member added (existing account)',
    details: 'Privacy notice v2 confirmed',
  },
  {
    label: 'member renamed',
    action: 'member.renamed',
    before: null,
    after: { changed: ['display_name'] },
    token_no: null,
    actionShown: 'Member name changed',
    details: 'Display name changed',
  },
  {
    label: 'member paused',
    action: 'member.paused',
    before: { status: 'active' },
    after: { status: 'paused' },
    token_no: null,
    actionShown: 'Membership paused',
    details: `Active ${ARROW} Paused`,
  },
  {
    label: 'member resumed',
    action: 'member.resumed',
    before: { status: 'paused' },
    after: { status: 'active' },
    token_no: null,
    actionShown: 'Membership resumed',
    details: `Paused ${ARROW} Active`,
  },
  {
    label: 'subscription recorded',
    action: 'credit.granted',
    before: null,
    after: {
      membership_id: UUID_A, subscription_id: UUID_B, entry_type: 'grant', quantity: 30, order_ref: 'HL-2026-0042',
      balance_after: 33,
    },
    token_no: null,
    actionShown: 'Subscription recorded',
    details: `+30 credits ${DOT} order HL-2026-0042 ${DOT} balance after 33`,
  },
  {
    label: 'opening balance',
    action: 'credit.opening_balance',
    before: null,
    after: { membership_id: UUID_A, entry_type: 'opening_balance', quantity: 12, balance_after: 12 },
    token_no: null,
    actionShown: 'Opening balance added',
    details: `+12 credits ${DOT} balance after 12`,
  },
  {
    label: 'subscription voided',
    action: 'credit.voided',
    before: { entry_id: UUID_A, entry_type: 'grant', quantity: 30 },
    after: { void_entry_id: UUID_B, entry_type: 'grant_void', quantity: -30, balance_after: 3 },
    token_no: null,
    actionShown: 'Entry voided',
    details: `Subscription voided ${DOT} ${MINUS}30 credits`,
  },
  {
    label: 'opening balance voided',
    action: 'credit.voided',
    before: { entry_id: UUID_A, entry_type: 'opening_balance', quantity: 12 },
    after: { void_entry_id: UUID_B, entry_type: 'opening_balance_void', quantity: -12, balance_after: 0 },
    token_no: null,
    actionShown: 'Entry voided',
    details: `Opening balance voided ${DOT} ${MINUS}12 credits`,
  },
  {
    label: 'credit refunded',
    action: 'credit.refunded',
    before: null,
    after: { membership_id: UUID_A, visit_id: UUID_B, debit_entry_id: UUID_C, token_no: 12, quantity: 1, balance_after: 4 },
    token_no: 12,
    actionShown: 'Credit refunded',
    details: `+1 credit ${DOT} token 012 ${DOT} balance after 4`,
  },
  {
    label: 'checked in',
    action: 'visit.checked_in',
    before: null,
    after: {
      membership_id: UUID_A, entry_id: UUID_B, token_no: 12, service_day: '2026-12-12', tea_code: 'ginger',
      temperature_code: 'warm', shake_code: 'vanilla', surprise: false, balance_after: 2,
    },
    token_no: 12,
    actionShown: 'Checked in',
    details: `Token 012 ${DOT} 1 credit used`,
  },
  {
    label: 'tea started preparing',
    action: 'order.advanced',
    before: { state: 'queued' },
    after: { state: 'preparing', kind: 'tea', visit_id: UUID_A, token_no: 12, shake_unlocked: false, visit_completed: false },
    token_no: 12,
    actionShown: 'Started preparing',
    details: `Tea ${DOT} token 012 ${DOT} In queue ${ARROW} Preparing`,
  },
  {
    label: 'shake started preparing',
    action: 'order.advanced',
    before: { state: 'queued' },
    after: { state: 'preparing', kind: 'shake', visit_id: UUID_A, token_no: 7, shake_unlocked: false, visit_completed: false },
    token_no: 7,
    actionShown: 'Started preparing',
    details: `Shake ${DOT} token 007 ${DOT} In queue ${ARROW} Preparing`,
  },
  {
    label: 'visit cancelled with refund',
    action: 'visit.cancelled',
    before: { status: 'active', tea_state: 'queued', shake_state: 'locked' },
    after: {
      status: 'cancelled', end_reason: 'staff_cancelled', tea_state: 'cancelled', shake_state: 'cancelled', token_no: 12,
      service_day: '2026-12-12', refund_entry_id: UUID_C, balance_after: 3,
    },
    token_no: 12,
    actionShown: 'Visit cancelled',
    details: `Token 012 ${DOT} credit refunded`,
  },
  {
    label: 'visit cancelled without refund',
    action: 'visit.cancelled',
    before: { status: 'active', tea_state: 'queued', shake_state: 'locked' },
    after: {
      status: 'cancelled', end_reason: 'staff_cancelled', tea_state: 'cancelled', shake_state: 'cancelled', token_no: 12,
      service_day: '2026-12-12', refund_entry_id: null,
    },
    token_no: 12,
    actionShown: 'Visit cancelled',
    details: `Token 012 ${DOT} no refund`,
  },
  {
    label: 'visit day closed',
    action: 'visit.day_closed',
    before: { status: 'active', tea_state: 'served', shake_state: 'locked' },
    after: {
      status: 'cancelled', end_reason: 'day_closed', tea_state: 'served', shake_state: 'cancelled', token_no: 12,
      service_day: '2026-12-11', source: 'job',
    },
    token_no: 12,
    actionShown: 'Visit ended at day close',
    details: `Token 012 ${DOT} not served ${DOT} no refund`,
  },
  {
    label: 'credits adjusted +2',
    action: 'credit.adjusted',
    before: { balance: 3 },
    after: { membership_id: UUID_A, entry_type: 'adjustment', quantity: 2, visit_id: null, token_no: null, balance_after: 5 },
    token_no: null,
    actionShown: 'Credits adjusted',
    details: `+2 credits ${DOT} balance after 5`,
  },
  {
    label: 'credits adjusted −3',
    action: 'credit.adjusted',
    before: { balance: 5 },
    after: { membership_id: UUID_A, entry_type: 'adjustment', quantity: -3, visit_id: null, token_no: null, balance_after: 2 },
    token_no: null,
    actionShown: 'Credits adjusted',
    details: `${MINUS}3 credits ${DOT} balance after 2`,
  },
  {
    label: 'credits adjusted, linked +1',
    action: 'credit.adjusted',
    before: { balance: 3 },
    after: { membership_id: UUID_A, entry_type: 'adjustment', quantity: 1, visit_id: UUID_B, token_no: 12, balance_after: 4 },
    token_no: 12,
    actionShown: 'Credits adjusted',
    details: `+1 credit ${DOT} token 012 ${DOT} balance after 4`,
  },
];

// Extra keys that must never reach the output (UX-AC-17 fuzz; D-23 / UX §2f).
const FUZZ_PHONE = '+919000001234';
const FUZZ_NAME = 'Fuzz Display Name';
const FUZZ_USER = '0f000000-0000-4000-8000-0000000000ff';
const FUZZ_REQUEST = '0e000000-0000-4000-8000-0000000000ee';
const FUZZ = { phone_e164: FUZZ_PHONE, display_name: FUZZ_NAME, user_id: FUZZ_USER, request_id: FUZZ_REQUEST };
function fuzz(o: Record<string, unknown> | null): Record<string, unknown> {
  return { ...(o ?? {}), ...FUZZ };
}
function assertClean(out: string, context: string): void {
  for (const banned of [FUZZ_PHONE, '9000001234', FUZZ_NAME, FUZZ_USER, FUZZ_REQUEST, 'phone', 'display_name', 'user_id', 'request_id', '{', '"']) {
    expect(out.includes(banned), `${context}: output contains ${banned}`).toBe(false);
  }
}

describe('audit copy covers every recorded action (UX-AC-17)', () => {
  it('the A1 fixture + credit.adjusted are all in the shape table, and every code has a plain label', async () => {
    const { auditActionLabel } = await load();
    expect(ALL_ACTIONS).toHaveLength(23);
    const shaped = new Set(SHAPES.map((s) => s.action));
    for (const action of ALL_ACTIONS) {
      expect(shaped.has(action), `no shape for ${action}`).toBe(true);
      const after = SHAPES.find((s) => s.action === action)?.after ?? null;
      expect(auditActionLabel(action, after), action).not.toBe('Other change');
    }
  });
});

describe('auditActionLabel and auditSummary per shape (UX §2c, UX-AC-17)', () => {
  for (const s of SHAPES) {
    it(`${s.action}: ${s.label}`, async () => {
      const { auditActionLabel, auditSummary } = await load();
      expect(auditActionLabel(s.action, s.after)).toBe(s.actionShown);
      expect(auditSummary({ action: s.action, before: s.before, after: s.after, token_no: s.token_no })).toBe(s.details);
    });

    it(`${s.action}: ${s.label} (fuzzed with phone_e164, display_name, user_id, request_id)`, async () => {
      const { auditActionLabel, auditSummary } = await load();
      const after = fuzz(s.after);
      const before = fuzz(s.before);
      const label = auditActionLabel(s.action, after);
      const details = auditSummary({ action: s.action, before, after, token_no: s.token_no });
      expect(label).toBe(s.actionShown);
      expect(details).toBe(s.details);
      assertClean(label, `${s.action} label`);
      assertClean(details, `${s.action} details`);
    });
  }

  it('order.advanced: served → "Marked served"; tea completed → "Tea done" with " · shake unlocked"', async () => {
    const { auditActionLabel, auditSummary } = await load();
    const served = { state: 'served', kind: 'shake', visit_id: UUID_A, token_no: 12, shake_unlocked: false, visit_completed: true };
    expect(auditActionLabel('order.advanced', served)).toBe('Marked served');
    const servedDetails = auditSummary({ action: 'order.advanced', before: { state: 'preparing' }, after: served, token_no: 12 });
    expect(servedDetails.startsWith(`Shake ${DOT} token 012 ${DOT} Preparing ${ARROW} `), servedDetails).toBe(true);
    expect(servedDetails.endsWith(` ${DOT} visit complete`), servedDetails).toBe(true);

    const teaServed = { state: 'served', kind: 'tea', visit_id: UUID_A, token_no: 12, shake_unlocked: false, visit_completed: false };
    expect(auditActionLabel('order.advanced', teaServed)).toBe('Marked served');

    const done = { state: 'completed', kind: 'tea', visit_id: UUID_A, token_no: 12, shake_unlocked: true, visit_completed: false };
    expect(auditActionLabel('order.advanced', done)).toBe('Tea done');
    const doneDetails = auditSummary({ action: 'order.advanced', before: { state: 'served' }, after: done, token_no: 12 });
    expect(doneDetails.startsWith(`Tea ${DOT} token 012 ${DOT} `), doneDetails).toBe(true);
    expect(doneDetails.endsWith(` ${DOT} shake unlocked`), doneDetails).toBe(true);
    assertClean(doneDetails, 'tea done');
  });

  it('a known action whose allow-listed keys are all missing → "—"', async () => {
    const { auditSummary } = await load();
    expect(auditSummary({ action: 'center.created', before: null, after: null, token_no: null })).toBe(DASH);
    expect(auditSummary({ action: 'center.created', before: FUZZ, after: FUZZ, token_no: null })).toBe(DASH);
  });
});

describe('unknown action (UX-AC-16 unit half)', () => {
  it('→ Action "Other change", Details = the action code; nothing from before/after', async () => {
    const { auditActionLabel, auditSummary } = await load();
    expect(auditActionLabel('member.something', fuzz({ quantity: 3 }))).toBe('Other change');
    const details = auditSummary({ action: 'member.something', before: fuzz(null), after: fuzz({ quantity: 3 }), token_no: 12 });
    expect(details).toBe('member.something');
  });
});

describe('auditCategoryLabel (UX §2a filter words, view category expression)', () => {
  it('each category → its filter word', async () => {
    const { auditCategoryLabel } = await load();
    for (const [category, label] of Object.entries(CATEGORY_LABEL)) {
      expect(auditCategoryLabel(category), category).toBe(label);
    }
  });

  it('every recorded action maps (through the view expression) to the UX §2c category', async () => {
    const { auditCategoryLabel } = await load();
    const expected: Record<string, string> = {
      center: 'Centers and settings',
      platform: 'Centers and settings',
      role: 'Staff and accounts',
      account: 'Staff and accounts',
      member: 'Members',
      credit: 'Credits',
      visit: 'Queue and visits',
      order: 'Queue and visits',
    };
    for (const action of ALL_ACTIONS) {
      expect(auditCategoryLabel(sqlCategory(action)), action).toBe(expected[action.split('.')[0] ?? '']);
    }
  });
});

describe('auditWho (UX §2b; UX-AC-16)', () => {
  it('readable actor name + role line', async () => {
    const { auditWho } = await load();
    expect(auditWho({ actor_role: 'staff', actor_name: 'E2E Staff', action: 'credit.refunded' })).toEqual({ name: 'E2E Staff', role: 'Staff' });
    expect(auditWho({ actor_role: 'center_admin', actor_name: 'E2E Center Admin', action: 'credit.adjusted' })).toEqual({
      name: 'E2E Center Admin',
      role: 'Center admin',
    });
    expect(auditWho({ actor_role: 'platform_admin', actor_name: 'E2E Platform Admin', action: 'center.created' })).toEqual({
      name: 'E2E Platform Admin',
      role: 'Platform admin',
    });
  });

  it('unreadable actor name → the role word on both lines', async () => {
    const { auditWho } = await load();
    expect(auditWho({ actor_role: 'staff', actor_name: null, action: 'order.advanced' })).toEqual({ name: 'Staff', role: 'Staff' });
    expect(auditWho({ actor_role: 'center_admin', actor_name: null, action: 'member.paused' })).toEqual({
      name: 'Center admin',
      role: 'Center admin',
    });
    expect(auditWho({ actor_role: 'platform_admin', actor_name: null, action: 'role.assigned' })).toEqual({
      name: 'Platform admin',
      role: 'Platform admin',
    });
  });

  it('system → "System" / "Automatic"', async () => {
    const { auditWho } = await load();
    expect(auditWho({ actor_role: 'system', actor_name: null, action: 'visit.day_closed' })).toEqual({ name: 'System', role: 'Automatic' });
    expect(auditWho({ actor_role: 'system', actor_name: null, action: 'role.assigned' })).toEqual({ name: 'System', role: 'Automatic' });
  });

  it('self → "Member"; self on account.pin_changed → "Account holder"', async () => {
    const { auditWho } = await load();
    expect(auditWho({ actor_role: 'self', actor_name: null, action: 'visit.checked_in' }).name).toBe('Member');
    expect(auditWho({ actor_role: 'self', actor_name: null, action: 'order.advanced' }).name).toBe('Member');
    expect(auditWho({ actor_role: 'self', actor_name: null, action: 'account.pin_changed' }).name).toBe('Account holder');
  });
});

describe('auditAbout (UX §2d; UX-AC-14/16 unit half)', () => {
  const base = { subject_name: null, token_no: null, center_name: 'E2E Center' };
  it('membership and ledger entry → the member display name at that center (no token)', async () => {
    const { auditAbout } = await load();
    expect(auditAbout({ ...base, object_type: 'membership', subject_name: NAME_AT_CENTER })).toBe(NAME_AT_CENTER);
    expect(auditAbout({ ...base, object_type: 'ledger_entry', subject_name: NAME_AT_CENTER })).toBe(NAME_AT_CENTER);
    expect(auditAbout({ ...base, object_type: 'ledger_entry', subject_name: NAME_AT_CENTER, token_no: 12 })).toBe(NAME_AT_CENTER);
  });

  it('member visit / order → "{name} · token {012}"', async () => {
    const { auditAbout } = await load();
    expect(auditAbout({ ...base, object_type: 'visit', subject_name: NAME_AT_CENTER, token_no: 12 })).toBe(`${NAME_AT_CENTER} ${DOT} token 012`);
    expect(auditAbout({ ...base, object_type: 'order', subject_name: NAME_AT_CENTER, token_no: 1234 })).toBe(`${NAME_AT_CENTER} ${DOT} token 1234`);
  });

  it('account / role assignment → profile name, else "A person"', async () => {
    const { auditAbout } = await load();
    expect(auditAbout({ ...base, object_type: 'account', subject_name: 'E2E Staff' })).toBe('E2E Staff');
    expect(auditAbout({ ...base, object_type: 'account', subject_name: null })).toBe('A person');
    expect(auditAbout({ ...base, object_type: 'role_assignment', subject_name: null })).toBe('A person');
  });

  it('center → center name; platform settings → "Platform settings"', async () => {
    const { auditAbout } = await load();
    expect(auditAbout({ ...base, object_type: 'center' })).toBe('E2E Center');
    expect(auditAbout({ ...base, object_type: 'platform_settings', center_name: null })).toBe('Platform settings');
  });

  it('not resolvable → "—"', async () => {
    const { auditAbout } = await load();
    expect(auditAbout({ ...base, object_type: 'membership', subject_name: null })).toBe(DASH);
    expect(auditAbout({ ...base, object_type: 'ledger_entry', subject_name: null })).toBe(DASH);
  });
});


describe('maskReasonPhones (spec API "Reason masking", A-R4)', () => {
  const cases: Array<[string, string]> = [
    ['9876543210', MASKED_3210],
    ['+91 98765 43210', MASKED_3210],
    ['+91-98765-43210', MASKED_3210],
    ['+919876543210', MASKED_3210],
    ['098765 43210', MASKED_3210],
    ['091 98765 43210', MASKED_3210],
    ['91 9876543210', MASKED_3210],
    ['98765.43210', MASKED_3210],
    ['0413 2223344', MASK],
    ['123456789012', MASK],
    ['5123456789', MASK],
    ['+44 20 7946 0958', MASK],
    ['Member called from 98765 43210 about the shake', `Member called from ${MASKED_3210} about the shake`],
    ['Called 9876543210 and 0413 2223344 twice', `Called ${MASKED_3210} and ${MASK} twice`],
    ['Two: 6000012345, 7000098765.', `Two: +91 •••••• 2345, +91 •••••• 8765.`],
  ];
  for (const [input, out] of cases) {
    it(`${JSON.stringify(input)} → ${JSON.stringify(out)}`, async () => {
      const { maskReasonPhones } = await load();
      expect(maskReasonPhones(input)).toBe(out);
    });
  }

  it('fewer than 10 digits stay unchanged', async () => {
    const { maskReasonPhones } = await load();
    for (const s of ['987654321', 'Shake served twice on 9 Dec by mistake', 'order 12345 at 10:15', 'token 012', '98765 4321', 'Paper card showed 3 fewer']) {
      expect(maskReasonPhones(s), s).toBe(s);
    }
  });

  it('null → "—"', async () => {
    const { maskReasonPhones } = await load();
    expect(maskReasonPhones(null)).toBe(DASH);
  });
});

// 07-B B8 (UX §B8.1; UX-AC-B17 vt half; FR-B6 web; #10 additive: the A1 fixture and the `toHaveLength(23)` case above
// stay untouched). Guest rows carry `visit_kind: 'guest'` from `console_audit_events` (M5) and `subject_name` null.
// `after` shapes are the ones M5 writes: `visit.guest_created` after = exactly {kind, token_no, service_day, tea_code,
// temperature_code, shake_code, surprise} (spec-07b AC-B1); guest cancel/day close/advance write the 05 shapes.
// Typecheck-safe red (06 W1 rule, plan B8): the copy functions are called through a local wider type with the optional
// `visit_kind`, so before the builder's pass this fails as an assertion ("Other change" / "—" / no "guest"), never in
// `typecheck`.
type VisitKind = 'member' | 'guest' | null;
type GuestCopyModule = {
  auditActionLabel(action: string, after: unknown): string;
  auditCategoryLabel(category: string): string;
  auditSummary(row: Pick<AuditRow, 'action' | 'before' | 'after' | 'token_no'> & { visit_kind?: VisitKind }): string;
  auditWho(row: Pick<AuditRow, 'actor_role' | 'actor_name' | 'action'>): { name: string; role: string };
  auditAbout(row: Pick<AuditRow, 'object_type' | 'subject_name' | 'token_no' | 'center_name'> & { visit_kind?: VisitKind }): string;
  maskReasonPhones(reason: string | null): string;
};
async function loadGuest(): Promise<GuestCopyModule> {
  return (await load()) as unknown as GuestCopyModule;
}

describe('07-B guest rows (UX §B8.1)', () => {
  const GUEST_CODES = { tea_code: 'ginger', temperature_code: 'warm', shake_code: 'vanilla' };
  const CREATED_AFTER = { kind: 'guest', token_no: 15, service_day: '2026-12-15', ...GUEST_CODES, surprise: false };
  const ABOUT_BASE = { subject_name: null, center_name: 'E2E Tmp Center' };
  const GUEST_ABOUT_015 = `Guest ${DOT} token 015`;

  it('visit.guest_created has its label, About and Details', async () => {
    const { auditActionLabel, auditCategoryLabel, auditSummary, auditWho, auditAbout, maskReasonPhones } = await loadGuest();
    // Action
    expect(auditActionLabel('visit.guest_created', CREATED_AFTER)).toBe('Guest visit added');
    expect(auditActionLabel('visit.guest_created', null)).toBe('Guest visit added');
    // Category: the view's existing `visit.` prefix rule
    expect(sqlCategory('visit.guest_created')).toBe('visit');
    expect(auditCategoryLabel(sqlCategory('visit.guest_created'))).toBe('Queue and visits');
    // Who: actor name + the role line from actor_role (staff or center admin)
    expect(auditWho({ actor_role: 'staff', actor_name: 'E2E Pool Staff', action: 'visit.guest_created' })).toEqual({
      name: 'E2E Pool Staff',
      role: 'Staff',
    });
    expect(auditWho({ actor_role: 'center_admin', actor_name: 'E2E Center Admin', action: 'visit.guest_created' })).toEqual({
      name: 'E2E Center Admin',
      role: 'Center admin',
    });
    // About
    expect(auditAbout({ ...ABOUT_BASE, object_type: 'visit', token_no: 15, visit_kind: 'guest' })).toBe(GUEST_ABOUT_015);
    expect(auditAbout({ ...ABOUT_BASE, object_type: 'visit', token_no: 1234, visit_kind: 'guest' })).toBe(`Guest ${DOT} token 1234`);
    // Reason: none is asked
    expect(maskReasonPhones(null)).toBe(DASH);
    // Details
    expect(auditSummary({ action: 'visit.guest_created', before: null, after: CREATED_AFTER, token_no: 15, visit_kind: 'guest' })).toBe(
      `Token 015 ${DOT} guest ${DOT} no credit used`,
    );
    // fuzzed: extra keys never reach the output
    const fuzzedLabel = auditActionLabel('visit.guest_created', fuzz(CREATED_AFTER));
    const fuzzedDetails = auditSummary({
      action: 'visit.guest_created', before: fuzz(null), after: fuzz(CREATED_AFTER), token_no: 15, visit_kind: 'guest',
    });
    expect(fuzzedLabel).toBe('Guest visit added');
    expect(fuzzedDetails).toBe(`Token 015 ${DOT} guest ${DOT} no credit used`);
    assertClean(fuzzedLabel, 'visit.guest_created label');
    assertClean(fuzzedDetails, 'visit.guest_created details');
  });

  it('guest order.advanced About', async () => {
    const { auditActionLabel, auditSummary, auditAbout } = await loadGuest();
    expect(auditAbout({ ...ABOUT_BASE, object_type: 'order', token_no: 15, visit_kind: 'guest' })).toBe(GUEST_ABOUT_015);
    // Action and Details as 07-A (no guest part on order rows)
    const preparing = { state: 'preparing', kind: 'tea', visit_id: UUID_A, token_no: 15, shake_unlocked: false, visit_completed: false };
    expect(auditActionLabel('order.advanced', preparing)).toBe('Started preparing');
    expect(auditSummary({ action: 'order.advanced', before: { state: 'queued' }, after: preparing, token_no: 15, visit_kind: 'guest' })).toBe(
      `Tea ${DOT} token 015 ${DOT} In queue ${ARROW} Preparing`,
    );
    const done = { state: 'completed', kind: 'tea', visit_id: UUID_A, token_no: 15, shake_unlocked: true, visit_completed: false };
    expect(auditActionLabel('order.advanced', done)).toBe('Tea done');
    const guestDone = auditSummary({ action: 'order.advanced', before: { state: 'served' }, after: done, token_no: 15, visit_kind: 'guest' });
    const memberDone = auditSummary({ action: 'order.advanced', before: { state: 'served' }, after: done, token_no: 15, visit_kind: 'member' });
    expect(guestDone).toBe(memberDone);
    expect(guestDone.startsWith(`Tea ${DOT} token 015 ${DOT} `), guestDone).toBe(true);
    expect(guestDone.endsWith(` ${DOT} shake unlocked`), guestDone).toBe(true);
  });

  it('guest visit.cancelled About and Details', async () => {
    const { auditActionLabel, auditSummary, auditAbout } = await loadGuest();
    const after = {
      status: 'cancelled', end_reason: 'staff_cancelled', tea_state: 'cancelled', shake_state: 'cancelled', token_no: 15,
      service_day: '2026-12-15', refund_entry_id: null,
    };
    const before = { status: 'active', tea_state: 'queued', shake_state: 'locked' };
    expect(auditActionLabel('visit.cancelled', after)).toBe('Visit cancelled');
    expect(auditAbout({ ...ABOUT_BASE, object_type: 'visit', token_no: 15, visit_kind: 'guest' })).toBe(GUEST_ABOUT_015);
    const details = auditSummary({ action: 'visit.cancelled', before, after, token_no: 15, visit_kind: 'guest' });
    expect(details).toBe(`Token 015 ${DOT} guest`);
    // never "no refund": there was no choice to refund
    expect(details).not.toMatch(/refund/i);
  });

  it('guest visit.day_closed Details', async () => {
    const { auditActionLabel, auditSummary, auditAbout, auditWho } = await loadGuest();
    const after = {
      status: 'cancelled', end_reason: 'day_closed', tea_state: 'cancelled', shake_state: 'cancelled', token_no: 15,
      service_day: '2026-12-14', source: 'job',
    };
    const before = { status: 'active', tea_state: 'queued', shake_state: 'locked' };
    expect(auditActionLabel('visit.day_closed', after)).toBe('Visit ended at day close');
    expect(auditWho({ actor_role: 'system', actor_name: null, action: 'visit.day_closed' })).toEqual({ name: 'System', role: 'Automatic' });
    expect(auditAbout({ ...ABOUT_BASE, object_type: 'visit', token_no: 15, visit_kind: 'guest' })).toBe(GUEST_ABOUT_015);
    const details = auditSummary({ action: 'visit.day_closed', before, after, token_no: 15, visit_kind: 'guest' });
    expect(details).toBe(`Token 015 ${DOT} guest ${DOT} not served`);
    expect(details).not.toMatch(/refund/i);
  });

  it('guest rows never print tea_code/shake_code/temperature_code', async () => {
    const { auditActionLabel, auditSummary, auditAbout } = await loadGuest();
    const rows: Array<{ action: string; object_type: string; before: Record<string, unknown> | null; after: Record<string, unknown> }> = [
      { action: 'visit.guest_created', object_type: 'visit', before: null, after: CREATED_AFTER },
      {
        action: 'visit.guest_created', object_type: 'visit', before: null,
        after: { ...CREATED_AFTER, tea_code: null, surprise: true },
      },
      {
        action: 'order.advanced', object_type: 'order', before: { state: 'queued' },
        after: { state: 'preparing', kind: 'tea', visit_id: UUID_A, token_no: 15, shake_unlocked: false, visit_completed: false, ...GUEST_CODES },
      },
      {
        action: 'visit.cancelled', object_type: 'visit', before: { status: 'active' },
        after: { status: 'cancelled', end_reason: 'staff_cancelled', token_no: 15, refund_entry_id: null, ...GUEST_CODES },
      },
      {
        action: 'visit.day_closed', object_type: 'visit', before: { status: 'active' },
        after: { status: 'cancelled', end_reason: 'day_closed', token_no: 15, source: 'job', ...GUEST_CODES },
      },
    ];
    for (const r of rows) {
      const out = [
        auditActionLabel(r.action, r.after),
        auditAbout({ ...ABOUT_BASE, object_type: r.object_type, token_no: 15, visit_kind: 'guest' }),
        auditSummary({ action: r.action, before: r.before, after: r.after, token_no: 15, visit_kind: 'guest' }),
      ].join(' | ');
      for (const banned of ['ginger', 'warm', 'vanilla', 'tea_code', 'shake_code', 'temperature_code', 'surprise', 'Surprise']) {
        expect(out.includes(banned), `${r.action}: output contains ${banned} (${out})`).toBe(false);
      }
      expect(out, r.action).toContain(GUEST_ABOUT_015);
    }
  });

  it('member rows with visit_kind member or null keep the 07-A About and Details', async () => {
    const { auditSummary, auditAbout } = await loadGuest();
    for (const visit_kind of ['member', null] as const) {
      expect(auditAbout({ ...ABOUT_BASE, object_type: 'visit', subject_name: NAME_AT_CENTER, token_no: 12, visit_kind })).toBe(
        `${NAME_AT_CENTER} ${DOT} token 012`,
      );
      expect(auditAbout({ ...ABOUT_BASE, object_type: 'visit', subject_name: null, token_no: 12, visit_kind })).toBe(DASH);
      for (const s of SHAPES.filter((x) => x.action.startsWith('visit.') || x.action.startsWith('order.'))) {
        expect(auditSummary({ action: s.action, before: s.before, after: s.after, token_no: s.token_no, visit_kind }), `${s.label} (${String(visit_kind)})`).toBe(
          s.details,
        );
      }
    }
  });
});

// 12 S5 (batch W-LIB; plan S5; spec API §5, Test strategy §6, AC-20 vt half; ux.md §5 / §6 L-1..L-4). The four audit
// actions written by 12-M1 (supabase/migrations/20261223000001_platform_admins.sql, the shapes below copied from its
// inserts): labels exact; Details read only the allow-listed keys `after.existing_account`, `after.must_change_pin`,
// `before.locked` (so the same row stripped to those keys gives the same Details), never fall through to the raw action
// code, and stay clean under the fuzz; category through the view expression = `role` → "Staff and accounts".
// The 07 fixture and its length check (l.410) are unchanged: these rows are an addition. Red at the test commit:
// labels fall back to "Other change" and Details to the action code.
describe('12 platform admin audit rows (ux §5, L-1..L-4)', () => {
  const PA_USER = UUID_A;
  const PA_SHAPES: Array<{
    action: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    label: string;
  }> = [
    {
      action: 'account.platform_admin_created',
      before: null,
      after: { user_id: PA_USER, role: 'platform_admin', center_id: null, must_change_pin: true },
      label: 'Platform admin added (new account)',
    },
    {
      action: 'role.platform_admin_added',
      before: null,
      after: { user_id: PA_USER, role: 'platform_admin', center_id: null, existing_account: true },
      label: 'Platform admin added (existing account)',
    },
    {
      action: 'role.platform_admin_removed',
      before: { user_id: PA_USER, role: 'platform_admin', center_id: null, revoked: false },
      after: { revoked: true },
      label: 'Platform admin removed',
    },
    {
      action: 'account.platform_admin_pin_reset',
      before: { must_change_pin: false, locked: true },
      after: { must_change_pin: true, locked: false },
      label: 'Platform admin PIN reset',
    },
    {
      action: 'account.platform_admin_pin_reset',
      before: { must_change_pin: true, locked: false },
      after: { must_change_pin: true, locked: false },
      label: 'Platform admin PIN reset',
    },
  ];

  const ALLOWED_AFTER = ['existing_account', 'must_change_pin'];
  const ALLOWED_BEFORE = ['locked'];
  function only(o: Record<string, unknown> | null, keys: string[]): Record<string, unknown> | null {
    if (o === null) return null;
    return Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
  }

  for (const s of PA_SHAPES) {
    const tag = `${s.action} (before ${JSON.stringify(s.before)})`;

    it(`${tag}: label "${s.label}"`, async () => {
      const { auditActionLabel } = await load();
      expect(auditActionLabel(s.action, s.after)).toBe(s.label);
      expect(auditActionLabel(s.action, fuzz(s.after))).toBe(s.label);
    });

    it(`${tag}: Details has its own case (never the raw action code) and reads only the allow-listed keys`, async () => {
      const { auditSummary } = await load();
      const full = auditSummary({ action: s.action, before: s.before, after: s.after, token_no: null });
      expect(full).not.toBe(s.action);
      expect(full).not.toContain(s.action);
      const stripped = auditSummary({
        action: s.action,
        before: only(s.before, ALLOWED_BEFORE),
        after: only(s.after, ALLOWED_AFTER),
        token_no: null,
      });
      expect(full, 'same Details from the allow-listed keys alone').toBe(stripped);
      const swapped = auditSummary({
        action: s.action,
        before: s.before === null ? null : { ...s.before, user_id: UUID_C, role: 'staff', center_id: UUID_B, revoked: true },
        after: s.after === null ? null : { ...s.after, user_id: UUID_C, role: 'center_admin', center_id: UUID_B, revoked: false },
        token_no: 12,
      });
      expect(swapped, 'other keys and token_no do not change Details').toBe(full);
    });

    it(`${tag}: label and Details clean under the fuzz (no phone, name, id, key name or JSON)`, async () => {
      const { auditActionLabel, auditSummary } = await load();
      const label = auditActionLabel(s.action, fuzz(s.after));
      const details = auditSummary({ action: s.action, before: fuzz(s.before), after: fuzz(s.after), token_no: null });
      expect(details).toBe(auditSummary({ action: s.action, before: s.before, after: s.after, token_no: null }));
      assertClean(label, `${s.action} label`);
      assertClean(details, `${s.action} details`);
      for (const banned of [PA_USER, UUID_B, UUID_C, 'platform_admin', 'existing_account', 'must_change_pin', 'locked', 'revoked']) {
        expect(details.includes(banned), `${s.action} details contains ${banned}`).toBe(false);
      }
    });
  }

  it('all four actions: category "role" through the view expression → "Staff and accounts"', async () => {
    const { auditCategoryLabel } = await load();
    for (const action of [
      'role.platform_admin_added',
      'account.platform_admin_created',
      'role.platform_admin_removed',
      'account.platform_admin_pin_reset',
    ]) {
      expect(sqlCategory(action), action).toBe('role');
      expect(auditCategoryLabel(sqlCategory(action)), action).toBe('Staff and accounts');
    }
  });

  it('look-alike action codes still fall back to "Other change" (exact match only)', async () => {
    const { auditActionLabel } = await load();
    for (const action of ['role.platform_admin_add', 'account.platform_admin_pin_resets', 'Role.platform_admin_removed']) {
      expect(auditActionLabel(action, null), action).toBe('Other change');
    }
  });
});

// 11 A6 (E-14, T-13; spec API → Console "Audit copy" and the 11-A compatibility strings row "console audit"; C-3):
// `order.advanced` to ready → "Marked ready", details "{Tea|Shake} · token {t} · Preparing → Ready" (the 05 pattern:
// state words are the staff pill words, `ready` = "Ready"); `order.taken_over` (category visit by the view's `order.`
// rule) → "Took over", details "{Tea|Shake} · token {t} · {state word}". The after shapes are the ones 11-M2 writes:
// order.advanced after {state, kind, visit_id, token_no, owner_id, shake_unlocked, visit_completed}; order.taken_over
// before {owner_id, state}, after {owner_id, state, kind, visit_id, token_no}. Additive (#10): the A1 fixture and the
// `toHaveLength(23)` case stay untouched. Owner ids never reach the output.
// Red before 11-A6 (CI unit): "Other change" / "—" from the 10 copy (no `ready` word, no `order.taken_over` label).
describe('11 A6 order rows: Marked ready, Took over', () => {
  const READY_AFTER = { state: 'ready', kind: 'tea', visit_id: UUID_A, token_no: 12, owner_id: UUID_B, shake_unlocked: false, visit_completed: false };
  const TAKEN_BEFORE = { owner_id: UUID_B, state: 'preparing' };
  const TAKEN_AFTER = { owner_id: UUID_C, state: 'preparing', kind: 'tea', visit_id: UUID_A, token_no: 12 };

  it('order.advanced to ready → "Marked ready", Details "Tea · token 012 · Preparing → Ready"', async () => {
    const { auditActionLabel, auditSummary } = await load();
    expect(auditActionLabel('order.advanced', READY_AFTER)).toBe('Marked ready');
    expect(auditSummary({ action: 'order.advanced', before: { state: 'preparing' }, after: READY_AFTER, token_no: 12 })).toBe(
      `Tea ${DOT} token 012 ${DOT} Preparing ${ARROW} Ready`,
    );
    const shake = { ...READY_AFTER, kind: 'shake' };
    expect(auditActionLabel('order.advanced', shake)).toBe('Marked ready');
    expect(auditSummary({ action: 'order.advanced', before: { state: 'preparing' }, after: shake, token_no: 1234 })).toBe(
      `Shake ${DOT} token 1234 ${DOT} Preparing ${ARROW} Ready`,
    );
  });

  it('order.advanced ready → served keeps "Marked served", Details "… · Ready → Served"', async () => {
    const { auditActionLabel, auditSummary } = await load();
    const served = { ...READY_AFTER, state: 'served' };
    expect(auditActionLabel('order.advanced', served)).toBe('Marked served');
    expect(auditSummary({ action: 'order.advanced', before: { state: 'ready' }, after: served, token_no: 12 })).toBe(
      `Tea ${DOT} token 012 ${DOT} Ready ${ARROW} Served`,
    );
  });

  it('order.taken_over → "Took over", category "Queue and visits", Details "Tea · token 012 · Preparing" / "… · Ready"', async () => {
    const { auditActionLabel, auditCategoryLabel, auditSummary, auditWho } = await load();
    expect(auditActionLabel('order.taken_over', TAKEN_AFTER)).toBe('Took over');
    expect(auditActionLabel('order.taken_over', null)).toBe('Took over');
    expect(sqlCategory('order.taken_over')).toBe('visit');
    expect(auditCategoryLabel(sqlCategory('order.taken_over'))).toBe('Queue and visits');
    expect(auditSummary({ action: 'order.taken_over', before: TAKEN_BEFORE, after: TAKEN_AFTER, token_no: 12 })).toBe(
      `Tea ${DOT} token 012 ${DOT} Preparing`,
    );
    const ready = { ...TAKEN_AFTER, state: 'ready', kind: 'shake' };
    expect(auditSummary({ action: 'order.taken_over', before: { ...TAKEN_BEFORE, state: 'ready' }, after: ready, token_no: 7 })).toBe(
      `Shake ${DOT} token 007 ${DOT} Ready`,
    );
    expect(auditWho({ actor_role: 'staff', actor_name: 'E2E Pool Staff', action: 'order.taken_over' })).toEqual({
      name: 'E2E Pool Staff',
      role: 'Staff',
    });
    expect(auditWho({ actor_role: 'center_admin', actor_name: 'E2E Center Admin', action: 'order.taken_over' })).toEqual({
      name: 'E2E Center Admin',
      role: 'Center admin',
    });
  });

  it('order.taken_over with its allow-listed keys missing → "—"', async () => {
    const { auditSummary } = await load();
    expect(auditSummary({ action: 'order.taken_over', before: null, after: null, token_no: null })).toBe(DASH);
    expect(auditSummary({ action: 'order.taken_over', before: TAKEN_BEFORE, after: { owner_id: UUID_C }, token_no: 12 })).toBe(DASH);
  });

  it('fuzzed: owner ids and injected person keys never reach the label or Details', async () => {
    const { auditActionLabel, auditSummary } = await load();
    const rows: Array<{ action: string; before: Record<string, unknown> | null; after: Record<string, unknown>; want: string; label: string }> = [
      { action: 'order.advanced', before: { state: 'preparing' }, after: READY_AFTER, label: 'Marked ready', want: `Tea ${DOT} token 012 ${DOT} Preparing ${ARROW} Ready` },
      { action: 'order.taken_over', before: TAKEN_BEFORE, after: TAKEN_AFTER, label: 'Took over', want: `Tea ${DOT} token 012 ${DOT} Preparing` },
    ];
    for (const r of rows) {
      const label = auditActionLabel(r.action, fuzz(r.after));
      const details = auditSummary({ action: r.action, before: fuzz(r.before), after: fuzz(r.after), token_no: 12 });
      expect(label).toBe(r.label);
      expect(details).toBe(r.want);
      for (const out of [label, details]) {
        assertClean(out, r.action);
        for (const id of [UUID_A, UUID_B, UUID_C, 'owner_id']) expect(out.includes(id), `${r.action}: ${id} in ${out}`).toBe(false);
      }
    }
  });
});

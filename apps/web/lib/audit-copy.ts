// 07-A audit log copy (spec UX §2b–§2d; API "Audit read" → "Reason masking", A-R4). Pure; the audit page is the only
// consumer. Details are built only from allow-listed keys of before/after; no id, phone, name or raw JSON leaves here.
import { formatCreditChange, formatToken, ledgerEntryLabel, maskPhoneIN, type LedgerEntryType } from '@wp/domain';

/** One row of `console_audit_events` as the page selects it (spec API "Audit read"). */
export type AuditRow = {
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
  /** 07-B (D-65): `member` | `guest` for visit/order rows, else null; optional so 07-A shaped rows still type. */
  visit_kind?: 'member' | 'guest' | null;
};

const DOT = ' · ';
const ARROW = ' → ';
const DASH = '—';
const OTHER_CHANGE = 'Other change';

const ACTION_LABELS: Record<string, string> = {
  'center.created': 'Center created',
  'center.deactivated': 'Center deactivated',
  'center.reactivated': 'Center reactivated',
  'platform.settings_changed': 'Platform settings changed',
  'role.assigned': 'Role given',
  'role.removed': 'Role removed',
  'account.created': 'Account created',
  'account.pin_reset': 'PIN reset',
  'account.pin_changed': 'PIN changed',
  'member.created': 'Member added (new account)',
  'member.attached': 'Member added (existing account)',
  'member.renamed': 'Member name changed',
  'member.paused': 'Membership paused',
  'member.resumed': 'Membership resumed',
  'credit.granted': 'Subscription recorded',
  'credit.opening_balance': 'Opening balance added',
  'credit.voided': 'Entry voided',
  'credit.refunded': 'Credit refunded',
  'credit.adjusted': 'Credits adjusted',
  'visit.checked_in': 'Checked in',
  'visit.cancelled': 'Visit cancelled',
  'visit.day_closed': 'Visit ended at day close',
  'visit.guest_created': 'Guest visit added',
  'order.taken_over': 'Took over',
  'menu.item_added': 'Menu item added',
  'menu.item_renamed': 'Menu item renamed',
  'menu.reordered': 'Menu order changed',
  'menu.item_deactivated': 'Menu item deactivated',
  'menu.item_reactivated': 'Menu item reactivated',
  // 12 (ux §5 L-1..L-4)
  'account.platform_admin_created': 'Platform admin added (new account)',
  'role.platform_admin_added': 'Platform admin added (existing account)',
  'role.platform_admin_removed': 'Platform admin removed',
  'account.platform_admin_pin_reset': 'Platform admin PIN reset',
};

const CATEGORY_LABELS: Record<string, string> = {
  credit: 'Credits',
  member: 'Members',
  role: 'Staff and accounts',
  visit: 'Queue and visits',
  center: 'Centers and settings',
  menu: 'Menu',
};

const ROLE_WORDS: Record<string, string> = {
  staff: 'Staff',
  center_admin: 'Center admin',
  platform_admin: 'Platform admin',
};

const KIND_WORDS: Record<string, string> = { tea: 'Tea', shake: 'Shake' };

/** Staff pill words (05 §0 2), plus plain words for the states the staff queue does not show. */
const STATE_WORDS: Record<string, string> = {
  locked: 'Waiting for tea',
  queued: 'In queue',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  completed: 'Done',
  cancelled: 'Cancelled',
};

const STATUS_WORDS: Record<string, string> = { active: 'Active', paused: 'Paused' };

/** 08-B menu kind words in Details (ux-08b §6). */
const MENU_KIND_WORDS: Record<string, string> = {
  tea_flavor: 'Tea flavor',
  tea_temperature: 'Tea temperature',
  shake: 'Shake',
  shake_ice: 'Shake ice',
};

const MENU_ABOUT = 'Drinks menu';

function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function own<T>(map: Record<string, T>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function int(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

function tokenText(v: unknown): string | undefined {
  const n = int(v);
  if (n === undefined) return undefined;
  try {
    return formatToken(n);
  } catch {
    return undefined;
  }
}

function credits(n: number): string {
  return `${formatCreditChange(n)} ${Math.abs(n) === 1 ? 'credit' : 'credits'}`;
}

function balanceAfter(after: Record<string, unknown>): string | undefined {
  const b = int(after.balance_after);
  return b === undefined ? undefined : `balance after ${b}`;
}

function seconds(n: number): string {
  return `${n} s`;
}

function join(parts: Array<string | undefined>): string {
  const kept = parts.filter((p): p is string => typeof p === 'string' && p.length > 0);
  return kept.length > 0 ? kept.join(DOT) : DASH;
}

/** "Action (shown)" (UX §2c); `order.advanced` is named by `after.state`; unknown → "Other change". */
export function auditActionLabel(action: string, after: unknown): string {
  if (action === 'order.advanced') {
    const a = obj(after);
    if (a.state === 'preparing') return 'Started preparing';
    if (a.state === 'ready') return 'Marked ready';
    if (a.state === 'served') return 'Marked served';
    if (a.state === 'completed' && a.kind === 'tea') return 'Tea done';
    return OTHER_CHANGE;
  }
  return own(ACTION_LABELS, action) ?? OTHER_CHANGE;
}

/** Category filter word (UX §2a). */
export function auditCategoryLabel(category: string): string {
  return own(CATEGORY_LABELS, category) ?? OTHER_CHANGE;
}

function statusChange(before: Record<string, unknown>, after: Record<string, unknown>): string | undefined {
  const b = own(STATUS_WORDS, before.status);
  const a = own(STATUS_WORDS, after.status);
  return b && a ? `${b}${ARROW}${a}` : undefined;
}

function activeChange(before: Record<string, unknown>, after: Record<string, unknown>): string | undefined {
  if (typeof before.is_active !== 'boolean' || typeof after.is_active !== 'boolean') return undefined;
  const word = (v: boolean) => (v ? 'Active' : 'Inactive');
  return `${word(before.is_active)}${ARROW}${word(after.is_active)}`;
}

/** A label from an allow-listed key, phone-like digits masked (A-R4); anything but a string → undefined. */
function menuLabel(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? maskReasonPhones(v) : undefined;
}

/** The active items of one side of a `menu.reordered` row, in order; a malformed side → undefined. */
function activeItems(side: Record<string, unknown>): Array<{ id: string; label: string }> | undefined {
  const { item_ids: ids, labels, active } = side;
  if (!Array.isArray(ids) || !Array.isArray(labels) || !Array.isArray(active)) return undefined;
  if (ids.length !== labels.length || ids.length !== active.length) return undefined;
  const out: Array<{ id: string; label: string }> = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const label = labels[i];
    const isActive = active[i];
    if (typeof id !== 'string' || typeof label !== 'string' || typeof isActive !== 'boolean') return undefined;
    if (isActive) out.push({ id, label });
  }
  return out;
}

/**
 * Reorder Details (spec API §6): one adjacent swap among the active items → the item that moved up, "{label} · position
 * a → b" (1-based); any other shape → "New order: " + the active labels of `after`.
 */
function reorderChange(before: Record<string, unknown>, after: Record<string, unknown>): string | undefined {
  const next = activeItems(after);
  if (!next || next.length === 0) return undefined;
  const prev = activeItems(before);
  if (prev && prev.length === next.length) {
    const rankBefore = new Map(prev.map((item, i) => [item.id, i]));
    const moved = next
      .map((item, i) => ({ item, from: rankBefore.get(item.id), to: i }))
      .filter((m) => m.from !== m.to);
    const [a, b] = moved;
    if (
      moved.length === 2 &&
      a &&
      b &&
      a.from !== undefined &&
      b.from !== undefined &&
      a.from === b.to &&
      b.from === a.to &&
      Math.abs(a.to - b.to) === 1
    ) {
      const up = a.to < a.from ? a : b;
      const label = menuLabel(up.item.label);
      if (label && up.from !== undefined) return `${label}${DOT}position ${up.from + 1}${ARROW}${up.to + 1}`;
    }
  }
  const labels = next.map((item) => menuLabel(item.label)).filter((l): l is string => l !== undefined);
  return labels.length > 0 ? `New order: ${labels.join(', ')}` : undefined;
}

const SETTINGS: Array<{ key: string; label: string; toSeconds: (n: number) => number }> = [
  { key: 'staff_poll_interval_ms', label: 'Staff refresh', toSeconds: (n) => n / 1000 },
  { key: 'tv_poll_interval_ms', label: 'TV refresh', toSeconds: (n) => n / 1000 },
  { key: 'tv_served_linger_s', label: 'TV keeps served orders', toSeconds: (n) => n },
];

/** "Details" (UX §2c; guest rows UX §B8.1, never drink codes) from allow-listed keys only; unknown action → the action code; nothing usable → "—". */
export function auditSummary(row: Pick<AuditRow, 'action' | 'before' | 'after' | 'token_no' | 'visit_kind'>): string {
  const guest = row.visit_kind === 'guest';
  const before = obj(row.before);
  const after = obj(row.after);
  const token = tokenText(row.token_no) ?? tokenText(after.token_no);
  const qty = int(after.quantity);
  switch (row.action) {
    case 'center.created':
      return join([typeof after.timezone === 'string' ? `Timezone ${after.timezone}` : undefined]);
    case 'center.deactivated':
    case 'center.reactivated':
      return join([activeChange(before, after)]);
    case 'platform.settings_changed':
      return join(
        SETTINGS.map(({ key, label, toSeconds }) => {
          const b = int(before[key]);
          const a = int(after[key]);
          if (b === undefined || a === undefined || a === b) return undefined;
          return `${label} ${seconds(toSeconds(b))}${ARROW}${seconds(toSeconds(a))}`;
        }),
      );
    case 'role.assigned': {
      const role = own(ROLE_WORDS, after.role);
      return join([role ? `${role}${after.existing_account === true ? `${DOT}existing account` : ''}` : undefined]);
    }
    case 'role.removed': {
      const role = own(ROLE_WORDS, before.role);
      return join([role ? `${role} removed` : undefined]);
    }
    case 'account.created':
      return join([own(ROLE_WORDS, after.role), after.must_change_pin === true ? 'must set own PIN' : undefined]);
    case 'account.pin_reset':
      return join([
        after.must_change_pin === true ? 'Temporary PIN set' : undefined,
        after.must_change_pin === true && before.locked === true ? 'lock cleared' : undefined,
      ]);
    // 12 platform admin rows: read only after.existing_account, after.must_change_pin and before.locked (spec API §5).
    case 'account.platform_admin_created':
      return join([ROLE_WORDS.platform_admin, after.must_change_pin === true ? 'must set own PIN' : undefined]);
    case 'role.platform_admin_added':
      return join([ROLE_WORDS.platform_admin, after.existing_account === true ? 'existing account' : undefined]);
    case 'role.platform_admin_removed':
      return join([`${ROLE_WORDS.platform_admin} removed`]);
    case 'account.platform_admin_pin_reset':
      return join([
        after.must_change_pin === true ? 'Temporary PIN set' : undefined,
        after.must_change_pin === true && before.locked === true ? 'lock cleared' : undefined,
      ]);
    case 'account.pin_changed':
      return join([after.must_change_pin === false ? 'Own PIN set' : undefined]);
    case 'member.created':
    case 'member.attached': {
      const v = after.notice_version;
      const notice =
        after.consent_confirmed === true && (typeof v === 'string' || typeof v === 'number')
          ? `Privacy notice v${String(v)} confirmed`
          : undefined;
      return join([notice, row.action === 'member.created' && after.must_change_pin === true ? 'must set own PIN' : undefined]);
    }
    case 'member.renamed':
      return join([
        Array.isArray(after.changed) && after.changed.includes('display_name') ? 'Display name changed' : undefined,
      ]);
    case 'member.paused':
    case 'member.resumed':
      return join([statusChange(before, after)]);
    case 'credit.granted':
      return join([
        qty !== undefined ? credits(qty) : undefined,
        typeof after.order_ref === 'string' ? `order ${after.order_ref}` : undefined,
        balanceAfter(after),
      ]);
    case 'credit.opening_balance':
      return join([qty !== undefined ? credits(qty) : undefined, balanceAfter(after)]);
    case 'credit.voided': {
      const label =
        after.entry_type === 'grant_void' || after.entry_type === 'opening_balance_void'
          ? ledgerEntryLabel(after.entry_type as LedgerEntryType, 'console')
          : undefined;
      return join([label, qty !== undefined ? credits(qty) : undefined]);
    }
    case 'credit.refunded':
    case 'credit.adjusted':
      return join([
        qty !== undefined ? credits(qty) : undefined,
        token ? `token ${token}` : undefined,
        balanceAfter(after),
      ]);
    case 'visit.checked_in':
      return token ? join([`Token ${token}`, '1 credit used']) : DASH;
    case 'visit.guest_created':
      return token ? join([`Token ${token}`, 'guest', 'no credit used']) : DASH;
    case 'visit.cancelled': {
      if (!token) return DASH;
      // A guest visit is never refundable (D-55 amended): no refund part, which would imply a choice (UX §B8.1).
      if (guest) return join([`Token ${token}`, 'guest']);
      const refunded = typeof after.refund_entry_id === 'string' && after.refund_entry_id.length > 0;
      return join([`Token ${token}`, refunded ? 'credit refunded' : 'no refund']);
    }
    case 'visit.day_closed':
      if (!token) return DASH;
      return guest ? join([`Token ${token}`, 'guest', 'not served']) : join([`Token ${token}`, 'not served', 'no refund']);
    case 'order.advanced': {
      const kind = own(KIND_WORDS, after.kind);
      const from = own(STATE_WORDS, before.state);
      const to = own(STATE_WORDS, after.state);
      if (!kind || !token || !from || !to) return DASH;
      return join([
        kind,
        `token ${token}`,
        `${from}${ARROW}${to}`,
        after.shake_unlocked === true ? 'shake unlocked' : undefined,
        after.visit_completed === true ? 'visit complete' : undefined,
      ]);
    }
    case 'order.taken_over': {
      // 11 (C-3): "{Tea|Shake} · token {t} · {state}"; the owner ids never leave here.
      const kind = own(KIND_WORDS, after.kind);
      const state = own(STATE_WORDS, after.state);
      if (!kind || !token || !state) return DASH;
      return join([kind, `token ${token}`, state]);
    }
    case 'menu.item_added':
      return join([own(MENU_KIND_WORDS, after.kind), menuLabel(after.label)]);
    case 'menu.item_renamed': {
      const from = menuLabel(before.label);
      const to = menuLabel(after.label);
      return join([own(MENU_KIND_WORDS, after.kind), from && to ? `${from}${ARROW}${to}` : undefined]);
    }
    case 'menu.item_deactivated':
    case 'menu.item_reactivated':
      return join([own(MENU_KIND_WORDS, after.kind), menuLabel(after.label), activeChange(before, after)]);
    case 'menu.reordered':
      return join([own(MENU_KIND_WORDS, after.kind) ?? own(MENU_KIND_WORDS, before.kind), reorderChange(before, after)]);
    default:
      return row.action;
  }
}

/** "Who" cell (UX §2b): actor name (or the role word) and the role line. */
export function auditWho(row: Pick<AuditRow, 'actor_role' | 'actor_name' | 'action'>): { name: string; role: string } {
  if (row.actor_role === 'system') return { name: 'System', role: 'Automatic' };
  if (row.actor_role === 'self') {
    const name = row.action === 'account.pin_changed' ? 'Account holder' : 'Member';
    return { name, role: name };
  }
  const role = own(ROLE_WORDS, row.actor_role) ?? DASH;
  const name = row.actor_name && row.actor_name.trim().length > 0 ? row.actor_name : role;
  return { name, role };
}

/** "About" cell (UX §2d; guest visit/order rows: UX §B8.1; every `menu.*` row: "Drinks menu", ux-08b §6, R-B8). */
export function auditAbout(
  row: Pick<AuditRow, 'action' | 'object_type' | 'subject_name' | 'token_no' | 'center_name' | 'visit_kind'>,
): string {
  // Guarded: older callers may pass a row without `action` (R-B8).
  if (typeof row.action === 'string' && row.action.startsWith('menu.')) return MENU_ABOUT;
  switch (row.object_type) {
    case 'membership':
    case 'ledger_entry':
      return row.subject_name ?? DASH;
    case 'visit':
    case 'order': {
      if (row.visit_kind === 'guest') {
        const token = tokenText(row.token_no);
        return token ? `Guest${DOT}token ${token}` : 'Guest';
      }
      if (!row.subject_name) return DASH;
      const token = tokenText(row.token_no);
      return token ? `${row.subject_name}${DOT}token ${token}` : row.subject_name;
    }
    case 'account':
    case 'role_assignment':
      return row.subject_name ?? 'A person';
    case 'center':
      return row.center_name ?? DASH;
    case 'platform_settings':
      return 'Platform settings';
    default:
      return DASH;
  }
}

const PHONE_LIKE = /\+?\d(?:[ .-]?\d){9,}/g;

/** Masks phone-like digit runs in a free-text reason (A-R4): Indian mobiles → `+91 •••••• 1234`, others → `•••`. */
export function maskReasonPhones(reason: string | null): string {
  if (reason === null) return DASH;
  return reason.replace(PHONE_LIKE, (match) => {
    const d = match.replace(/\D/g, '');
    const m = /^(?:0|91|091)?([6-9]\d{9})$/.exec(d);
    return m ? maskPhoneIN(`+91${m[1]}`) : '•••';
  });
}

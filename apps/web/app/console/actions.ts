'use server';
import { redirect } from 'next/navigation';
import {
  MENU_ITEM_KINDS,
  isValidPin,
  isValidQuantity,
  normalizeOrderId,
  normalizePhoneIN,
  type ErrorCode,
  type MenuItemKind,
  type StaffRole,
} from '@wp/domain';
import { ConsoleUnavailableError, requireConsoleAccess, type Admitted } from '@/lib/access';
import { isValidAdjustment } from '@/lib/adjustment';
import { MENU_ITEMS_MAX, MENU_LOCAL_CODES, normalizeMenuLabel, type MenuLocalCode } from '@/lib/menu';
import { PLATFORM_ADMIN_LOCAL_CODES, type PlatformAdminLocalCode } from '@/lib/platform-admins';
import { loadPlatformSettings, settingsError, type PlatformSettings } from '@/lib/platform-settings';
import { consoleAdmin, supabaseServer, type ConsoleAction } from '@/lib/supabase-server';

// Console writes (spec API → Web server actions; D-22, A-35/A-36). Each action re-checks admission first, then calls
// console-admin server-to-server with the user's own access token; the SQL function re-checks authZ. The idempotency
// key comes from the dialog (one per open, reused on retry). Nothing here logs its input: it may hold a temporary PIN
// and a phone number, and no PIN is ever returned to the browser.

/** Failure extras (03): `membershipId` (already_member), `orderId` (order_id_taken), `balance` (would_go_negative). */
export type ActionFailure = {
  ok: false;
  code: ErrorCode;
  currentRole?: StaffRole;
  membershipId?: string;
  orderId?: string;
  balance?: number;
};
export type ActionResult<T extends object = object> = ({ ok: true } & T) | ActionFailure;
/** 08-B menu actions only: a failure may also carry a web-local menu code (`last_active_item`, `menu_full`; Q-1 (a)).
 * Kept apart from `ActionFailure` so the existing actions and their dialogs keep `ErrorCode`. */
export type MenuActionFailure = Omit<ActionFailure, 'code'> & { code: ErrorCode | MenuLocalCode };
export type MenuActionResult<T extends object = object> = ({ ok: true } & T) | MenuActionFailure;
/** 12 platform admin actions only: a failure may also carry a web-local platform admin code (spec API §1, §2). */
export type PlatformAdminActionFailure = Omit<ActionFailure, 'code'> & { code: ErrorCode | PlatformAdminLocalCode };
export type PlatformAdminActionResult<T extends object = object> = ({ ok: true } & T) | PlatformAdminActionFailure;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Admission; an admission error (A-30) is a transient `error`, never a sign-out. Lost admission redirects. */
async function admit(): Promise<Admitted | ActionFailure> {
  try {
    return await requireConsoleAccess();
  } catch (e) {
    if (e instanceof ConsoleUnavailableError) return { ok: false, code: 'error' };
    throw e;
  }
}
const failed = (x: Admitted | ActionFailure): x is ActionFailure => 'ok' in x;

/** console-admin call; `unauthorized` / `pin_change_required` → the access-changed route (spec UX §2, §10).
 * `ledger.adjust` (07) is not in the shared `ConsoleAction` list (`lib/supabase-server.ts` is outside 07-A A10's
 * files); `consoleAdmin` forwards the action name unchanged. */
type MenuAction = 'menu.add' | 'menu.rename' | 'menu.deactivate' | 'menu.reactivate' | 'menu.reorder';
type PlatformAdminAction = 'platform_admin.add' | 'platform_admin.remove' | 'platform_admin.reset_pin';
type CallOk = { ok: true } & Record<string, unknown>;
const isMenuAction = (a: string): a is MenuAction => a.startsWith('menu.');
const isPlatformAdminAction = (a: string): a is PlatformAdminAction => a.startsWith('platform_admin.');
const isMenuLocalCode = (c: string) => (MENU_LOCAL_CODES as readonly string[]).includes(c);
const isPlatformAdminLocalCode = (c: string) => (PLATFORM_ADMIN_LOCAL_CODES as readonly string[]).includes(c);

// The web-local menu codes (08-B) are answers of `menu.*` only, and the web-local platform admin codes (12, FR-4) of
// `platform_admin.*` only: for every other action such a code is not an answer it can give, so it stays `error`.
async function call(
  action: Exclude<ConsoleAction, MenuAction | PlatformAdminAction> | 'ledger.adjust',
  body: Record<string, unknown>,
): Promise<CallOk | ActionFailure>;
async function call(action: MenuAction, body: Record<string, unknown>): Promise<CallOk | MenuActionFailure>;
async function call(action: PlatformAdminAction, body: Record<string, unknown>): Promise<CallOk | PlatformAdminActionFailure>;
async function call(
  action: ConsoleAction | 'ledger.adjust',
  body: Record<string, unknown>,
): Promise<CallOk | MenuActionFailure | PlatformAdminActionFailure> {
  const r = await consoleAdmin(action as ConsoleAction, body);
  if (r.ok) return r;
  if (r.code === 'unauthorized' || r.code === 'pin_change_required') redirect('/console/access-changed');
  if (isMenuLocalCode(r.code) && !isMenuAction(action)) return { ok: false, code: 'error' };
  if (isPlatformAdminLocalCode(r.code) && !isPlatformAdminAction(action)) return { ok: false, code: 'error' };
  return r as MenuActionFailure | PlatformAdminActionFailure;
}

const validReason = (reason: string) => reason.length >= 3 && reason.length <= 200;

export type CreateCenterInput = { idempotencyKey: string; name: string; slug: string; location: string; timezone: string };

export async function createCenter(input: CreateCenterInput): Promise<ActionResult<{ slug: string }>> {
  const access = await admit();
  if (failed(access)) return access;
  if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  if (!isUuid(input?.idempotencyKey)) return { ok: false, code: 'invalid_request' };
  const location = str(input.location).trim();
  const r = await call('center.create', {
    idempotencyKey: input.idempotencyKey,
    name: str(input.name).trim(),
    slug: str(input.slug).trim(),
    location: location === '' ? null : location,
    timezone: str(input.timezone) || null,
  });
  if (!r.ok) return r;
  return { ok: true, slug: String(r.slug ?? '') };
}

export type CenterActiveInput = { idempotencyKey: string; centerId: string; reason: string };

async function setCenterActive(action: 'center.deactivate' | 'center.reactivate', input: CenterActiveInput): Promise<ActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.centerId)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call(action, { idempotencyKey: input.idempotencyKey, centerId: input.centerId, reason });
  return r.ok ? { ok: true } : r;
}

export async function deactivateCenter(input: CenterActiveInput): Promise<ActionResult> {
  return setCenterActive('center.deactivate', input);
}

export async function reactivateCenter(input: CenterActiveInput): Promise<ActionResult> {
  return setCenterActive('center.reactivate', input);
}

export type AddPersonInput = {
  idempotencyKey: string;
  role: 'staff' | 'center_admin';
  /** The center the dialog was opened for (A-43): required for both roles, validated as a UUID and passed to
   * console-admin unchanged. Never replaced by the server-side active center; the SQL function decides whether the
   * viewer may add people there (forbidden / center_inactive). */
  centerId: string;
  displayName: string;
  phone: string;
  tempPin: string;
};

/** Adds a person (new account with a temporary PIN, or an existing account attached). Never returns the PIN. */
export async function addPerson(input: AddPersonInput): Promise<ActionResult<{ existingAccount: boolean }>> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey)) return { ok: false, code: 'invalid_request' };
  if (input.role === 'center_admin') {
    if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  } else if (input.role !== 'staff') {
    return { ok: false, code: 'invalid_role' };
  }
  if (!isUuid(input.centerId)) return { ok: false, code: 'invalid_request' };
  const phoneIn = str(input.phone);
  const phone = normalizePhoneIN(phoneIn);
  const r = await call('account.create_or_attach', {
    idempotencyKey: input.idempotencyKey,
    centerId: input.centerId,
    role: input.role,
    displayName: str(input.displayName).trim(),
    phone: phone.ok ? phone.e164 : phoneIn,
    tempPin: str(input.tempPin),
  });
  if (!r.ok) return r;
  return { ok: true, existingAccount: r.existingAccount === true };
}

export type RemoveRoleInput = { idempotencyKey: string; assignmentId: string; reason: string };

/** Removes one role assignment (soft revoke, audited). The SQL function decides who may remove it (D-22): a center
 * admin never removes a center admin or their own role, whatever the UI shows. */
export async function removeRole(input: RemoveRoleInput): Promise<ActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.assignmentId)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call('role.remove', { idempotencyKey: input.idempotencyKey, assignmentId: input.assignmentId, reason });
  return r.ok ? { ok: true } : r;
}

export type ResetPinInput = {
  idempotencyKey: string;
  userId: string;
  /** The center the dialog was opened for (the row's center, A-43): required for every viewer role, validated as a
   * UUID and passed to console-admin unchanged. Never replaced by the server-side active center; the SQL function
   * decides whether the viewer may reset there (forbidden). */
  centerId: string;
  tempPin: string;
  reason: string;
};

/** Sets a new temporary PIN (suggested in the browser, owner R4), clears the lockout, signs the person out. Never
 * returns the PIN. */
export async function resetPin(input: ResetPinInput): Promise<ActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.userId) || !isUuid(input.centerId)) {
    return { ok: false, code: 'invalid_request' };
  }
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const tempPin = str(input.tempPin);
  if (!isValidPin(tempPin)) return { ok: false, code: 'weak_pin' };
  const r = await call('account.reset_pin', { idempotencyKey: input.idempotencyKey, centerId: input.centerId, userId: input.userId, tempPin, reason });
  return r.ok ? { ok: true } : r;
}

// ---------- 03 members and credits (spec API → Web server actions; D-30, D-41) ----------
// addMember names its center explicitly (the dialog's center, never the active-center cookie); every other action
// addresses a membership or a ledger entry by id and the SQL function derives the center. Client checks below only
// save a round trip: console-admin and SQL re-check everything.

const num = (r: { [k: string]: unknown }, k: string): number | undefined => (typeof r[k] === 'number' ? (r[k] as number) : undefined);
const id = (r: { [k: string]: unknown }, k: string): string | undefined => (typeof r[k] === 'string' ? (r[k] as string) : undefined);

export type AddMemberInput = {
  idempotencyKey: string;
  /** The center the dialog was opened for (D-30): validated as a UUID and passed unchanged. */
  centerId: string;
  displayName: string;
  phone: string;
  tempPin: string;
  /** The admin confirmed the privacy notice was given (O-7, D-42); only the literal `true` is accepted. */
  consent: boolean;
};

/** Creates a member (new account with a temporary PIN) or attaches an existing account. Never returns the PIN. */
export async function addMember(input: AddMemberInput): Promise<ActionResult<{ existingAccount: boolean; membershipId?: string }>> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.centerId)) return { ok: false, code: 'invalid_request' };
  if (input.consent !== true) return { ok: false, code: 'consent_required' };
  const phoneIn = str(input.phone);
  const phone = normalizePhoneIN(phoneIn);
  const r = await call('member.create_or_attach', {
    idempotencyKey: input.idempotencyKey,
    centerId: input.centerId,
    displayName: str(input.displayName).trim(),
    phone: phone.ok ? phone.e164 : phoneIn,
    tempPin: str(input.tempPin),
    consent: true,
  });
  if (!r.ok) return r;
  const membershipId = id(r, 'membershipId');
  return membershipId ? { ok: true, existingAccount: r.existingAccount === true, membershipId } : { ok: true, existingAccount: r.existingAccount === true };
}

export type RenameMemberInput = { idempotencyKey: string; membershipId: string; displayName: string };

/** Changes the per-membership display name. `no_change` (already that name) counts as success (N4: "Name updated."). */
export async function renameMember(input: RenameMemberInput): Promise<ActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.membershipId)) return { ok: false, code: 'invalid_request' };
  const r = await call('member.update_name', {
    idempotencyKey: input.idempotencyKey,
    membershipId: input.membershipId,
    displayName: str(input.displayName).trim(),
  });
  if (r.ok || r.code === 'no_change') return { ok: true };
  return r;
}

export type MemberStatusInput = { idempotencyKey: string; membershipId: string; reason: string };

async function setMemberStatus(action: 'member.pause' | 'member.resume', input: MemberStatusInput): Promise<ActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.membershipId)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call(action, { idempotencyKey: input.idempotencyKey, membershipId: input.membershipId, reason });
  return r.ok ? { ok: true } : r;
}

/** Pauses a membership (reason required, admin-only; members see only the status, D-17). */
export async function pauseMember(input: MemberStatusInput): Promise<ActionResult> {
  return setMemberStatus('member.pause', input);
}

/** Resumes a paused membership (reason required). */
export async function resumeMember(input: MemberStatusInput): Promise<ActionResult> {
  return setMemberStatus('member.resume', input);
}

export type LedgerWriteResult = ActionResult<{ entryId?: string; balance?: number }>;

const ledgerOk = (r: { [k: string]: unknown }): { ok: true; entryId?: string; balance?: number } => {
  const out: { ok: true; entryId?: string; balance?: number } = { ok: true };
  const entryId = id(r, 'entryId');
  const balance = num(r, 'balance');
  if (entryId !== undefined) out.entryId = entryId;
  if (balance !== undefined) out.balance = balance;
  return out;
};

export type RecordGrantInput = { idempotencyKey: string; membershipId: string; credits: number; orderId: string };

/** Records an externally bought subscription (D-05): credits 1–100 and the normalised external order ID. */
export async function recordGrant(input: RecordGrantInput): Promise<LedgerWriteResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.membershipId)) return { ok: false, code: 'invalid_request' };
  if (!isValidQuantity(input.credits, 'grant')) return { ok: false, code: 'invalid_quantity' };
  const orderId = normalizeOrderId(str(input.orderId));
  if (orderId === null) return { ok: false, code: 'invalid_order_id' };
  const r = await call('ledger.grant', { idempotencyKey: input.idempotencyKey, membershipId: input.membershipId, credits: input.credits, orderId });
  return r.ok ? ledgerOk(r) : r;
}

export type RecordOpeningBalanceInput = { idempotencyKey: string; membershipId: string; credits: number; reason: string };

/** Carries over a paper-register balance (1–200, one live per membership). */
export async function recordOpeningBalance(input: RecordOpeningBalanceInput): Promise<LedgerWriteResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.membershipId)) return { ok: false, code: 'invalid_request' };
  if (!isValidQuantity(input.credits, 'opening_balance')) return { ok: false, code: 'invalid_quantity' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call('ledger.opening_balance', {
    idempotencyKey: input.idempotencyKey,
    membershipId: input.membershipId,
    credits: input.credits,
    reason,
  });
  return r.ok ? ledgerOk(r) : r;
}

export type VoidEntryInput = { idempotencyKey: string; entryId: string; reason: string };

/** Voids a whole grant or opening balance with a compensating entry (never an edit, D-35). */
export async function voidEntry(input: VoidEntryInput): Promise<LedgerWriteResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.entryId)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call('ledger.void', { idempotencyKey: input.idempotencyKey, entryId: input.entryId, reason });
  return r.ok ? ledgerOk(r) : r;
}

// ---------- 07 credit adjustment (spec API `ledger.adjust`; D-30, D-41, D-63) ----------

export type AdjustCreditsInput = {
  idempotencyKey: string;
  /** The center the member detail page was rendered for (D-30): validated as a UUID and passed unchanged; never the
   * `wp_active_center` cookie or a fallback center. */
  centerId: string;
  membershipId: string;
  /** ±1…100; exactly +1 when `visitId` is set. */
  quantity: number;
  reason: string;
  /** The visit a "Give back 1 credit…" names; null for a free adjustment. Always sent, so a retry hashes the same. */
  visitId: string | null;
};

/** Adjusts a member's balance by ±n with a reason (07-A), optionally giving back 1 credit for one visit. */
export async function adjustCredits(input: AdjustCreditsInput): Promise<LedgerWriteResult & { visitId?: string | null }> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.centerId) || !isUuid(input.membershipId)) {
    return { ok: false, code: 'invalid_request' };
  }
  const visitId = input.visitId;
  if (visitId !== null && !isUuid(visitId)) return { ok: false, code: 'invalid_request' };
  if (!isValidAdjustment(input.quantity, visitId !== null)) return { ok: false, code: 'invalid_quantity' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call('ledger.adjust', {
    idempotencyKey: input.idempotencyKey,
    centerId: input.centerId,
    membershipId: input.membershipId,
    quantity: input.quantity,
    reason,
    visitId,
  });
  if (!r.ok) return r;
  const out: LedgerWriteResult & { visitId?: string | null } = ledgerOk(r);
  out.visitId = id(r, 'visitId') ?? null;
  return out;
}

// ---------- 08-A platform settings (spec API §3; FR-6; D-22, D-48, D-59) ----------

export type SaveSettingsInput = {
  idempotencyKey: string;
  /** The values the form holds as current (its baseline); the save is refused if the stored row differs. */
  expected: PlatformSettings;
  /** The new values: intervals in ms, linger in s (the `platform.settings` body). */
  next: PlatformSettings;
};
export type SaveSettingsResult =
  | { ok: true; noop: boolean; saved: PlatformSettings }
  | ActionFailure
  | { ok: false; code: 'settings_changed'; current: PlatformSettings };

const sameSettings = (a: PlatformSettings, b: PlatformSettings) =>
  a.staffPollIntervalMs === b.staffPollIntervalMs && a.tvPollIntervalMs === b.tvPollIntervalMs && a.tvServedLingerS === b.tvServedLingerS;

/** Saves the three platform-wide values (platform admin only). Check order (API §3): admission → role → key → values
 * → fresh read → compare with `expected` (owner default D4: `settings_changed` + the stored values, nothing written)
 * → one console-admin call. SQL has no compare-and-set on settings; the compare narrows the lost-update window only.
 * A stored row that already equals `next` is forwarded too (spec §9 37, I-1): after a lost answer the retry carries
 * the same key, and console-admin replays the stored answer or answers noop, so the save never shows a false
 * `settings_changed`. The caller's key and body are forwarded unchanged. */
export async function savePlatformSettings(input: SaveSettingsInput): Promise<SaveSettingsResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  if (!isUuid(input?.idempotencyKey)) return { ok: false, code: 'invalid_request' };
  const expected = input.expected ?? ({} as PlatformSettings);
  const next = input.next ?? ({} as PlatformSettings);
  if (settingsError(expected) || settingsError(next)) return { ok: false, code: 'invalid_value' };
  const current = await loadPlatformSettings();
  if (current === null) return { ok: false, code: 'error' };
  if (!sameSettings(current, expected) && !sameSettings(current, next)) return { ok: false, code: 'settings_changed', current };
  const saved: PlatformSettings = {
    staffPollIntervalMs: next.staffPollIntervalMs,
    tvPollIntervalMs: next.tvPollIntervalMs,
    tvServedLingerS: next.tvServedLingerS,
  };
  const r = await call('platform.settings', { idempotencyKey: input.idempotencyKey, ...saved });
  if (!r.ok) return r;
  return { ok: true, noop: r.noop === true, saved };
}

// ---------- 08-B Drinks menu (spec-08b API §1, §5; F-4; R-B10; D-22, D-30, D-66) ----------
// Check order (plan-08b B7): admission → shape (`invalid_request`, no call) → label (`invalid_name`, no call) → one
// console-admin call. The body is built from the named fields only (no spread of the input). The center is the
// argument, validated as a UUID and forwarded exactly as given (D-30); SQL decides `forbidden` / `center_inactive`.
// `expectedLabel` is only checked to be a string and is forwarded as rendered (SQL compares it, `state_changed`).
// Nothing here logs input.

const isMenuKind = (v: unknown): v is MenuItemKind => typeof v === 'string' && (MENU_ITEM_KINDS as readonly string[]).includes(v);

/** 1–50 UUID strings, unique case-insensitively (the console-admin rule, API §1). */
function isIdList(v: unknown): v is string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MENU_ITEMS_MAX) return false;
  if (!v.every(isUuid)) return false;
  return new Set(v.map((x: string) => x.toLowerCase())).size === v.length;
}

export type AddMenuItemInput = {
  idempotencyKey: string;
  /** The center the page was rendered for (D-30): validated as a UUID and passed unchanged. */
  centerId: string;
  kind: MenuItemKind;
  /** As typed; trimmed and checked by `normalizeMenuLabel` before the call. */
  label: string;
};

/** Adds a menu item at the end of its kind (`menu.add`). */
export async function addMenuItem(input: AddMenuItemInput): Promise<MenuActionResult<{ itemId: string }>> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.centerId) || !isMenuKind(input.kind) || typeof input.label !== 'string') {
    return { ok: false, code: 'invalid_request' };
  }
  const label = normalizeMenuLabel(input.label);
  if (label === null) return { ok: false, code: 'invalid_name' };
  const r = await call('menu.add', { idempotencyKey: input.idempotencyKey, centerId: input.centerId, kind: input.kind, label });
  if (!r.ok) return r;
  return { ok: true, itemId: id(r, 'itemId') ?? '' };
}

export type RenameMenuItemInput = {
  idempotencyKey: string;
  centerId: string;
  itemId: string;
  /** The label the page showed, exactly as rendered (not trimmed, not normalised). */
  expectedLabel: string;
  label: string;
};

/** Renames a menu item (`menu.rename`); id and code are kept (D-66). */
export async function renameMenuItem(input: RenameMenuItemInput): Promise<MenuActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (
    !isUuid(input?.idempotencyKey) ||
    !isUuid(input.centerId) ||
    !isUuid(input.itemId) ||
    typeof input.expectedLabel !== 'string' ||
    typeof input.label !== 'string'
  ) {
    return { ok: false, code: 'invalid_request' };
  }
  const label = normalizeMenuLabel(input.label);
  if (label === null) return { ok: false, code: 'invalid_name' };
  const r = await call('menu.rename', {
    idempotencyKey: input.idempotencyKey,
    centerId: input.centerId,
    itemId: input.itemId,
    expectedLabel: input.expectedLabel,
    label,
  });
  return r.ok ? { ok: true } : r;
}

export type SetMenuItemActiveInput = { idempotencyKey: string; centerId: string; itemId: string; active: boolean };

/** Deactivates (`menu.deactivate`) or reactivates (`menu.reactivate`) a menu item; the action name carries `active`. */
export async function setMenuItemActive(input: SetMenuItemActiveInput): Promise<MenuActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.centerId) || !isUuid(input.itemId) || typeof input.active !== 'boolean') {
    return { ok: false, code: 'invalid_request' };
  }
  const r = await call(input.active ? 'menu.reactivate' : 'menu.deactivate', {
    idempotencyKey: input.idempotencyKey,
    centerId: input.centerId,
    itemId: input.itemId,
  });
  return r.ok ? { ok: true } : r;
}

export type ReorderMenuItemsInput = {
  idempotencyKey: string;
  centerId: string;
  kind: MenuItemKind;
  /** The kind's ids in the order the page read them (`sort_order, id`). */
  expectedItemIds: string[];
  /** The new full order of the kind (`moveItem`). */
  itemIds: string[];
};

/** Saves a new order of one kind (`menu.reorder`); refused with `state_changed` if the page's order is stale. */
export async function reorderMenuItems(input: ReorderMenuItemsInput): Promise<MenuActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (
    !isUuid(input?.idempotencyKey) ||
    !isUuid(input.centerId) ||
    !isMenuKind(input.kind) ||
    !isIdList(input.expectedItemIds) ||
    !isIdList(input.itemIds)
  ) {
    return { ok: false, code: 'invalid_request' };
  }
  const r = await call('menu.reorder', {
    idempotencyKey: input.idempotencyKey,
    centerId: input.centerId,
    kind: input.kind,
    expectedItemIds: input.expectedItemIds,
    itemIds: input.itemIds,
  });
  return r.ok ? { ok: true } : r;
}

// ---------- 12 platform admins (spec API §2; FR-4; D-22, D-27; D-30 inverse) ----------
// Check order (plan S6): admission → role (`forbidden`, no call, no read) → shape (`invalid_request`) → reason
// (`reason_required`) → PIN on reset (`weak_pin`) → one console-admin call `platform_admin.*`. No center is involved:
// no `centerId` is sent and the active-center cookie is never read. The body is built from the named fields only.
// No reply carries the phone or the PIN; nothing here logs input.

export type AddPlatformAdminInput = { idempotencyKey: string; displayName: string; phone: string; tempPin: string; reason: string };

/** The new admin's name as the viewer reads it under RLS (user-scoped client, never the service key); null on any
 * failure or an empty name, so the caller falls back to the typed name. */
async function profileDisplayName(userId: string): Promise<string | null> {
  try {
    const supabase = await supabaseServer();
    const { data, error } = await supabase.from('profiles').select('display_name').eq('id', userId).maybeSingle();
    if (error) return null;
    const name = (data as { display_name?: unknown } | null)?.display_name;
    return typeof name === 'string' && name.trim() !== '' ? name : null;
  } catch {
    return null;
  }
}

/** Adds a platform admin (new account with a temporary PIN, or an existing account attached). Never returns the PIN
 * or the phone. */
export async function addPlatformAdmin(
  input: AddPlatformAdminInput,
): Promise<PlatformAdminActionResult<{ existingAccount: boolean; displayName: string }>> {
  const access = await admit();
  if (failed(access)) return access;
  if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  if (!isUuid(input?.idempotencyKey)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const displayName = str(input.displayName).trim();
  const phoneIn = str(input.phone);
  const phone = normalizePhoneIN(phoneIn);
  const r = await call('platform_admin.add', {
    idempotencyKey: input.idempotencyKey,
    displayName,
    phone: phone.ok ? phone.e164 : phoneIn,
    tempPin: str(input.tempPin),
    reason,
  });
  if (!r.ok) return r;
  const name = isUuid(r.userId) ? await profileDisplayName(r.userId) : null;
  return { ok: true, existingAccount: r.existingAccount === true, displayName: name ?? displayName };
}

export type RemovePlatformAdminInput = { idempotencyKey: string; assignmentId: string; reason: string };

/** Removes one platform admin role (soft revoke, audited); SQL decides self, last-admin and stale rows. */
export async function removePlatformAdmin(input: RemovePlatformAdminInput): Promise<PlatformAdminActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.assignmentId)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const r = await call('platform_admin.remove', { idempotencyKey: input.idempotencyKey, assignmentId: input.assignmentId, reason });
  return r.ok ? { ok: true } : r;
}

export type ResetPlatformAdminPinInput = { idempotencyKey: string; userId: string; tempPin: string; reason: string };

/** Sets a new temporary PIN for another platform admin (suggested in the browser, D-28). Never returns the PIN. */
export async function resetPlatformAdminPin(input: ResetPlatformAdminPinInput): Promise<PlatformAdminActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.userId)) return { ok: false, code: 'invalid_request' };
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const tempPin = str(input.tempPin);
  if (!isValidPin(tempPin)) return { ok: false, code: 'weak_pin' };
  const r = await call('platform_admin.reset_pin', { idempotencyKey: input.idempotencyKey, userId: input.userId, tempPin, reason });
  return r.ok ? { ok: true } : r;
}

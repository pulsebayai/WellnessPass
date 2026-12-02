'use server';
import { redirect } from 'next/navigation';
import { isValidPin, normalizePhoneIN, type ErrorCode, type StaffRole } from '@wp/domain';
import { ConsoleUnavailableError, requireConsoleAccess, type Admitted } from '@/lib/access';
import { consoleAdmin, type ConsoleAction } from '@/lib/supabase-server';

// Console writes (spec API → Web server actions; D-22, A-35/A-36). Each action re-checks admission first, then calls
// console-admin server-to-server with the user's own access token; the SQL function re-checks authZ. The idempotency
// key comes from the dialog (one per open, reused on retry). Nothing here logs its input: it may hold a temporary PIN
// and a phone number, and no PIN is ever returned to the browser.

export type ActionFailure = { ok: false; code: ErrorCode; currentRole?: StaffRole };
export type ActionResult<T extends object = object> = ({ ok: true } & T) | ActionFailure;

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

/** console-admin call; `unauthorized` / `pin_change_required` → the access-changed route (spec UX §2, §10). */
async function call(action: ConsoleAction, body: Record<string, unknown>) {
  const r = await consoleAdmin(action, body);
  if (!r.ok && (r.code === 'unauthorized' || r.code === 'pin_change_required')) redirect('/console/access-changed');
  return r;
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
  /** Center admins are added from a center's detail page (platform admin): that center. Staff: ignored, the
   * server-side active center is used. */
  centerId?: string;
  displayName: string;
  phone: string;
  tempPin: string;
};

/** Adds a person (new account with a temporary PIN, or an existing account attached). Never returns the PIN. */
export async function addPerson(input: AddPersonInput): Promise<ActionResult<{ existingAccount: boolean }>> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey)) return { ok: false, code: 'invalid_request' };
  let centerId: string;
  if (input.role === 'center_admin') {
    if (access.role !== 'platform_admin') return { ok: false, code: 'forbidden' };
    if (!isUuid(input.centerId)) return { ok: false, code: 'invalid_request' };
    centerId = input.centerId;
  } else if (input.role === 'staff') {
    if (!access.activeCenter) return { ok: false, code: 'invalid_request' };
    centerId = access.activeCenter.id;
  } else {
    return { ok: false, code: 'invalid_role' };
  }
  const phoneIn = str(input.phone);
  const phone = normalizePhoneIN(phoneIn);
  const r = await call('account.create_or_attach', {
    idempotencyKey: input.idempotencyKey,
    centerId,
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
  /** Center admins reset from a center's detail page (platform admin): that center. Otherwise ignored, the
   * server-side active center is used. */
  centerId?: string;
  tempPin: string;
  reason: string;
};

/** Sets a new temporary PIN (suggested in the browser, owner R4), clears the lockout, signs the person out. Never
 * returns the PIN. */
export async function resetPin(input: ResetPinInput): Promise<ActionResult> {
  const access = await admit();
  if (failed(access)) return access;
  if (!isUuid(input?.idempotencyKey) || !isUuid(input.userId)) return { ok: false, code: 'invalid_request' };
  let centerId: string;
  if (access.role === 'platform_admin' && input.centerId !== undefined) {
    if (!isUuid(input.centerId)) return { ok: false, code: 'invalid_request' };
    centerId = input.centerId;
  } else {
    if (!access.activeCenter) return { ok: false, code: 'invalid_request' };
    centerId = access.activeCenter.id;
  }
  const reason = str(input.reason).trim();
  if (!validReason(reason)) return { ok: false, code: 'reason_required' };
  const tempPin = str(input.tempPin);
  if (!isValidPin(tempPin)) return { ok: false, code: 'weak_pin' };
  const r = await call('account.reset_pin', { idempotencyKey: input.idempotencyKey, centerId, userId: input.userId, tempPin, reason });
  return r.ok ? { ok: true } : r;
}

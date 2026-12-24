import { GRANT_MAX, OPENING_BALANCE_MAX, type QuantityKind } from './credits';
import type { StaffRole } from './roles';
import { RESERVED_SLUGS } from './slug';

/** API → Error codes (spec.md). Every code returned by pin-login, pin-change, console-admin, member-checkin and queue-action. */
export const ERROR_CODES = [
  'invalid_request',
  'weak_pin',
  'same_as_temporary',
  'invalid_name',
  'invalid_slug',
  'invalid_timezone',
  'invalid_phone',
  'invalid_role',
  'reason_required',
  'invalid',
  'unauthorized',
  'pin_change_required',
  'forbidden',
  'cannot_remove_self',
  'not_found',
  'method_not_allowed',
  'not_required',
  'slug_taken',
  'name_taken',
  'already_assigned',
  'already_removed',
  'no_change',
  'center_inactive',
  'idempotency_conflict',
  'account_conflict',
  'locked',
  'rate_limited',
  'error',
  // 03 (UX §11)
  'consent_required',
  'already_member',
  'invalid_quantity',
  'invalid_order_id',
  'order_id_taken',
  'opening_balance_exists',
  'would_go_negative',
  'already_voided',
  'not_voidable',
  // 04 (UX §11; member check-in)
  'center_not_found',
  'not_member',
  'membership_paused',
  'no_credits',
  'active_visit_exists',
  'shake_required',
  'invalid_order',
  'menu_item_unavailable',
  // 05 (UX §7; queue-action, console-admin platform.settings)
  'state_changed',
  'visit_not_active',
  'invalid_transition',
  'not_refundable',
  'already_refunded',
  'invalid_value',
  // 11 (spec API → queue-action "New error codes (409)")
  'not_next',
  'open_token_exists',
  'not_owner',
  'owner_changed',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * member = add, rename, pause, resume, reset from member detail; ledger = grant, opening balance, void (03 P-1);
 * checkin = the member's Android check-in flow (04); queue = the staff Android queue (card, cancel/refund sheet,
 * Not served; 05).
 */
export type ErrorCopySurface =
  | 'sign_in'
  | 'set_pin'
  | 'center'
  | 'person'
  | 'console'
  | 'member'
  | 'ledger'
  | 'checkin'
  | 'queue';

export type ErrorCopyContext = {
  surface: ErrorCopySurface;
  center?: string;
  name?: string;
  currentRole?: StaffRole;
  requestedRole?: StaffRole;
  /** center_inactive: missing → center-admin copy (says less). */
  viewer?: 'platform_admin' | 'center_admin';
  /** locked: missing → 15. */
  retryAfterMin?: number;
  /** no_change: required (deactivate/reactivate = center, pause/resume = membership). */
  direction?: 'deactivate' | 'reactivate' | 'pause' | 'resume';
  /** invalid_slug: the slug as submitted (A-8); reserved → reserved copy, else/missing → format copy. */
  slug?: string;
  /** invalid_quantity: required. */
  quantityKind?: QuantityKind;
  /** order_id_taken: required (the trimmed order ID from the response). */
  orderId?: string;
  /** active_visit_exists, not_found on queue: required (formatToken(tokenNo), e.g. "012"). */
  token?: string;
  /** state_changed on queue: staffOrderStateLabel(kind, currentState).label; missing → "Already done…". */
  state?: string;
  /** 11: not_owner (optional; missing → "another staff member") and state_changed on queue (present → "Already started by {name}."), from the re-read. */
  ownerName?: string;
  /** 11: open_token_exists: the refusal's centerName when its centerId is not this Queue's centre (wins over token). */
  otherCenter?: string;
};

const GENERIC = 'Something went wrong. Try again.';
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';
/** 04 UX §6: no answer / server error at Place order. */
/** 05 UX §7: no answer, server error or any other code on a staff queue action. */
const QUEUE_RETRY = "We couldn't confirm this change. Try again to check.";
const CHECKIN_NETWORK =
  "We couldn't confirm your order. Your credit is only used if the order went through. Try again to check.";

function need(value: string | undefined, field: string, code: ErrorCode): string {
  if (value === undefined) throw new Error(`errorCopy(${code}) needs ctx.${field}`);
  return value;
}

/** currentRole comes from the server response; anything else → undefined (A-9: generic copy, no throw). */
function roleWord(role: StaffRole | undefined): string | undefined {
  if (role === 'staff') return 'staff';
  if (role === 'center_admin') return 'a center admin';
  return undefined;
}

/**
 * The only source of UX §10 (02), §11 (03) and §11 (04) copy (spec.md). Pure; web and mobile both import it.
 * 04 blocked codes return the §7 h1 (the line that names the center); §5/§6 lines come without the "!" glyph.
 */
export function errorCopy(code: ErrorCode, ctx: ErrorCopyContext): string {
  const pinSurface = ctx.surface === 'sign_in' || ctx.surface === 'set_pin';
  const memberSurface = ctx.surface === 'member' || ctx.surface === 'ledger';
  const checkin = ctx.surface === 'checkin';
  const queue = ctx.surface === 'queue';
  switch (code) {
    case 'pin_change_required':
    case 'unauthorized':
      // pin-login's pin_change_required routes to Set new PIN and shows no copy.
      return ACCESS_CHANGED;
    case 'invalid':
      return 'Phone or PIN is incorrect.';
    case 'locked':
      return `Too many attempts. Try again in ${ctx.retryAfterMin ?? 15} min or ask your center admin.`;
    case 'rate_limited':
      return pinSurface
        ? 'Too many attempts. Please wait a minute and try again.'
        : 'Too many changes in a short time. Wait a minute and try again.';
    case 'weak_pin':
      return 'Choose a less obvious PIN.';
    case 'same_as_temporary':
      return 'Choose a PIN different from your temporary PIN.';
    case 'not_required':
      return 'Your PIN is already set. Sign in with it.';
    case 'invalid_request':
      if (checkin) return CHECKIN_NETWORK;
      if (queue) return QUEUE_RETRY;
      // P-2 amendment: 01 sign-in copy unchanged.
      return ctx.surface === 'sign_in' ? 'Phone or PIN is incorrect.' : GENERIC;
    case 'method_not_allowed':
    case 'error':
      if (queue) return QUEUE_RETRY;
      return checkin ? CHECKIN_NETWORK : GENERIC;
    case 'forbidden':
      return "You don't have permission to do this. Reload the page to see your current access.";
    case 'cannot_remove_self':
      return "You can't remove your own access. Ask a platform admin.";
    case 'invalid_name':
      return ctx.surface === 'person' || memberSurface
        ? 'Enter their full name (up to 80 characters).'
        : 'Enter a name of 2–80 characters.';
    case 'invalid_slug':
      return ctx.slug !== undefined && (RESERVED_SLUGS as readonly string[]).includes(ctx.slug)
        ? 'This identifier is reserved. Try another.'
        : 'Use 3–40 lowercase letters, numbers or hyphens.';
    case 'invalid_timezone':
      return 'Choose a timezone from the list.';
    case 'invalid_phone':
      return 'Enter a 10-digit Indian mobile number.';
    case 'invalid_role':
      return "This role can't be assigned here.";
    case 'slug_taken':
      return 'This identifier is already used. Try another.';
    case 'name_taken':
      return 'A center with this name already exists.';
    case 'reason_required':
      return queue ? 'Choose a reason.' : 'Enter a reason (at least 3 characters).';
    case 'no_change': {
      if (ctx.direction === 'pause') return `${need(ctx.name, 'name', code)}'s membership is already paused.`;
      if (ctx.direction === 'resume') return `${need(ctx.name, 'name', code)}'s membership is already active.`;
      const center = need(ctx.center, 'center', code);
      if (ctx.direction === 'deactivate') return `${center} is already inactive.`;
      if (ctx.direction === 'reactivate') return `${center} is already active.`;
      throw new Error('errorCopy(no_change) needs ctx.direction');
    }
    case 'not_found':
      if (queue) return `Token ${need(ctx.token, 'token', code)} isn't in the queue any more.`;
      if (memberSurface) {
        return `${need(ctx.name, 'name', code)} is no longer on your member list at ${need(ctx.center, 'center', code)}. The page has been refreshed.`;
      }
      return ctx.surface === 'person'
        ? `${need(ctx.name, 'name', code)} no longer has a role here. The list has been refreshed.`
        : 'Center not found.';
    case 'center_inactive': {
      const center = need(ctx.center, 'center', code);
      if (checkin) return `${center} isn't taking check-ins`;
      if (queue) return `${center} is turned off`;
      if (ctx.viewer !== 'platform_admin') return `${center} is inactive.`;
      return memberSurface
        ? `${center} is inactive. Reactivate it before changing members.`
        : `${center} is inactive. Reactivate it before adding people.`;
    }
    case 'already_assigned': {
      const role = roleWord(ctx.currentRole);
      if (role === undefined) return GENERIC;
      const base = `This person is already ${role} at ${need(ctx.center, 'center', code)}.`;
      return ctx.requestedRole !== undefined && ctx.requestedRole !== ctx.currentRole
        ? `${base} Remove that role first to change it.`
        : base;
    }
    case 'already_removed':
      return `${need(ctx.name, 'name', code)} was already removed.`;
    case 'idempotency_conflict':
      if (queue) return QUEUE_RETRY;
      return checkin
        ? 'Your order changed after it was sent. Check your choices and place it again.'
        : 'This form changed after it was sent. Close it and try again.';
    case 'account_conflict':
      return "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict).";
    case 'consent_required':
      return 'Confirm that you gave the privacy notice.';
    case 'already_member':
      return `This phone already belongs to a member at ${need(ctx.center, 'center', code)}.`;
    case 'invalid_quantity':
      if (ctx.quantityKind === undefined) throw new Error('errorCopy(invalid_quantity) needs ctx.quantityKind');
      return `Enter a whole number from 1 to ${ctx.quantityKind === 'grant' ? GRANT_MAX : OPENING_BALANCE_MAX}.`;
    case 'invalid_order_id':
      return 'Enter the order ID from the receipt (up to 64 characters).';
    case 'order_id_taken':
      return `Order ID ${need(ctx.orderId, 'orderId', code)} is already recorded at ${need(ctx.center, 'center', code)}. Check the receipt. If the earlier entry was wrong, void it first.`;
    case 'opening_balance_exists':
      return `${need(ctx.name, 'name', code)} already has an opening balance at ${need(ctx.center, 'center', code)}. Void it first to enter a different amount.`;
    case 'would_go_negative':
      return `You can't void this entry: it would take ${need(ctx.name, 'name', code)}'s balance at ${need(ctx.center, 'center', code)} below 0.`;
    case 'already_voided':
      return 'This entry was already voided.';
    case 'not_voidable':
      return "This entry can't be voided.";
    case 'center_not_found':
      return "We don't recognise this center";
    case 'not_member':
      return `You're not a member at ${need(ctx.center, 'center', code)}`;
    case 'membership_paused':
      return `Paused at ${need(ctx.center, 'center', code)}`;
    case 'no_credits':
      return `No credits left at ${need(ctx.center, 'center', code)}`;
    case 'active_visit_exists':
      return `You're already checked in at ${need(ctx.center, 'center', code)}, token ${need(ctx.token, 'token', code)}.`;
    case 'shake_required':
      return 'Choose a shake.';
    case 'invalid_order':
      return 'Choose a tea and a shake.';
    case 'menu_item_unavailable':
      return "That choice isn't available now. Choose another.";
    // 05: queue-action codes have copy on the staff queue only; elsewhere (checkin re-reads silently, D-7) → generic.
    case 'state_changed':
      if (!queue) return GENERIC;
      if (ctx.ownerName !== undefined) return `Already started by ${ctx.ownerName}.`;
      return ctx.state === undefined ? 'Already done on another phone.' : `Already updated on another phone. Now: ${ctx.state}.`;
    case 'visit_not_active':
      return queue ? 'This visit has already ended. Nothing was changed.' : GENERIC;
    case 'already_refunded':
      return queue ? "This visit's credit was already refunded." : GENERIC;
    case 'not_refundable':
      return queue ? "The shake was served, so this visit can't be refunded here." : GENERIC;
    case 'invalid_transition':
      return queue ? QUEUE_RETRY : GENERIC;
    // console-admin platform.settings; no 05 client copy (P-4, 08 edit form adds it).
    case 'invalid_value':
      return GENERIC;
    // 11-A (spec "11-A compatibility strings", C-3/C-4): staff queue only; owner_changed copy (takeover) is 11-B.
    case 'not_next':
      // 11 B2 (N-1): a refusal without a token (older order from an earlier service day) → the generic line.
      return queue && ctx.token !== undefined ? `Token ${ctx.token} is older. Start it first.` : GENERIC;
    case 'open_token_exists':
      if (!queue) return GENERIC;
      if (ctx.otherCenter !== undefined) return `Finish your token at ${ctx.otherCenter} first.`;
      if (ctx.token !== undefined) return `Finish token ${ctx.token} first.`;
      return 'Finish your open token first.';
    case 'not_owner':
      if (!queue) return GENERIC;
      return `Token ${need(ctx.token, 'token', code)} was taken over by ${ctx.ownerName ?? 'another staff member'}.`;
    case 'owner_changed':
      return GENERIC;
  }
}

import type { StaffRole } from './roles';
import { RESERVED_SLUGS } from './slug';

/** API → Error codes (spec.md). Every code returned by pin-login, pin-change and console-admin. */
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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorCopySurface = 'sign_in' | 'set_pin' | 'center' | 'person' | 'console';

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
  /** no_change: required. */
  direction?: 'deactivate' | 'reactivate';
  /** invalid_slug: the slug as submitted (A-8); reserved → reserved copy, else/missing → format copy. */
  slug?: string;
};

const GENERIC = 'Something went wrong. Try again.';
const ACCESS_CHANGED = 'Your access changed. Please sign in again.';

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

/** The only source of UX §10 copy (spec.md). Pure; web and mobile both import it. */
export function errorCopy(code: ErrorCode, ctx: ErrorCopyContext): string {
  const pinSurface = ctx.surface === 'sign_in' || ctx.surface === 'set_pin';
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
      // P-2 amendment: 01 sign-in copy unchanged.
      return ctx.surface === 'sign_in' ? 'Phone or PIN is incorrect.' : GENERIC;
    case 'method_not_allowed':
    case 'error':
      return GENERIC;
    case 'forbidden':
      return "You don't have permission to do this. Reload the page to see your current access.";
    case 'cannot_remove_self':
      return "You can't remove your own access. Ask a platform admin.";
    case 'invalid_name':
      return ctx.surface === 'person'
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
      return 'Enter a reason (at least 3 characters).';
    case 'no_change': {
      const center = need(ctx.center, 'center', code);
      if (ctx.direction === 'deactivate') return `${center} is already inactive.`;
      if (ctx.direction === 'reactivate') return `${center} is already active.`;
      throw new Error('errorCopy(no_change) needs ctx.direction');
    }
    case 'not_found':
      return ctx.surface === 'person'
        ? `${need(ctx.name, 'name', code)} no longer has a role here. The list has been refreshed.`
        : 'Center not found.';
    case 'center_inactive': {
      const center = need(ctx.center, 'center', code);
      return ctx.viewer === 'platform_admin'
        ? `${center} is inactive. Reactivate it before adding people.`
        : `${center} is inactive.`;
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
      return 'This form changed after it was sent. Close it and try again.';
    case 'account_conflict':
      return "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict).";
  }
}

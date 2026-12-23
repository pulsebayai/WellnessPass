// 12 platform admins: pure web-local helpers (spec API §4; plan S5, architect review I-4; ux §6). `packages/domain` is
// not touched (owner decision 4 (a), ruling C-2). SQL and `console-admin` stay the authority; these mirror their rules
// for inline hints and the server actions' shortcuts. PIN rule: `@wp/domain` `isValidPin` directly (no wrapper).
import { errorCopy, normalizePhoneIN, type ErrorCode } from '@wp/domain';

export const PLATFORM_ADMINS_MAX = 3;

/** Answer codes of the platform admin actions that are not in `@wp/domain` `ERROR_CODES` (spec API §1). */
export const PLATFORM_ADMIN_LOCAL_CODES = [
  'already_platform_admin',
  'platform_admin_cap',
  'last_platform_admin',
  'cannot_reset_self',
] as const;
export type PlatformAdminLocalCode = (typeof PLATFORM_ADMIN_LOCAL_CODES)[number];

export type PlatformAdminCopyContext = { name?: string };

/** ux §6 A-18, A-19, R-5, S-5, R-6 (`not_found` on this surface); every other code → `errorCopy` surface `person`. */
export function platformAdminErrorCopy(code: ErrorCode | PlatformAdminLocalCode, ctx: PlatformAdminCopyContext): string {
  switch (code) {
    case 'already_platform_admin':
      return 'This phone already belongs to a platform admin.';
    case 'platform_admin_cap':
      return `There are already ${PLATFORM_ADMINS_MAX} platform admins. Remove one before adding another.`;
    case 'last_platform_admin':
      return "You can't remove the last platform admin.";
    case 'cannot_reset_self':
      return "You can't reset your own PIN here. Ask another platform admin.";
    case 'not_found':
      return `${ctx.name ?? 'This person'} is no longer a platform admin. The list has been refreshed.`;
    default:
      return (
        errorCopy(code, { surface: 'person', name: ctx.name }) ?? errorCopy('error', { surface: 'person', name: ctx.name })
      );
  }
}

/** Reason: 3–200 characters after trim (spec API §1, `reason_required`). */
export function isValidPlatformAdminReason(s: string): boolean {
  const t = s.trim();
  return t.length >= 3 && t.length <= 200;
}

/** Full name for a new account: 2–80 characters after trim (`invalid_name`). */
export function isValidPlatformAdminName(s: string): boolean {
  const t = s.trim();
  return t.length >= 2 && t.length <= 80;
}

/** E.164 from `normalizePhoneIN`, or null when it refuses the input. */
export function platformAdminPhoneE164(s: string): string | null {
  const r = normalizePhoneIN(s);
  return r.ok ? r.e164 : null;
}

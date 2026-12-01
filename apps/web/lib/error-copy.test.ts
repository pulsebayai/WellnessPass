// 02 step 3 (UX-AC-25, copy source): the web console gets every UX §10 string from @wp/domain errorCopy,
// so codes that cannot be reached end to end are still checked here. Reachable codes are also covered
// in Playwright error-copy.spec.ts (step 32).
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, errorCopy } from '@wp/domain';

type Ctx = Parameters<typeof errorCopy>[1];
type Row = { code: (typeof ERROR_CODES)[number]; ctx: Ctx; copy: string };

const center = 'E2E Center';
const name = 'E2E Staff';

/** spec.md UX §10, one row per code × §10 location/variant (literal copy, not derived from the implementation). */
const SECTION_10: Row[] = [
  { code: 'pin_change_required', ctx: { surface: 'console' }, copy: 'Your access changed. Please sign in again.' },
  { code: 'unauthorized', ctx: { surface: 'console' }, copy: 'Your access changed. Please sign in again.' },
  { code: 'invalid', ctx: { surface: 'sign_in' }, copy: 'Phone or PIN is incorrect.' },
  { code: 'locked', ctx: { surface: 'sign_in', retryAfterMin: 12 }, copy: 'Too many attempts. Try again in 12 min or ask your center admin.' },
  { code: 'rate_limited', ctx: { surface: 'sign_in' }, copy: 'Too many attempts. Please wait a minute and try again.' },
  { code: 'rate_limited', ctx: { surface: 'set_pin' }, copy: 'Too many attempts. Please wait a minute and try again.' },
  { code: 'rate_limited', ctx: { surface: 'center' }, copy: 'Too many changes in a short time. Wait a minute and try again.' },
  { code: 'weak_pin', ctx: { surface: 'set_pin' }, copy: 'Choose a less obvious PIN.' },
  { code: 'weak_pin', ctx: { surface: 'person' }, copy: 'Choose a less obvious PIN.' },
  { code: 'same_as_temporary', ctx: { surface: 'set_pin' }, copy: 'Choose a PIN different from your temporary PIN.' },
  { code: 'not_required', ctx: { surface: 'sign_in' }, copy: 'Your PIN is already set. Sign in with it.' },
  { code: 'invalid_request', ctx: { surface: 'center' }, copy: 'Something went wrong. Try again.' },
  { code: 'invalid_request', ctx: { surface: 'sign_in' }, copy: 'Phone or PIN is incorrect.' },
  { code: 'method_not_allowed', ctx: { surface: 'person' }, copy: 'Something went wrong. Try again.' },
  { code: 'error', ctx: { surface: 'set_pin' }, copy: 'Something went wrong. Try again.' },
  { code: 'forbidden', ctx: { surface: 'person' }, copy: "You don't have permission to do this. Reload the page to see your current access." },
  { code: 'cannot_remove_self', ctx: { surface: 'person' }, copy: "You can't remove your own access. Ask a platform admin." },
  { code: 'invalid_name', ctx: { surface: 'center' }, copy: 'Enter a name of 2–80 characters.' },
  { code: 'invalid_name', ctx: { surface: 'person' }, copy: 'Enter their full name (up to 80 characters).' },
  { code: 'invalid_slug', ctx: { surface: 'center' }, copy: 'Use 3–40 lowercase letters, numbers or hyphens.' },
  { code: 'invalid_slug', ctx: { surface: 'center', slug: 'demo' }, copy: 'This identifier is reserved. Try another.' }, // step 3b, A-8
  { code: 'invalid_timezone', ctx: { surface: 'center' }, copy: 'Choose a timezone from the list.' },
  { code: 'invalid_phone', ctx: { surface: 'person' }, copy: 'Enter a 10-digit Indian mobile number.' },
  { code: 'invalid_role', ctx: { surface: 'person' }, copy: "This role can't be assigned here." },
  { code: 'slug_taken', ctx: { surface: 'center' }, copy: 'This identifier is already used. Try another.' },
  { code: 'name_taken', ctx: { surface: 'center' }, copy: 'A center with this name already exists.' },
  { code: 'reason_required', ctx: { surface: 'center' }, copy: 'Enter a reason (at least 3 characters).' },
  { code: 'reason_required', ctx: { surface: 'person' }, copy: 'Enter a reason (at least 3 characters).' },
  { code: 'no_change', ctx: { surface: 'center', center, direction: 'deactivate' }, copy: 'E2E Center is already inactive.' },
  { code: 'no_change', ctx: { surface: 'center', center, direction: 'reactivate' }, copy: 'E2E Center is already active.' },
  { code: 'not_found', ctx: { surface: 'center' }, copy: 'Center not found.' },
  { code: 'not_found', ctx: { surface: 'person', name }, copy: 'E2E Staff no longer has a role here. The list has been refreshed.' },
  { code: 'center_inactive', ctx: { surface: 'person', center, viewer: 'platform_admin' }, copy: 'E2E Center is inactive. Reactivate it before adding people.' },
  { code: 'center_inactive', ctx: { surface: 'person', center, viewer: 'center_admin' }, copy: 'E2E Center is inactive.' },
  { code: 'already_assigned', ctx: { surface: 'person', center, currentRole: 'staff', requestedRole: 'staff' }, copy: 'This person is already staff at E2E Center.' },
  {
    code: 'already_assigned',
    ctx: { surface: 'person', center, currentRole: 'center_admin', requestedRole: 'staff' },
    copy: 'This person is already a center admin at E2E Center. Remove that role first to change it.',
  },
  { code: 'already_removed', ctx: { surface: 'person', name }, copy: 'E2E Staff was already removed.' },
  { code: 'idempotency_conflict', ctx: { surface: 'person' }, copy: 'This form changed after it was sent. Close it and try again.' },
  {
    code: 'account_conflict',
    ctx: { surface: 'person' },
    copy: "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict).",
  },
];

describe('UX-AC-25: §10 copy from @wp/domain errorCopy', () => {
  it('every ERROR_CODES member has a §10 row', () => {
    expect(Array.isArray(ERROR_CODES)).toBe(true);
    const covered = new Set(SECTION_10.map((r) => r.code));
    expect(ERROR_CODES.filter((c) => !covered.has(c))).toEqual([]);
  });

  it.each(SECTION_10.map((r) => [r.code, r.ctx.surface, r] as const))('%s on %s', (_code, _surface, r) => {
    expect(errorCopy(r.code, r.ctx)).toBe(r.copy);
  });

  it('the /login access-changed notice has a single source', () => {
    expect(errorCopy('unauthorized', { surface: 'console' })).toBe('Your access changed. Please sign in again.');
  });
});

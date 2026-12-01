// 02 step 3 (FR-9, UX-AC-25 copy source): every API error code → spec UX §10 copy, per surface.
// Contract: plan.md Decisions P-2 + architect ruling P-2 (viewer / retryAfterMin / direction ctx;
// missing viewer → center-admin copy; missing retryAfterMin → 15; no_change without direction throws;
// invalid_request on sign_in keeps the 01 copy).
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, errorCopy, type ErrorCode } from './errorCopy';
import { RESERVED_SLUGS } from './slug';

type Surface = 'sign_in' | 'set_pin' | 'center' | 'person' | 'console';
const ALL: Surface[] = ['sign_in', 'set_pin', 'center', 'person', 'console'];
const CONSOLE: Surface[] = ['center', 'person', 'console'];

/** API → Error codes (spec.md), the single source of truth for the code list. */
const API_CODES = [
  'invalid_request', 'weak_pin', 'same_as_temporary',
  'invalid_name', 'invalid_slug', 'invalid_timezone', 'invalid_phone', 'invalid_role',
  'reason_required', 'invalid', 'unauthorized', 'pin_change_required', 'forbidden', 'cannot_remove_self',
  'not_found', 'method_not_allowed', 'not_required', 'slug_taken', 'name_taken', 'already_assigned',
  'already_removed', 'no_change', 'center_inactive', 'idempotency_conflict', 'account_conflict',
  'locked', 'rate_limited', 'error',
] as const;

/** Surfaces where §10 gives the code visible copy (pin_change_required on sign-in has none: it routes to Set new PIN). */
const APPLICABLE: Record<(typeof API_CODES)[number], Surface[]> = {
  invalid_request: ALL,
  weak_pin: ['set_pin', 'person'],
  same_as_temporary: ['set_pin'],
  invalid_name: ['center', 'person'],
  invalid_slug: ['center'],
  invalid_timezone: ['center'],
  invalid_phone: ['person'],
  invalid_role: ['person'],
  reason_required: ['center', 'person'],
  invalid: ['sign_in', 'set_pin'],
  unauthorized: CONSOLE,
  pin_change_required: CONSOLE,
  forbidden: CONSOLE,
  cannot_remove_self: ['person'],
  not_found: ['center', 'person'],
  method_not_allowed: ALL,
  not_required: ['sign_in', 'set_pin'],
  slug_taken: ['center'],
  name_taken: ['center'],
  already_assigned: ['person'],
  already_removed: ['person'],
  no_change: ['center'],
  center_inactive: ['person'],
  idempotency_conflict: ['center', 'person'],
  account_conflict: ['person'],
  locked: ['sign_in', 'set_pin'],
  rate_limited: ALL,
  error: ALL,
};

const FULL_CTX = {
  center: 'E2E Center',
  name: 'E2E Staff',
  currentRole: 'staff',
  requestedRole: 'staff',
  viewer: 'center_admin',
  retryAfterMin: 15,
  direction: 'deactivate',
} as const;

describe('ERROR_CODES', () => {
  it('equals the API error-code list exactly', () => {
    expect([...ERROR_CODES].sort()).toEqual([...API_CODES].sort());
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });
});

describe('errorCopy: every code has copy on each applicable surface', () => {
  const cases = API_CODES.flatMap((code) => APPLICABLE[code].map((surface) => [code, surface] as const));
  it.each(cases)('%s on %s → non-empty, no unfilled placeholder', (code, surface) => {
    const s = errorCopy(code as ErrorCode, { surface, ...FULL_CTX });
    expect(typeof s).toBe('string');
    expect(s.trim().length).toBeGreaterThan(0);
    expect(s).not.toMatch(/[{}]|undefined|null|NaN/);
  });
});

describe('errorCopy: exact §10 strings', () => {
  it.each([
    ['invalid', 'sign_in', 'Phone or PIN is incorrect.'],
    ['invalid', 'set_pin', 'Phone or PIN is incorrect.'],
    ['invalid_request', 'sign_in', 'Phone or PIN is incorrect.'], // P-2 amendment: 01 sign-in copy unchanged
    ['invalid_request', 'set_pin', 'Something went wrong. Try again.'],
    ['invalid_request', 'center', 'Something went wrong. Try again.'],
    ['invalid_request', 'person', 'Something went wrong. Try again.'],
    ['method_not_allowed', 'console', 'Something went wrong. Try again.'],
    ['error', 'sign_in', 'Something went wrong. Try again.'],
    ['error', 'person', 'Something went wrong. Try again.'],
    ['rate_limited', 'sign_in', 'Too many attempts. Please wait a minute and try again.'],
    ['rate_limited', 'set_pin', 'Too many attempts. Please wait a minute and try again.'],
    ['rate_limited', 'center', 'Too many changes in a short time. Wait a minute and try again.'],
    ['rate_limited', 'person', 'Too many changes in a short time. Wait a minute and try again.'],
    ['weak_pin', 'set_pin', 'Choose a less obvious PIN.'],
    ['weak_pin', 'person', 'Choose a less obvious PIN.'],
    ['same_as_temporary', 'set_pin', 'Choose a PIN different from your temporary PIN.'],
    ['not_required', 'sign_in', 'Your PIN is already set. Sign in with it.'],
    ['unauthorized', 'console', 'Your access changed. Please sign in again.'],
    ['pin_change_required', 'console', 'Your access changed. Please sign in again.'],
    ['pin_change_required', 'person', 'Your access changed. Please sign in again.'],
    ['forbidden', 'center', "You don't have permission to do this. Reload the page to see your current access."],
    ['cannot_remove_self', 'person', "You can't remove your own access. Ask a platform admin."],
    ['invalid_name', 'center', 'Enter a name of 2–80 characters.'],
    ['invalid_name', 'person', 'Enter their full name (up to 80 characters).'],
    ['invalid_slug', 'center', 'Use 3–40 lowercase letters, numbers or hyphens.'],
    ['invalid_timezone', 'center', 'Choose a timezone from the list.'],
    ['invalid_phone', 'person', 'Enter a 10-digit Indian mobile number.'],
    ['invalid_role', 'person', "This role can't be assigned here."],
    ['slug_taken', 'center', 'This identifier is already used. Try another.'],
    ['name_taken', 'center', 'A center with this name already exists.'],
    ['reason_required', 'center', 'Enter a reason (at least 3 characters).'],
    ['reason_required', 'person', 'Enter a reason (at least 3 characters).'],
    ['idempotency_conflict', 'center', 'This form changed after it was sent. Close it and try again.'],
    ['account_conflict', 'person', "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict)."],
  ] as const)('%s on %s', (code, surface, copy) => {
    expect(errorCopy(code, { surface })).toBe(copy);
  });

  it('not_found: center page vs person dialog', () => {
    expect(errorCopy('not_found', { surface: 'center' })).toBe('Center not found.');
    expect(errorCopy('not_found', { surface: 'person', name: 'E2E Staff' })).toBe(
      'E2E Staff no longer has a role here. The list has been refreshed.',
    );
  });

  it('already_removed names the person', () => {
    expect(errorCopy('already_removed', { surface: 'person', name: 'E2E Staff' })).toBe('E2E Staff was already removed.');
  });

  it('locked with retryAfterMin', () => {
    expect(errorCopy('locked', { surface: 'sign_in', retryAfterMin: 7 })).toBe(
      'Too many attempts. Try again in 7 min or ask your center admin.',
    );
  });

  it('locked without retryAfterMin → 15 min', () => {
    expect(errorCopy('locked', { surface: 'sign_in' })).toBe('Too many attempts. Try again in 15 min or ask your center admin.');
    expect(errorCopy('locked', { surface: 'set_pin' })).toBe('Too many attempts. Try again in 15 min or ask your center admin.');
  });
});

describe('errorCopy: already_assigned', () => {
  it('same currentRole as requested (staff) → no suffix', () => {
    expect(
      errorCopy('already_assigned', { surface: 'person', center: 'E2E Center', currentRole: 'staff', requestedRole: 'staff' }),
    ).toBe('This person is already staff at E2E Center.');
  });

  it('same currentRole as requested (center_admin) → no suffix', () => {
    expect(
      errorCopy('already_assigned', {
        surface: 'person',
        center: 'E2E Center',
        currentRole: 'center_admin',
        requestedRole: 'center_admin',
      }),
    ).toBe('This person is already a center admin at E2E Center.');
  });

  it('differing currentRole → "Remove that role first to change it."', () => {
    expect(
      errorCopy('already_assigned', { surface: 'person', center: 'E2E Center', currentRole: 'center_admin', requestedRole: 'staff' }),
    ).toBe('This person is already a center admin at E2E Center. Remove that role first to change it.');
    expect(
      errorCopy('already_assigned', { surface: 'person', center: 'E2E Center', currentRole: 'staff', requestedRole: 'center_admin' }),
    ).toBe('This person is already staff at E2E Center. Remove that role first to change it.');
  });
});

describe('errorCopy: center_inactive by viewer', () => {
  it('platform_admin viewer', () => {
    expect(errorCopy('center_inactive', { surface: 'person', center: 'E2E Center B', viewer: 'platform_admin' })).toBe(
      'E2E Center B is inactive. Reactivate it before adding people.',
    );
  });
  it('center_admin viewer', () => {
    expect(errorCopy('center_inactive', { surface: 'person', center: 'E2E Center B', viewer: 'center_admin' })).toBe(
      'E2E Center B is inactive.',
    );
  });
  it('missing viewer → center-admin copy', () => {
    expect(errorCopy('center_inactive', { surface: 'person', center: 'E2E Center B' })).toBe('E2E Center B is inactive.');
  });
});

describe('errorCopy: no_change', () => {
  it('direction deactivate', () => {
    expect(errorCopy('no_change', { surface: 'center', center: 'E2E Center', direction: 'deactivate' })).toBe(
      'E2E Center is already inactive.',
    );
  });
  it('direction reactivate', () => {
    expect(errorCopy('no_change', { surface: 'center', center: 'E2E Center', direction: 'reactivate' })).toBe(
      'E2E Center is already active.',
    );
  });
  it('no_change without direction throws', () => {
    expect(() => errorCopy('no_change', { surface: 'center', center: 'E2E Center' })).toThrow();
  });
});

// 02 step 3b (architect A-8): invalid_slug reserved variant, derived from ctx.slug (sent exactly as submitted).
describe('errorCopy: invalid_slug reserved variant (A-8)', () => {
  const RESERVED = 'This identifier is reserved. Try another.';
  const FORMAT = 'Use 3–40 lowercase letters, numbers or hyphens.';

  it('invalid_slug with slug demo → reserved copy', () => {
    expect(errorCopy('invalid_slug', { surface: 'center', slug: 'demo' })).toBe(RESERVED);
  });

  it.each(RESERVED_SLUGS)('invalid_slug with reserved slug %s → reserved copy', (slug) => {
    expect(errorCopy('invalid_slug', { surface: 'center', slug })).toBe(RESERVED);
  });

  it('slug ab → format copy', () => {
    expect(errorCopy('invalid_slug', { surface: 'center', slug: 'ab' })).toBe(FORMAT);
  });

  it('no slug → format copy, no throw', () => {
    expect(() => errorCopy('invalid_slug', { surface: 'center' })).not.toThrow();
    expect(errorCopy('invalid_slug', { surface: 'center' })).toBe(FORMAT);
  });
});

// 02 step 3b (architect A-9): already_assigned edge cases.
describe('errorCopy: already_assigned fallbacks (A-9)', () => {
  it('without requestedRole → no suffix', () => {
    expect(errorCopy('already_assigned', { surface: 'person', center: 'E2E Center', currentRole: 'staff' })).toBe(
      'This person is already staff at E2E Center.',
    );
    expect(errorCopy('already_assigned', { surface: 'person', center: 'E2E Center', currentRole: 'center_admin' })).toBe(
      'This person is already a center admin at E2E Center.',
    );
  });

  it('missing currentRole (malformed server body) → generic copy, no throw', () => {
    const call = () => errorCopy('already_assigned', { surface: 'person', center: 'E2E Center', requestedRole: 'staff' });
    expect(call).not.toThrow();
    expect(call()).toBe('Something went wrong. Try again.');
  });

  it('currentRole platform_admin (not a center role) → generic copy, no throw', () => {
    const call = () =>
      errorCopy('already_assigned', {
        surface: 'person',
        center: 'E2E Center',
        currentRole: 'platform_admin',
        requestedRole: 'staff',
      });
    expect(call).not.toThrow();
    expect(call()).toBe('Something went wrong. Try again.');
  });
});

// 02 step 3 (FR-9, UX-AC-25 copy source): every API error code → spec UX §10 copy, per surface.
// Contract: plan.md Decisions P-2 + architect ruling P-2 (viewer / retryAfterMin / direction ctx;
// missing viewer → center-admin copy; missing retryAfterMin → 15; no_change without direction throws;
// invalid_request on sign_in keeps the 01 copy).
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, errorCopy, type ErrorCode } from './errorCopy';
import { RESERVED_SLUGS } from './slug';

type Surface = 'sign_in' | 'set_pin' | 'center' | 'person' | 'console' | 'member' | 'ledger' | 'checkin' | 'queue';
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
  // 03 (spec API → Error codes, 03 additions; approved change #9)
  'consent_required', 'already_member', 'invalid_quantity', 'invalid_order_id', 'order_id_taken',
  'opening_balance_exists', 'would_go_negative', 'already_voided', 'not_voidable',
  // 04 (spec API → Error codes, 04 additions; approved change #30, stricter)
  'center_not_found', 'not_member', 'membership_paused', 'no_credits', 'active_visit_exists',
  'shake_required', 'invalid_order', 'menu_item_unavailable',
  // 05 (spec API → Error codes, 05 additions + console-admin platform.settings; approved change #16, P-4)
  'state_changed', 'visit_not_active', 'invalid_transition', 'not_refundable', 'already_refunded', 'invalid_value',
  // 11 (spec API → queue-action "New error codes (409)"; E-11 + new codes)
  'not_next', 'open_token_exists', 'not_owner', 'owner_changed',
] as const;

/** Surfaces where §10 gives the code visible copy (pin_change_required on sign-in has none: it routes to Set new PIN). */
const APPLICABLE: Record<(typeof API_CODES)[number], Surface[]> = {
  invalid_request: [...ALL, 'checkin'],
  weak_pin: ['set_pin', 'person'],
  same_as_temporary: ['set_pin'],
  invalid_name: ['center', 'person'],
  invalid_slug: ['center'],
  invalid_timezone: ['center'],
  invalid_phone: ['person'],
  invalid_role: ['person'],
  reason_required: ['center', 'person'],
  invalid: ['sign_in', 'set_pin'],
  unauthorized: [...CONSOLE, 'checkin'],
  pin_change_required: [...CONSOLE, 'checkin'],
  forbidden: CONSOLE,
  cannot_remove_self: ['person'],
  not_found: ['center', 'person'],
  method_not_allowed: [...ALL, 'checkin'],
  not_required: ['sign_in', 'set_pin'],
  slug_taken: ['center'],
  name_taken: ['center'],
  already_assigned: ['person'],
  already_removed: ['person'],
  no_change: ['center'],
  center_inactive: ['person', 'checkin'],
  idempotency_conflict: ['center', 'person', 'checkin'],
  account_conflict: ['person'],
  locked: ['sign_in', 'set_pin'],
  rate_limited: [...ALL, 'checkin'],
  error: [...ALL, 'checkin'],
  // 03 (UX §11; P-1 surfaces: member = add/rename/pause/resume/reset, ledger = grant/opening balance/void)
  consent_required: ['member'],
  already_member: ['member'],
  invalid_quantity: ['ledger'],
  invalid_order_id: ['ledger'],
  order_id_taken: ['ledger'],
  opening_balance_exists: ['ledger'],
  would_go_negative: ['ledger'],
  already_voided: ['ledger'],
  not_voidable: ['ledger'],
  // 04 (UX §11; member-facing Android surface 'checkin', approved change #30)
  center_not_found: ['checkin'],
  not_member: ['checkin'],
  membership_paused: ['checkin'],
  no_credits: ['checkin'],
  active_visit_exists: ['checkin'],
  shake_required: ['checkin'],
  invalid_order: ['checkin'],
  menu_item_unavailable: ['checkin'],
  // 05 (UX §7; staff Android surface 'queue', approved change #16). checkin gets no visible copy for
  // state_changed / visit_not_active (silent re-read, Deviation D-7). invalid_value: no 05 client (P-4, 08 adds copy).
  state_changed: ['queue'],
  visit_not_active: ['queue'],
  invalid_transition: ['queue'],
  not_refundable: ['queue'],
  already_refunded: ['queue'],
  invalid_value: [],
  // 11 A8 (spec "11-A compatibility strings"): staff Android queue. owner_changed answers only `takeover`, which no
  // 11-A client sends; its copy (takeover sheet) is 11-B.
  not_next: ['queue'],
  open_token_exists: ['queue'],
  not_owner: ['queue'],
  owner_changed: [],
};

const FULL_CTX = {
  center: 'E2E Center',
  name: 'E2E Staff',
  currentRole: 'staff',
  requestedRole: 'staff',
  viewer: 'center_admin',
  retryAfterMin: 15,
  direction: 'deactivate',
  // 03 (P-1): required by invalid_quantity / order_id_taken
  quantityKind: 'grant',
  orderId: 'E2E-ORDER-0001',
  // 04: active_visit_exists names the formatted token
  token: '012',
  // 05: state_changed names the staff pill label of the current state
  state: 'Preparing',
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

// 03 step A2 (approved change #9; UX §11, P-1; UX-AC-14, UX-AC-19 copy side).
// {name} = membership display name, {center} = the dialog's center. Throwaway member name per §13.
const M = { name: 'E2E Tmp Member', center: 'E2E Center' } as const;
const PERMISSION = "You don't have permission to do this. Reload the page to see your current access.";
const GENERIC_COPY = 'Something went wrong. Try again.';
const MEMBER_GONE = 'E2E Tmp Member is no longer on your member list at E2E Center. The page has been refreshed.';

describe('errorCopy: §11 copy per 03 code × surface', () => {
  it.each([
    ['consent_required', 'member', 'Confirm that you gave the privacy notice.'],
    ['already_member', 'member', 'This phone already belongs to a member at E2E Center.'],
    ['invalid_order_id', 'ledger', 'Enter the order ID from the receipt (up to 64 characters).'],
    ['opening_balance_exists', 'ledger', 'E2E Tmp Member already has an opening balance at E2E Center. Void it first to enter a different amount.'],
    ['already_voided', 'ledger', 'This entry was already voided.'],
    ['not_voidable', 'ledger', "This entry can't be voided."],
    // reused codes on the new surfaces
    ['reason_required', 'member', 'Enter a reason (at least 3 characters).'],
    ['reason_required', 'ledger', 'Enter a reason (at least 3 characters).'],
    ['invalid_name', 'member', 'Enter their full name (up to 80 characters).'],
    ['invalid_phone', 'member', 'Enter a 10-digit Indian mobile number.'],
    ['weak_pin', 'member', 'Choose a less obvious PIN.'],
    ['not_found', 'member', MEMBER_GONE],
    ['not_found', 'ledger', MEMBER_GONE],
    ['forbidden', 'member', PERMISSION],
    ['forbidden', 'ledger', PERMISSION],
    ['rate_limited', 'member', 'Too many changes in a short time. Wait a minute and try again.'],
    ['rate_limited', 'ledger', 'Too many changes in a short time. Wait a minute and try again.'],
    ['idempotency_conflict', 'member', 'This form changed after it was sent. Close it and try again.'],
    ['idempotency_conflict', 'ledger', 'This form changed after it was sent. Close it and try again.'],
    ['account_conflict', 'member', "We couldn't add this phone number because of an account problem. Ask support to check it (code: account conflict)."],
    ['invalid_request', 'member', GENERIC_COPY],
    ['invalid_request', 'ledger', GENERIC_COPY],
    ['error', 'member', GENERIC_COPY],
    ['error', 'ledger', GENERIC_COPY],
    ['unauthorized', 'member', 'Your access changed. Please sign in again.'],
    ['unauthorized', 'ledger', 'Your access changed. Please sign in again.'],
    ['pin_change_required', 'member', 'Your access changed. Please sign in again.'],
    ['pin_change_required', 'ledger', 'Your access changed. Please sign in again.'],
  ] as const)('%s on %s', (code, surface, copy) => {
    expect(errorCopy(code, { surface, ...M })).toBe(copy);
  });

  it('invalid_quantity: subscription (grant) vs opening balance', () => {
    expect(errorCopy('invalid_quantity', { surface: 'ledger', quantityKind: 'grant' })).toBe('Enter a whole number from 1 to 100.');
    expect(errorCopy('invalid_quantity', { surface: 'ledger', quantityKind: 'opening_balance' })).toBe(
      'Enter a whole number from 1 to 200.',
    );
  });

  it('invalid_quantity without quantityKind throws (P-1: required)', () => {
    expect(() => errorCopy('invalid_quantity', { surface: 'ledger' })).toThrow();
  });

  it('order_id_taken names the order ID and center', () => {
    expect(errorCopy('order_id_taken', { surface: 'ledger', center: 'E2E Center', orderId: 'E2E-ORDER-0001' })).toBe(
      'Order ID E2E-ORDER-0001 is already recorded at E2E Center. Check the receipt. If the earlier entry was wrong, void it first.',
    );
  });

  it('order_id_taken without orderId throws (P-1: required)', () => {
    expect(() => errorCopy('order_id_taken', { surface: 'ledger', center: 'E2E Center' })).toThrow();
  });

  it('no_change pause / resume on member', () => {
    expect(errorCopy('no_change', { surface: 'member', ...M, direction: 'pause' })).toBe(
      "E2E Tmp Member's membership is already paused.",
    );
    expect(errorCopy('no_change', { surface: 'member', ...M, direction: 'resume' })).toBe(
      "E2E Tmp Member's membership is already active.",
    );
  });

  it('no_change on member without direction throws', () => {
    expect(() => errorCopy('no_change', { surface: 'member', ...M })).toThrow();
  });

  it.each([['member'], ['ledger']] as const)('center_inactive on %s × viewer', (surface) => {
    expect(errorCopy('center_inactive', { surface, center: 'E2E Center B', viewer: 'platform_admin' })).toBe(
      'E2E Center B is inactive. Reactivate it before changing members.',
    );
    expect(errorCopy('center_inactive', { surface, center: 'E2E Center B', viewer: 'center_admin' })).toBe(
      'E2E Center B is inactive.',
    );
    expect(errorCopy('center_inactive', { surface, center: 'E2E Center B' })).toBe('E2E Center B is inactive.');
  });
});

describe('errorCopy: UX-AC-14 would_go_negative exact copy', () => {
  it('Void dialog alert names the member and center', () => {
    expect(errorCopy('would_go_negative', { surface: 'ledger', name: 'E2E Tmp Member', center: 'E2E Center' })).toBe(
      "You can't void this entry: it would take E2E Tmp Member's balance at E2E Center below 0.",
    );
  });
});

// 04 step A2 (approved change #30, stricter; UX §11 + §7 + §6, UX-AC-17 copy side, AC-26).
// Surface 'checkin' = the member's Android check-in flow; ctx center = centerName from the response or the
// membership row, token = formatToken(tokenNo). Blocked codes (§7 a, b, c, e, f) return the blocked screen's h1
// (the line that names the center; §11 gives center_inactive as exactly that h1). §5/§6 codes return the
// inline line without the "!" glyph (the glyph is rendering, as in 02/03).
const C = { center: 'E2E Center', token: '012' } as const;
const NETWORK = "We couldn't confirm your order. Your credit is only used if the order went through. Try again to check.";

describe('errorCopy: §11 copy per 04 code × checkin', () => {
  it.each([
    ['center_not_found', "We don't recognise this center"],
    ['center_inactive', "E2E Center isn't taking check-ins"],
    ['not_member', "You're not a member at E2E Center"],
    ['membership_paused', 'Paused at E2E Center'],
    ['no_credits', 'No credits left at E2E Center'],
    ['active_visit_exists', "You're already checked in at E2E Center, token 012."],
    ['shake_required', 'Choose a shake.'],
    ['invalid_order', 'Choose a tea and a shake.'],
    ['menu_item_unavailable', "That choice isn't available now. Choose another."],
    // reused codes on the new surface
    ['idempotency_conflict', 'Your order changed after it was sent. Check your choices and place it again.'],
    ['rate_limited', 'Too many changes in a short time. Wait a minute and try again.'],
    ['invalid_request', NETWORK],
    ['error', NETWORK],
    ['unauthorized', 'Your access changed. Please sign in again.'],
    ['pin_change_required', 'Your access changed. Please sign in again.'],
  ] as const)('%s on checkin', (code, copy) => {
    expect(errorCopy(code, { surface: 'checkin', ...C })).toBe(copy);
  });

  it('center names come from ctx (E2E Center B), token as formatted (1000)', () => {
    const b = { surface: 'checkin', center: 'E2E Center B', token: '1000' } as const;
    expect(errorCopy('not_member', b)).toBe("You're not a member at E2E Center B");
    expect(errorCopy('membership_paused', b)).toBe('Paused at E2E Center B');
    expect(errorCopy('no_credits', b)).toBe('No credits left at E2E Center B');
    expect(errorCopy('center_inactive', b)).toBe("E2E Center B isn't taking check-ins");
    expect(errorCopy('active_visit_exists', b)).toBe("You're already checked in at E2E Center B, token 1000.");
  });

  it('center_inactive on checkin ignores viewer (member surface, no admin copy)', () => {
    for (const viewer of ['platform_admin', 'center_admin'] as const) {
      expect(errorCopy('center_inactive', { surface: 'checkin', center: 'E2E Center', viewer })).toBe(
        "E2E Center isn't taking check-ins",
      );
    }
  });
});

// 05 step A3 (approved change #16; UX §7, UX-AC-19 copy side; P-4, P-5 / Deviation D-7).
// Surface 'queue' = staff Android (card, cancel/refund sheet, Not served); ctx token = formatToken(tokenNo),
// center = center name, state = staffOrderStateLabel(kind, currentState).label. state_changed: with ctx.state →
// "Already updated on another phone. Now: {state}."; without it (the order left the tab, so no staff label) →
// "Already done on another phone." Codes UX §7 lists under "others" (and invalid_transition, a client bug) →
// "We couldn't confirm this change. Try again to check." (the card adds the "!" glyph, as in 02–04).
const Q = { center: 'E2E Center', token: '012' } as const;
const Q_RETRY = "We couldn't confirm this change. Try again to check.";

describe('errorCopy: UX §7 copy per 05 code × queue', () => {
  it.each([
    ['visit_not_active', 'This visit has already ended. Nothing was changed.'],
    ['already_refunded', "This visit's credit was already refunded."],
    ['not_refundable', "The shake was served, so this visit can't be refunded here."],
    ['invalid_transition', Q_RETRY],
    // reused codes on the new surface
    ['not_found', "Token 012 isn't in the queue any more."],
    ['reason_required', 'Choose a reason.'],
    ['center_inactive', 'E2E Center is turned off'],
    ['rate_limited', 'Too many changes in a short time. Wait a minute and try again.'],
    ['idempotency_conflict', Q_RETRY],
    ['invalid_request', Q_RETRY],
    ['error', Q_RETRY],
    ['unauthorized', 'Your access changed. Please sign in again.'],
    ['pin_change_required', 'Your access changed. Please sign in again.'],
  ] as const)('%s on queue', (code, copy) => {
    expect(errorCopy(code, { surface: 'queue', ...Q })).toBe(copy);
  });

  it('state_changed with the current staff state → "Already updated on another phone. Now: {state}."', () => {
    expect(errorCopy('state_changed', { surface: 'queue', ...Q, state: 'Preparing' })).toBe(
      'Already updated on another phone. Now: Preparing.',
    );
    expect(errorCopy('state_changed', { surface: 'queue', ...Q, state: 'Served, drinking' })).toBe(
      'Already updated on another phone. Now: Served, drinking.',
    );
  });

  it('state_changed without a state (order left the tab) → "Already done on another phone."', () => {
    expect(errorCopy('state_changed', { surface: 'queue', ...Q })).toBe('Already done on another phone.');
  });

  it('token and center come from ctx (1000, E2E Center B)', () => {
    const b = { surface: 'queue', center: 'E2E Center B', token: '1000' } as const;
    expect(errorCopy('not_found', b)).toBe("Token 1000 isn't in the queue any more.");
    expect(errorCopy('center_inactive', b)).toBe('E2E Center B is turned off');
  });

  it('center_inactive on queue ignores viewer', () => {
    for (const viewer of ['platform_admin', 'center_admin'] as const) {
      expect(errorCopy('center_inactive', { surface: 'queue', center: 'E2E Center', viewer })).toBe('E2E Center is turned off');
    }
  });

  it('existing surfaces keep their copy for the reused codes (reason_required, not_found, center_inactive)', () => {
    expect(errorCopy('reason_required', { surface: 'center' })).toBe('Enter a reason (at least 3 characters).');
    expect(errorCopy('not_found', { surface: 'center' })).toBe('Center not found.');
    expect(errorCopy('center_inactive', { surface: 'checkin', center: 'E2E Center' })).toBe("E2E Center isn't taking check-ins");
  });
});

describe('errorCopy: 05 codes outside their surface → generic copy, no throw (P-4, P-5 / D-7)', () => {
  const GENERIC = 'Something went wrong. Try again.';
  it.each([['console'], ['center'], ['person'], ['member'], ['ledger']] as const)('invalid_value on %s', (surface) => {
    expect(errorCopy('invalid_value', { surface })).toBe(GENERIC);
  });
  it.each([['state_changed'], ['visit_not_active']] as const)('%s on checkin (silent re-read; no visible copy)', (code) => {
    expect(errorCopy(code, { surface: 'checkin', center: 'E2E Center' })).toBe(GENERIC);
  });
});

// 11 A8 (spec API → "11-A compatibility strings", C-3, C-4; ux §2g refusal table; E-11 + new codes).
// Contract (tester, A8) — ctx fields on surface 'queue':
//   - not_next: ctx.token = formatToken(refusal tokenNo) (the OLDER token) → "Token {token} is older. Start it first."
//   - open_token_exists: ctx.otherCenter = the refusal's `centerName` when its `centerId` is not this Queue's centre →
//     "Finish your token at {otherCenter} first."; else ctx.token = formatToken(refusal tokenNo) (the caller's own open
//     token) → "Finish token {token} first."; neither (the five keys null, race path) → "Finish your open token
//     first." (C-4 fallback). otherCenter wins over token.
//   - not_owner: ctx.token (required) + ctx.ownerName (from the re-read; optional) → "Token {token} was taken over by
//     {ownerName}." / "Token {token} was taken over by another staff member."
//   - state_changed on queue with ctx.ownerName (a Start the re-read shows started by someone else) → "Already started
//     by {ownerName}."; without ownerName the 05 copy is unchanged (pinned above).
describe('errorCopy: 11-A compat refusal copy on queue', () => {
  it('not_next → "Token {oldest} is older. Start it first."', () => {
    expect(errorCopy('not_next', { surface: 'queue', token: '011' })).toBe('Token 011 is older. Start it first.');
    expect(errorCopy('not_next', { surface: 'queue', token: '1000' })).toBe('Token 1000 is older. Start it first.');
  });

  // 11 B2 — A13 reviewer nit N-1: `not_next` whose refusal carries no token (tokenNo null: the older queued order is
  // from an earlier service day) must not throw. ux/spec give no fallback copy, so it is the generic line (owner default,
  // standing instruction 22 Dec 23:09; same rule as A8's `owner_changed`: a code without client copy → the generic line).
  it('not_next without a token → the generic line, never a throw (N-1)', () => {
    expect(() => errorCopy('not_next', { surface: 'queue' })).not.toThrow();
    expect(errorCopy('not_next', { surface: 'queue' })).toBe('Something went wrong. Try again.');
    expect(errorCopy('not_next', { surface: 'queue', center: 'E2E Center' })).toBe('Something went wrong. Try again.');
  });

  it('open_token_exists: same centre → "Finish token {mine} first."', () => {
    expect(errorCopy('open_token_exists', { surface: 'queue', token: '012', center: 'E2E Center' })).toBe('Finish token 012 first.');
  });

  it('open_token_exists: other centre → "Finish your token at {center} first." (otherCenter wins over token)', () => {
    expect(errorCopy('open_token_exists', { surface: 'queue', otherCenter: 'E2E Center B' })).toBe(
      'Finish your token at E2E Center B first.',
    );
    expect(
      errorCopy('open_token_exists', { surface: 'queue', token: '012', center: 'E2E Center', otherCenter: 'E2E Center B' }),
    ).toBe('Finish your token at E2E Center B first.');
  });

  it('open_token_exists: keys null (race) → "Finish your open token first." (C-4), never a throw', () => {
    expect(errorCopy('open_token_exists', { surface: 'queue' })).toBe('Finish your open token first.');
    expect(errorCopy('open_token_exists', { surface: 'queue', center: 'E2E Center' })).toBe('Finish your open token first.');
  });

  it('not_owner → "Token {token} was taken over by {name}." / "… by another staff member."', () => {
    expect(errorCopy('not_owner', { surface: 'queue', token: '012', ownerName: 'E2E Staff B' })).toBe(
      'Token 012 was taken over by E2E Staff B.',
    );
    expect(errorCopy('not_owner', { surface: 'queue', token: '012' })).toBe('Token 012 was taken over by another staff member.');
  });

  it('state_changed with ownerName → "Already started by {name}."; the 05 copy is unchanged without it', () => {
    expect(errorCopy('state_changed', { surface: 'queue', ...Q, ownerName: 'E2E Staff B' })).toBe('Already started by E2E Staff B.');
    expect(errorCopy('state_changed', { surface: 'queue', ...Q, state: 'Preparing', ownerName: 'E2E Staff B' })).toBe(
      'Already started by E2E Staff B.',
    );
    expect(errorCopy('state_changed', { surface: 'queue', ...Q, state: 'Preparing' })).toBe(
      'Already updated on another phone. Now: Preparing.',
    );
    expect(errorCopy('state_changed', { surface: 'queue', ...Q })).toBe('Already done on another phone.');
  });

  it('the 11 codes outside the queue surface → generic copy, no throw; state_changed elsewhere ignores ownerName', () => {
    const GENERIC = 'Something went wrong. Try again.';
    for (const code of ['not_next', 'open_token_exists', 'not_owner', 'owner_changed'] as const) {
      for (const surface of ['console', 'center', 'person', 'member', 'ledger', 'checkin'] as const) {
        expect(errorCopy(code, { surface, token: '012', center: 'E2E Center' })).toBe(GENERIC);
      }
    }
    expect(errorCopy('state_changed', { surface: 'checkin', center: 'E2E Center', ownerName: 'E2E Staff B' })).toBe(GENERIC);
  });
});

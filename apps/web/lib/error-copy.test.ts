// 02 step 3 (UX-AC-25, copy source): the web console gets every UX §10 string from @wp/domain errorCopy,
// so codes that cannot be reached end to end are still checked here. Reachable codes are also covered
// in Playwright error-copy.spec.ts (step 32).
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, errorCopy } from '@wp/domain';

type Ctx = Parameters<typeof errorCopy>[1];
type Row = { code: (typeof ERROR_CODES)[number]; ctx: Ctx; copy: string };

const center = 'E2E Center';
const name = 'E2E Staff';
const member = 'E2E Tmp Member';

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

/**
 * 03 spec.md UX §11, one row per new 03 code × §11 variant (literal copy; intentional test change #11,
 * owner 3 Dec 2026). Keeps the coverage check below exhaustive over every ERROR_CODES member.
 */
const SECTION_11: Row[] = [
  { code: 'consent_required', ctx: { surface: 'member' }, copy: 'Confirm that you gave the privacy notice.' },
  { code: 'already_member', ctx: { surface: 'member', center }, copy: 'This phone already belongs to a member at E2E Center.' },
  { code: 'invalid_quantity', ctx: { surface: 'ledger', quantityKind: 'grant' }, copy: 'Enter a whole number from 1 to 100.' },
  { code: 'invalid_quantity', ctx: { surface: 'ledger', quantityKind: 'opening_balance' }, copy: 'Enter a whole number from 1 to 200.' },
  { code: 'invalid_order_id', ctx: { surface: 'ledger' }, copy: 'Enter the order ID from the receipt (up to 64 characters).' },
  {
    code: 'order_id_taken',
    ctx: { surface: 'ledger', center, orderId: 'E2E-ORD-0001' },
    copy: 'Order ID E2E-ORD-0001 is already recorded at E2E Center. Check the receipt. If the earlier entry was wrong, void it first.',
  },
  {
    code: 'opening_balance_exists',
    ctx: { surface: 'ledger', center, name: member },
    copy: 'E2E Tmp Member already has an opening balance at E2E Center. Void it first to enter a different amount.',
  },
  {
    code: 'would_go_negative',
    ctx: { surface: 'ledger', center, name: member },
    copy: "You can't void this entry: it would take E2E Tmp Member's balance at E2E Center below 0.",
  },
  { code: 'already_voided', ctx: { surface: 'ledger' }, copy: 'This entry was already voided.' },
  { code: 'not_voidable', ctx: { surface: 'ledger' }, copy: "This entry can't be voided." },
];

/**
 * 04 spec.md UX §11 (+ §7 h1, §5/§6 lines), one row per 04 code × surface 'checkin' (literal copy; intentional
 * test change #31, owner 6 Dec 2026, stricter). Keeps the coverage check below exhaustive over every ERROR_CODES member.
 */
const SECTION_12: Row[] = [
  { code: 'center_not_found', ctx: { surface: 'checkin' }, copy: "We don't recognise this center" },
  { code: 'center_inactive', ctx: { surface: 'checkin', center }, copy: "E2E Center isn't taking check-ins" },
  { code: 'not_member', ctx: { surface: 'checkin', center }, copy: "You're not a member at E2E Center" },
  { code: 'membership_paused', ctx: { surface: 'checkin', center }, copy: 'Paused at E2E Center' },
  { code: 'no_credits', ctx: { surface: 'checkin', center }, copy: 'No credits left at E2E Center' },
  {
    code: 'active_visit_exists',
    ctx: { surface: 'checkin', center, token: '012' },
    copy: "You're already checked in at E2E Center, token 012.",
  },
  { code: 'shake_required', ctx: { surface: 'checkin' }, copy: 'Choose a shake.' },
  { code: 'invalid_order', ctx: { surface: 'checkin' }, copy: 'Choose a tea and a shake.' },
  { code: 'menu_item_unavailable', ctx: { surface: 'checkin' }, copy: "That choice isn't available now. Choose another." },
];

/**
 * 05 spec.md UX §7, one row per 05 code (literal copy; intentional test change #16, owner 9 Dec 2026; architect N-4).
 * invalid_value (console-admin platform.settings) has no 05 client copy yet (08 edit form), so the console gets
 * the generic copy (P-4). The 5 queue codes use the staff Android surface 'queue'. Keeps the coverage check
 * below exhaustive over every ERROR_CODES member.
 */
const SECTION_13: Row[] = [
  { code: 'invalid_value', ctx: { surface: 'console' }, copy: 'Something went wrong. Try again.' },
  {
    code: 'state_changed',
    ctx: { surface: 'queue', center, token: '012', state: 'Preparing' },
    copy: 'Already updated on another phone. Now: Preparing.',
  },
  { code: 'state_changed', ctx: { surface: 'queue', center, token: '012' }, copy: 'Already done on another phone.' },
  { code: 'visit_not_active', ctx: { surface: 'queue', center, token: '012' }, copy: 'This visit has already ended. Nothing was changed.' },
  { code: 'already_refunded', ctx: { surface: 'queue', center, token: '012' }, copy: "This visit's credit was already refunded." },
  {
    code: 'not_refundable',
    ctx: { surface: 'queue', center, token: '012' },
    copy: "The shake was served, so this visit can't be refunded here.",
  },
  {
    code: 'invalid_transition',
    ctx: { surface: 'queue', center, token: '012' },
    copy: "We couldn't confirm this change. Try again to check.",
  },
];

/**
 * 11 spec API → "11-A compatibility strings" (queue-action new 409 codes; A8, L-1 miss, owner default 23 Dec). The
 * three 11-A refusal codes use the staff Android surface 'queue' with the spec's exact copy. owner_changed answers
 * only `takeover`, which no 11-A client sends and the spec gives no console copy for, so the console gets the
 * generic line (the 05 rule for codes without client copy, as invalid_value). Keeps the coverage check below
 * exhaustive over every ERROR_CODES member.
 */
const SECTION_14: Row[] = [
  { code: 'not_next', ctx: { surface: 'queue', center, token: '011' }, copy: 'Token 011 is older. Start it first.' },
  { code: 'open_token_exists', ctx: { surface: 'queue', center, token: '012' }, copy: 'Finish token 012 first.' },
  { code: 'open_token_exists', ctx: { surface: 'queue', center }, copy: 'Finish your open token first.' },
  { code: 'not_owner', ctx: { surface: 'queue', center, token: '012' }, copy: 'Token 012 was taken over by another staff member.' },
  { code: 'owner_changed', ctx: { surface: 'console' }, copy: 'Something went wrong. Try again.' },
];

const ALL_ROWS: Row[] = [...SECTION_10, ...SECTION_11, ...SECTION_12, ...SECTION_13, ...SECTION_14];

describe('UX-AC-25: §10 copy from @wp/domain errorCopy', () => {
  it('every ERROR_CODES member has a §10 row', () => {
    expect(Array.isArray(ERROR_CODES)).toBe(true);
    const covered = new Set(ALL_ROWS.map((r) => r.code));
    expect(ERROR_CODES.filter((c) => !covered.has(c))).toEqual([]);
  });

  it.each(ALL_ROWS.map((r) => [r.code, r.ctx.surface, r] as const))('%s on %s', (_code, _surface, r) => {
    expect(errorCopy(r.code, r.ctx)).toBe(r.copy);
  });

  it('the /login access-changed notice has a single source', () => {
    expect(errorCopy('unauthorized', { surface: 'console' })).toBe('Your access changed. Please sign in again.');
  });
});

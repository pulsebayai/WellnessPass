import { describe, expect, it } from 'vitest';
import { maskPhoneIN, normalizePhoneIN } from './phone';

describe('normalizePhoneIN', () => {
  it.each([
    ['9000000001', '+919000000001'],
    ['+91 90000 00001', '+919000000001'],
    ['+919000000001', '+919000000001'],
    ['09000000001', '+919000000001'],
    ['91 9000000001', '+919000000001'],
    ['  90000-00001 ', '+919000000001'],
    ['6123456789', '+916123456789'],
  ])('normalises %s', (input, expected) => {
    expect(normalizePhoneIN(input)).toEqual({ ok: true, e164: expected });
  });

  it.each(['', '12345', '5123456789', '90000000011', '+1 4155550100', 'abcdefghij', '+91 0000000000'])(
    'rejects %s',
    (input) => {
      expect(normalizePhoneIN(input)).toEqual({ ok: false, error: 'invalid_phone' });
    },
  );
});

// 02 step 3 (FR-9, AC-34): masked phone for lists; only the last 4 digits are shown.
describe('maskPhoneIN', () => {
  it('maskPhoneIN keeps only the last 4 digits', () => {
    expect(maskPhoneIN('+919000000002')).toBe('+91 \u2022\u2022\u2022\u2022\u2022\u2022 0002');
    expect(maskPhoneIN('+919000000002')).toBe('+91 •••••• 0002');
    expect(maskPhoneIN('+919000012345')).toBe('+91 •••••• 2345');
  });

  it.each(['9000000002', '', '+15551234567'])('maskPhoneIN returns ••• for non-E.164 input (%j)', (input) => {
    expect(maskPhoneIN(input)).toBe('•••');
  });
});

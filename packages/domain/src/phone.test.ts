import { describe, expect, it } from 'vitest';
import { normalizePhoneIN } from './phone';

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

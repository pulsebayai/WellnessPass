import { describe, expect, it } from 'vitest';
import { isValidPin } from './pin';

describe('isValidPin', () => {
  it.each(['482915', '103948', '907316'])('accepts %s', (pin) => expect(isValidPin(pin)).toBe(true));
  it.each([
    ['', 'empty'],
    ['12345', 'too short'],
    ['1234567', 'too long'],
    ['12a456', 'non-digit'],
    ['000000', 'all same'],
    ['111111', 'all same'],
    ['123456', 'ascending run'],
    ['654321', 'descending run'],
    [' 48291', 'whitespace'],
  ])('rejects %s (%s)', (pin) => expect(isValidPin(pin)).toBe(false));
});

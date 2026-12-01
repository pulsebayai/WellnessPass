import { describe, expect, it, vi } from 'vitest';
import { isValidPin, suggestPin } from './pin';
import pinSource from './pin.ts?raw';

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

// 02 step 3 (FR-9, owner R4): temporary PIN suggestion. Contract: one draw per candidate,
// randomInt(1_000_000) → 0..999999, zero-padded to 6 digits, first candidate passing isValidPin wins.
describe('suggestPin', () => {
  it('suggestPin returns the first valid PIN from an injected source', () => {
    const draws = [111111, 123456, 482915];
    const randomInt = vi.fn((max: number) => {
      expect(max).toBe(1_000_000);
      const d = draws.shift();
      if (d === undefined) throw new Error('drew more than 3 times');
      return d;
    });
    expect(suggestPin(randomInt)).toBe('482915');
    expect(randomInt).toHaveBeenCalledTimes(3);
  });

  it('suggestPin zero-pads a small draw to 6 digits', () => {
    expect(suggestPin(() => 4829)).toBe('004829');
  });

  it('suggestPin default source: 1 000 draws all pass isValidPin', () => {
    for (let i = 0; i < 1000; i++) {
      const pin = suggestPin();
      expect(pin).toMatch(/^\d{6}$/);
      expect(isValidPin(pin)).toBe(true);
    }
  });

  it('pin.ts never calls Math.random', () => {
    expect(pinSource.length).toBeGreaterThan(0);
    expect(pinSource).not.toMatch(/Math\.random/);
  });
});

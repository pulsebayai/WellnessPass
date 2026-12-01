// 02 step 3 (FR-9, AC-3 domain side): center identifier rule shared by browser, console-admin (Deno copy) and the M1 check.
// The RESERVED_SLUGS ↔ M1 migration comparison (step 4, T-4) is at the end of this file.
import { describe, expect, it } from 'vitest';
import { RESERVED_SLUGS, isValidCenterSlug, slugify } from './slug';

describe('isValidCenterSlug', () => {
  it.each([
    ['ab', 2, false],
    ['abc', 3, true],
    ['a'.repeat(40), 40, true],
    ['a'.repeat(41), 41, false],
  ])('length: %s (%i chars) → %s', (slug, _len, ok) => {
    expect(isValidCenterSlug(slug)).toBe(ok);
  });

  it.each(['e2e-center', 'e2e-center-b', 'lawspet-2', 'a1b'])('accepts %s', (slug) => {
    expect(isValidCenterSlug(slug)).toBe(true);
  });

  it.each([
    ['E2E-center', 'uppercase'],
    ['a--b', 'double hyphen'],
    ['-abc', 'leading hyphen'],
    ['abc-', 'trailing hyphen'],
    ['ab c', 'space'],
    ['café', 'non-ascii'],
    ['ab_c', 'underscore'],
    ['', 'empty'],
  ])('rejects %s (%s)', (slug) => {
    expect(isValidCenterSlug(slug)).toBe(false);
  });

  it('RESERVED_SLUGS is the P-1 list (same as the M1 check)', () => {
    expect([...RESERVED_SLUGS]).toEqual(['demo', 'admin', 'api', 'console', 'login', 'tv', 'new']);
  });

  it.each([...RESERVED_SLUGS])('reserved slug %s → false', (slug) => {
    expect(isValidCenterSlug(slug)).toBe(false);
  });

  it('demo is reserved', () => {
    expect(isValidCenterSlug('demo')).toBe(false);
  });
});

describe('slugify', () => {
  it("'E2E Center Two' → 'e2e-center-two'", () => {
    expect(slugify('E2E Center Two')).toBe('e2e-center-two');
  });

  it("diacritics: 'Café Lawspet' → 'cafe-lawspet'", () => {
    expect(slugify('Café Lawspet')).toBe('cafe-lawspet');
  });

  it('punctuation runs collapse to one -', () => {
    expect(slugify('Center & Co. (Main)')).toBe('center-co-main');
    expect(slugify('Hello,  --  World!!')).toBe('hello-world');
    expect(slugify('  --Lawspet--  ')).toBe('lawspet');
  });

  it('60-char name cut to ≤ 40 with no trailing -', () => {
    const name = `${'a'.repeat(39)} ${'b'.repeat(20)}`; // 60 chars; the 40th slug char would be '-'
    expect(name).toHaveLength(60);
    const s = slugify(name);
    expect(s.length).toBeLessThanOrEqual(40);
    expect(s.endsWith('-')).toBe(false);
    expect(s).toBe('a'.repeat(39));
    expect(isValidCenterSlug(s)).toBe(true);
  });

  it('slugify of a 2–80 char test name yields a valid slug', () => {
    for (const name of ['E2E Tmp 1', 'E2E Center Two', 'Café Lawspet', 'E2E Tmp run-42 7']) {
      expect(isValidCenterSlug(slugify(name))).toBe(true);
    }
  });
});

// 02 step 4 (P-1 ruling, T-4): the domain list and the DB check must be the same set. Reads the M1 migration
// (dynamic `?raw` import, so only this case fails while the file is missing).
describe('RESERVED_SLUGS ↔ M1 migration', () => {
  it('RESERVED_SLUGS equals the M1 slug check list', async () => {
    const { default: sql } = await import('../../../supabase/migrations/20261201000001_centers_roles.sql?raw');
    const m = /slug\s+not\s+in\s*\(([^)]*)\)/i.exec(sql);
    expect(m, 'M1 has a `slug not in (…)` check').not.toBeNull();
    const fromSql = (m?.[1] ?? '')
      .split(',')
      .map((s) => s.trim().replace(/^'(.*)'$/, '$1'))
      .filter((s) => s.length > 0);
    expect(new Set(fromSql).size).toBe(fromSql.length);
    expect([...fromSql].sort()).toEqual([...RESERVED_SLUGS].sort());
  });
});

// 12 S5 (batch W-LIB; plan S5 interfaces + Architect review I-4; spec API §4, Test strategy §6; ux.md §3a, §3d, §4, §6).
// `apps/web/lib/platform-admins.ts` (pure, web-local; owner decision 4 (a), ruling C-2: `packages/domain` untouched):
//   PLATFORM_ADMINS_MAX = 3
//   PLATFORM_ADMIN_LOCAL_CODES = ['already_platform_admin','platform_admin_cap','last_platform_admin','cannot_reset_self']
//   platformAdminErrorCopy(code, ctx) — ux §6 A-18, A-19, R-5, R-6 (`not_found` on the platform surface), S-5; every
//     other code → `@wp/domain` errorCopy unchanged. The ux's "existing" strings for the reused codes (§3a/§3d/§4a/§4b:
//     "Enter their full name (up to 80 characters).", "{name} was already removed.", …) are errorCopy's `person`
//     surface, so delegation is compared against errorCopy(code, {surface:'person', name}).
//   isValidPlatformAdminReason(s) (trim 3–200), isValidPlatformAdminName(s) (trim 2–80),
//   platformAdminPhoneE164(s) (normalizePhoneIN; null when invalid); PIN: `@wp/domain` isValidPin, no wrapper.
// Every expected string is typed here from ux.md §6, never imported from the module.
//
// Loading (06 W1 rule): non-literal specifier + local type, so `typecheck` and `next build` stay green before the
// module exists; every test calls `load()` and fails alone with "Cannot find module '@/lib/platform-admins'" until
// the builder's pass.
import { describe, expect, it } from 'vitest';
import { errorCopy, normalizePhoneIN, type ErrorCode } from '@wp/domain';

type PlatformAdminCopyContext = { name?: string };
type PlatformAdminsModule = {
  PLATFORM_ADMINS_MAX: number;
  PLATFORM_ADMIN_LOCAL_CODES: readonly string[];
  platformAdminErrorCopy(code: string, ctx: PlatformAdminCopyContext): string;
  isValidPlatformAdminReason(s: string): boolean;
  isValidPlatformAdminName(s: string): boolean;
  platformAdminPhoneE164(s: string): string | null;
};
const MODULE: string = '@/lib/platform-admins';
async function load(): Promise<PlatformAdminsModule> {
  return (await import(/* @vite-ignore */ MODULE)) as PlatformAdminsModule;
}

const NAME = 'E2E Tmp PA 1';

describe('platform admin limits and local codes (spec API §4)', () => {
  it('PLATFORM_ADMINS_MAX is 3', async () => {
    const { PLATFORM_ADMINS_MAX } = await load();
    expect(PLATFORM_ADMINS_MAX).toBe(3);
  });

  it('PLATFORM_ADMIN_LOCAL_CODES is exactly the four codes, in this order', async () => {
    const { PLATFORM_ADMIN_LOCAL_CODES } = await load();
    expect([...PLATFORM_ADMIN_LOCAL_CODES]).toEqual([
      'already_platform_admin',
      'platform_admin_cap',
      'last_platform_admin',
      'cannot_reset_self',
    ]);
  });
});

describe('platformAdminErrorCopy: new copy (ux §6 A-18, A-19, R-5, R-6, S-5)', () => {
  it('A-18 already_platform_admin', async () => {
    const { platformAdminErrorCopy } = await load();
    expect(platformAdminErrorCopy('already_platform_admin', { name: NAME })).toBe('This phone already belongs to a platform admin.');
  });

  it('A-19 platform_admin_cap', async () => {
    const { platformAdminErrorCopy } = await load();
    expect(platformAdminErrorCopy('platform_admin_cap', { name: NAME })).toBe(
      'There are already 3 platform admins. Remove one before adding another.',
    );
  });

  it('R-5 last_platform_admin', async () => {
    const { platformAdminErrorCopy } = await load();
    expect(platformAdminErrorCopy('last_platform_admin', { name: NAME })).toBe("You can't remove the last platform admin.");
  });

  it('S-5 cannot_reset_self', async () => {
    const { platformAdminErrorCopy } = await load();
    expect(platformAdminErrorCopy('cannot_reset_self', { name: NAME })).toBe(
      "You can't reset your own PIN here. Ask another platform admin.",
    );
  });

  it('R-6 not_found on the platform surface names the person ({name})', async () => {
    const { platformAdminErrorCopy } = await load();
    expect(platformAdminErrorCopy('not_found', { name: NAME })).toBe(
      'E2E Tmp PA 1 is no longer a platform admin. The list has been refreshed.',
    );
    expect(platformAdminErrorCopy('not_found', { name: 'Another Admin' })).toBe(
      'Another Admin is no longer a platform admin. The list has been refreshed.',
    );
  });

  it('the new strings carry no "!" glyph (the page adds it, aria-hidden) and no code name', async () => {
    const { platformAdminErrorCopy, PLATFORM_ADMIN_LOCAL_CODES } = await load();
    for (const code of [...PLATFORM_ADMIN_LOCAL_CODES, 'not_found']) {
      const out = platformAdminErrorCopy(code, { name: NAME });
      expect(out.startsWith('!'), code).toBe(false);
      expect(out.includes('_'), `${code}: ${out}`).toBe(false);
    }
  });
});

describe('platformAdminErrorCopy: every other code delegates to @wp/domain errorCopy unchanged (spec API §4)', () => {
  // The reused codes of spec API §1 (except not_found, which R-6 overrides on this surface).
  const REUSED: ErrorCode[] = [
    'invalid_request',
    'reason_required',
    'invalid_phone',
    'invalid_name',
    'weak_pin',
    'forbidden',
    'pin_change_required',
    'cannot_remove_self',
    'already_removed',
    'idempotency_conflict',
    'account_conflict',
    'rate_limited',
    'unauthorized',
    'error',
  ];

  for (const code of REUSED) {
    it(`${code} → errorCopy(${code}, {surface: 'person', name}) byte-identical`, async () => {
      const { platformAdminErrorCopy } = await load();
      expect(platformAdminErrorCopy(code, { name: NAME })).toBe(errorCopy(code, { surface: 'person', name: NAME }));
    });
  }

  it('the ux "existing" strings come through (§3a, §3d, §4a)', async () => {
    const { platformAdminErrorCopy } = await load();
    expect(platformAdminErrorCopy('invalid_name', { name: NAME })).toBe('Enter their full name (up to 80 characters).');
    expect(platformAdminErrorCopy('invalid_phone', { name: NAME })).toBe('Enter a 10-digit Indian mobile number.');
    expect(platformAdminErrorCopy('weak_pin', { name: NAME })).toBe('Choose a less obvious PIN.');
    expect(platformAdminErrorCopy('reason_required', { name: NAME })).toBe('Enter a reason (at least 3 characters).');
    expect(platformAdminErrorCopy('cannot_remove_self', { name: NAME })).toBe(
      "You can't remove your own access. Ask a platform admin.",
    );
    expect(platformAdminErrorCopy('already_removed', { name: NAME })).toBe('E2E Tmp PA 1 was already removed.');
    expect(platformAdminErrorCopy('forbidden', { name: NAME })).toBe(
      "You don't have permission to do this. Reload the page to see your current access.",
    );
    expect(platformAdminErrorCopy('rate_limited', { name: NAME })).toBe(
      'Too many changes in a short time. Wait a minute and try again.',
    );
    expect(platformAdminErrorCopy('idempotency_conflict', { name: NAME })).toBe(
      'This form changed after it was sent. Close it and try again.',
    );
    expect(platformAdminErrorCopy('error', { name: NAME })).toBe('Something went wrong. Try again.');
  });

  it('a look-alike of a local code is not given local copy (exact match only)', async () => {
    const { platformAdminErrorCopy } = await load();
    for (const code of ['platform_admin_caps', 'Last_platform_admin', 'already_platform_admin ']) {
      expect(platformAdminErrorCopy(code as never, { name: NAME }), code).not.toBe('This phone already belongs to a platform admin.');
      expect(platformAdminErrorCopy(code as never, { name: NAME }), code).not.toBe(
        'There are already 3 platform admins. Remove one before adding another.',
      );
      expect(platformAdminErrorCopy(code as never, { name: NAME }), code).not.toBe("You can't remove the last platform admin.");
    }
  });
});

describe('shared validation (Architect review I-4 export names)', () => {
  it('isValidPlatformAdminReason: 3–200 characters after trim', async () => {
    const { isValidPlatformAdminReason } = await load();
    for (const ok of ['abc', '  abc  ', 'Second admin for cover', 'a'.repeat(200), ` ${'a'.repeat(200)} `, 'a b']) {
      expect(isValidPlatformAdminReason(ok), JSON.stringify(ok)).toBe(true);
    }
    for (const bad of ['', '   ', 'ab', '  ab  ', '\n\t ', 'a'.repeat(201), ` ${'a'.repeat(201)}`]) {
      expect(isValidPlatformAdminReason(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('isValidPlatformAdminName: 2–80 characters after trim', async () => {
    const { isValidPlatformAdminName } = await load();
    for (const ok of ['Al', '  Al  ', 'E2E Tmp PA 1', 'a'.repeat(80), ` ${'a'.repeat(80)} `]) {
      expect(isValidPlatformAdminName(ok), JSON.stringify(ok)).toBe(true);
    }
    for (const bad of ['', '   ', 'A', '  A  ', 'a'.repeat(81), ` ${'a'.repeat(81)}`]) {
      expect(isValidPlatformAdminName(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('platformAdminPhoneE164: normalizePhoneIN result, E.164 when valid', async () => {
    const { platformAdminPhoneE164 } = await load();
    for (const input of ['9000051001', '+91 90000 51001', '+919000051001', '919000051001', '09000051001', '90000-51001']) {
      expect(platformAdminPhoneE164(input), input).toBe('+919000051001');
    }
  });

  it('platformAdminPhoneE164: null when normalizePhoneIN refuses (never a partial value)', async () => {
    const { platformAdminPhoneE164 } = await load();
    for (const input of ['', '12345', '900005100', '90000510011', '5000051001', '+15550001234', '+91 5000051001', 'abcdefghij']) {
      expect(normalizePhoneIN(input).ok, `precondition: ${input} invalid`).toBe(false);
      expect(platformAdminPhoneE164(input), input).toBeNull();
    }
  });

  it('no PIN wrapper is exported (PIN rule = @wp/domain isValidPin directly)', async () => {
    const mod = (await load()) as unknown as Record<string, unknown>;
    expect(Object.keys(mod).filter((k) => /pin/i.test(k) && k !== 'platformAdminErrorCopy')).toEqual([]);
  });
});

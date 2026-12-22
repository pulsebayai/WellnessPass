// 08-B step B6 (batch W1; plan-08b B6; spec-08b.md API §4 "Copy"; ux-08b.md §7 copy deck, §2a 3 notice joins,
// §2a 5 / §3d `menu_full` sentence (UX-AC-B20), §3d result table; Test strategy §3a rows B4, B11, B12, B15, B20).
// `apps/web/lib/menu-copy.ts` (web-local, pure): the per-kind words, the list join and the per-code copy the editor and
// dialogs show. Interface pinned here (plan B6 names `menuErrorCopy(code)`, kind words and `joinKinds`; the tester
// fixes the exact shape so W2 can be drafted against it):
//   MENU_KIND_WORDS: Record<MenuItemKind, { heading: string; singular: string; plural: string }>
//   joinKinds(words: readonly string[]): string                      — "A" / "A and B" / "A, B and C"
//   menuFullCopy(kind): string                                       — §7 menu.full (UX-AC-B20)
//   nameTakenCopy(kind, name, isActive): string                      — §3a duplicate copy (active / inactive)
//   menuErrorCopy(code, ctx: { kind, centerName, role }): string     — §3d answers by code; unknown → the generic line
// Copy is typed from ux-08b.md §7, never imported from source. Curly quotes and the ellipsis are not used here.
// Loading (06 W1 rule): non-literal specifier + local type; each test fails alone with
// "Cannot find module '@/lib/menu-copy'" from `load()` until B6's builder pass.
import { describe, expect, it } from 'vitest';

type MenuItemKind = 'tea_flavor' | 'tea_temperature' | 'shake' | 'shake_ice';
type Role = 'center_admin' | 'platform_admin';
type CopyModule = {
  MENU_KIND_WORDS: Record<MenuItemKind, { heading: string; singular: string; plural: string }>;
  joinKinds(words: readonly string[]): string;
  menuFullCopy(kind: MenuItemKind): string;
  nameTakenCopy(kind: MenuItemKind, name: string, isActive: boolean): string;
  menuErrorCopy(code: string, ctx: { kind: MenuItemKind; centerName: string; role: Role }): string;
};
const COPY_MODULE: string = '@/lib/menu-copy';
async function load(): Promise<CopyModule> {
  return (await import(/* @vite-ignore */ COPY_MODULE)) as CopyModule;
}

const KINDS: MenuItemKind[] = ['tea_flavor', 'tea_temperature', 'shake', 'shake_ice'];
const WORDS: Record<MenuItemKind, { heading: string; singular: string; plural: string }> = {
  tea_flavor: { heading: 'Tea flavors', singular: 'tea flavor', plural: 'tea flavors' },
  tea_temperature: { heading: 'Tea temperatures', singular: 'tea temperature', plural: 'tea temperatures' },
  shake: { heading: 'Shakes', singular: 'shake', plural: 'shakes' },
  shake_ice: { heading: 'Shake ice', singular: 'ice option', plural: 'ice options' }, // 10 ux §6 I15
};
const CENTER = 'E2E Center';
const ctx = (kind: MenuItemKind, role: Role = 'center_admin') => ({ kind, centerName: CENTER, role });

describe('kind words (§7 menu.kinds)', () => {
  it('MENU_KIND_WORDS holds exactly the four kinds with heading / singular / plural (10: + shake_ice, I15)', async () => {
    const { MENU_KIND_WORDS } = await load();
    expect(Object.keys(MENU_KIND_WORDS).sort()).toEqual([...KINDS].sort());
    for (const kind of KINDS) expect(MENU_KIND_WORDS[kind]).toEqual(WORDS[kind]);
  });
});

describe('joinKinds: list joins of the not-orderable notice (§2a 3, UX-AC-B4)', () => {
  it('one → "Shakes"', async () => {
    const { joinKinds } = await load();
    expect(joinKinds(['Shakes'])).toBe('Shakes');
  });
  it('two → "Tea temperatures and Shakes"', async () => {
    const { joinKinds } = await load();
    expect(joinKinds(['Tea temperatures', 'Shakes'])).toBe('Tea temperatures and Shakes');
  });
  it('three → "Tea flavors, Tea temperatures and Shakes" (no serial comma)', async () => {
    const { joinKinds } = await load();
    expect(joinKinds(['Tea flavors', 'Tea temperatures', 'Shakes'])).toBe('Tea flavors, Tea temperatures and Shakes');
  });
  it('keeps the order it is given', async () => {
    const { joinKinds } = await load();
    expect(joinKinds(['Shakes', 'Tea flavors'])).toBe('Shakes and Tea flavors');
  });
  it('empty → ""', async () => {
    const { joinKinds } = await load();
    expect(joinKinds([])).toBe('');
  });
});

describe('menuFullCopy: the full-kind sentence (§7 menu.full, UX-AC-B20, DB7)', () => {
  for (const kind of KINDS) {
    it(`${kind} → "This list is full: 50 ${WORDS[kind].plural}, …"`, async () => {
      const { menuFullCopy } = await load();
      expect(menuFullCopy(kind)).toBe(
        `This list is full: 50 ${WORDS[kind].plural}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead.`,
      );
    });
  }
});

describe('nameTakenCopy: duplicate name copy (§3a; typed name, T-B11)', () => {
  // 10 (orchestrator ruling, owner default 23 Dec): the article follows the word: "an ice option", "a" for the rest.
  const ARTICLE: Record<MenuItemKind, string> = { tea_flavor: 'a', tea_temperature: 'a', shake: 'a', shake_ice: 'an' };
  for (const kind of KINDS) {
    it(`${kind}, active clash → "There is already ${ARTICLE[kind]} ${WORDS[kind].singular} called {name}."`, async () => {
      const { nameTakenCopy } = await load();
      expect(nameTakenCopy(kind, 'ginger', true)).toBe(`There is already ${ARTICLE[kind]} ${WORDS[kind].singular} called ginger.`);
    });
  }
  it('shake_ice, active clash → exactly "There is already an ice option called With ice." (never "a ice")', async () => {
    const { nameTakenCopy } = await load();
    expect(nameTakenCopy('shake_ice', 'With ice', true)).toBe('There is already an ice option called With ice.');
  });
  it('inactive clash → "{name} is already on the list but inactive. Reactivate it instead."', async () => {
    const { nameTakenCopy } = await load();
    expect(nameTakenCopy('tea_flavor', 'peach', false)).toBe('peach is already on the list but inactive. Reactivate it instead.');
    expect(nameTakenCopy('shake', 'Vanilla', false)).toBe('Vanilla is already on the list but inactive. Reactivate it instead.');
  });
  it('the name is shown as given (no case change)', async () => {
    const { nameTakenCopy } = await load();
    expect(nameTakenCopy('tea_temperature', 'HOT', true)).toBe('There is already a tea temperature called HOT.');
  });
});

describe('menuErrorCopy: copy by answer code (§3d, §2c, §7 menu.errors)', () => {
  const GENERIC = 'Something went wrong. Try again.';

  it('invalid_name → "Use 1 to 40 characters, without phone numbers."', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('invalid_name', ctx('tea_flavor'))).toBe('Use 1 to 40 characters, without phone numbers.');
  });
  for (const code of ['state_changed', 'not_found'] as const) {
    for (const kind of KINDS) {
      it(`${code} (${kind}) → "Another admin changed the ${WORDS[kind].plural}. …" (not_found treated as state_changed)`, async () => {
        const { menuErrorCopy } = await load();
        expect(menuErrorCopy(code, ctx(kind))).toBe(
          `Another admin changed the ${WORDS[kind].plural}. The current list is shown; check it and try again.`,
        );
      });
    }
  }
  it('no_change → "No change: the menu already shows this."', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('no_change', ctx('shake'))).toBe('No change: the menu already shows this.');
  });
  for (const kind of KINDS) {
    it(`last_active_item (${kind}) → "At least one ${WORDS[kind].singular} must stay active. …" (singular)`, async () => {
      const { menuErrorCopy } = await load();
      expect(menuErrorCopy('last_active_item', ctx(kind))).toBe(
        `At least one ${WORDS[kind].singular} must stay active. Add or reactivate another first.`,
      );
    });
    it(`menu_full (${kind}) → the full-kind sentence, equal to menuFullCopy (B20 dialog alert = Add description)`, async () => {
      const { menuErrorCopy, menuFullCopy } = await load();
      expect(menuErrorCopy('menu_full', ctx(kind))).toBe(menuFullCopy(kind));
      expect(menuErrorCopy('menu_full', ctx(kind))).toContain(`50 ${WORDS[kind].plural}`);
    });
  }
  it('center_inactive, center admin → "{center} is inactive. Menu changes are not possible."', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('center_inactive', ctx('tea_flavor', 'center_admin'))).toBe('E2E Center is inactive. Menu changes are not possible.');
  });
  it('center_inactive, platform admin → "{center} is inactive. Reactivate it before changing its menu." (UX-AC-B15)', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('center_inactive', ctx('tea_flavor', 'platform_admin'))).toBe(
      'E2E Center is inactive. Reactivate it before changing its menu.',
    );
  });
  it('center_inactive names the center it is given', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('center_inactive', { kind: 'shake', centerName: 'E2E Center B', role: 'center_admin' })).toBe(
      'E2E Center B is inactive. Menu changes are not possible.',
    );
  });
  it('forbidden → the existing console copy', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('forbidden', ctx('tea_flavor'))).toBe(
      "You don't have permission to do this. Reload the page to see your current access.",
    );
  });
  it('rate_limited → the existing console copy', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('rate_limited', ctx('tea_flavor'))).toBe('Too many changes in a short time. Wait a minute and try again.');
  });
  it('idempotency_conflict → the existing console copy', async () => {
    const { menuErrorCopy } = await load();
    expect(menuErrorCopy('idempotency_conflict', ctx('tea_flavor'))).toBe('This form changed after it was sent. Close it and try again.');
  });
  for (const code of ['error', 'invalid_request', 'e2e_unknown_code', '']) {
    it(`${JSON.stringify(code)} → "${GENERIC}"`, async () => {
      const { menuErrorCopy } = await load();
      expect(menuErrorCopy(code, ctx('tea_flavor'))).toBe(GENERIC);
    });
  }
  it('never echoes the code, an id or "undefined"', async () => {
    const { menuErrorCopy } = await load();
    for (const code of ['state_changed', 'not_found', 'menu_full', 'last_active_item', 'center_inactive', 'e2e_unknown_code']) {
      const text = menuErrorCopy(code, ctx('tea_temperature'));
      expect(text).not.toContain(code === '' ? '\u0000' : code);
      expect(text).not.toMatch(/undefined|null|\{|\}/);
    }
  });
});

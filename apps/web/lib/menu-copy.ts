// 08-B Drinks menu copy (ux-08b §7 copy deck, §2a 3 notice joins, §3a duplicate copy, §3d results; spec-08b API §4,
// ruling R-B6). Pure and web-local; imports only types from `@wp/domain`. Never echoes a code or an id.
import type { MenuItemKind } from '@wp/domain';

export const MENU_KIND_WORDS: Record<MenuItemKind, { heading: string; singular: string; plural: string }> = {
  tea_flavor: { heading: 'Tea flavors', singular: 'tea flavor', plural: 'tea flavors' },
  tea_temperature: { heading: 'Tea temperatures', singular: 'tea temperature', plural: 'tea temperatures' },
  shake: { heading: 'Shakes', singular: 'shake', plural: 'shakes' },
  shake_ice: { heading: 'Shake ice', singular: 'ice option', plural: 'ice options' }, // 10 ux §6 I15
};

/** "A" / "A and B" / "A, B and C" (no serial comma); keeps the given order. */
export function joinKinds(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** §7 menu.full (UX-AC-B20): the Add button description and the `menu_full` dialog alert. */
export function menuFullCopy(kind: MenuItemKind): string {
  return `This list is full: 50 ${MENU_KIND_WORDS[kind].plural}, inactive ones included. Items are never deleted; rename an inactive one and reactivate it instead.`;
}

/** §3a duplicate-name copy, with the name as typed (T-B11). */
export function nameTakenCopy(kind: MenuItemKind, name: string, isActive: boolean): string {
  return isActive
    ? `There is already ${kind === 'shake_ice' ? 'an' : 'a'} ${MENU_KIND_WORDS[kind].singular} called ${name}.`
    : `${name} is already on the list but inactive. Reactivate it instead.`;
}

const GENERIC = 'Something went wrong. Try again.';

/** §3d answer copy by code; `not_found` reads as `state_changed`; unknown → the generic line. */
export function menuErrorCopy(
  code: string,
  ctx: { kind: MenuItemKind; centerName: string; role: 'center_admin' | 'platform_admin' },
): string {
  const words = MENU_KIND_WORDS[ctx.kind];
  switch (code) {
    case 'invalid_name':
      return 'Use 1 to 40 characters, without phone numbers.';
    case 'state_changed':
    case 'not_found':
      return `Another admin changed the ${words.plural}. The current list is shown; check it and try again.`;
    case 'no_change':
      return 'No change: the menu already shows this.';
    case 'last_active_item':
      return `At least one ${words.singular} must stay active. Add or reactivate another first.`;
    case 'menu_full':
      return menuFullCopy(ctx.kind);
    case 'center_inactive':
      return ctx.role === 'platform_admin'
        ? `${ctx.centerName} is inactive. Reactivate it before changing its menu.`
        : `${ctx.centerName} is inactive. Menu changes are not possible.`;
    case 'forbidden':
      return "You don't have permission to do this. Reload the page to see your current access.";
    case 'rate_limited':
      return 'Too many changes in a short time. Wait a minute and try again.';
    case 'idempotency_conflict':
      return 'This form changed after it was sent. Close it and try again.';
    default:
      return GENERIC;
  }
}

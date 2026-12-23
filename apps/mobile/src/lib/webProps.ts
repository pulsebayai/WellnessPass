// 14 (plan I-1 W-2): web-only props for shared screens. Native build: every helper returns the same frozen empty
// object, so a spread adds nothing on Android (RN honours tabIndex, autoComplete, inputMode, onSubmitEditing there).
const NONE: Readonly<Record<string, never>> = Object.freeze({});

export function webTextInputProps(_kind: 'phone' | 'pin'): Readonly<Record<string, never>> {
  return NONE;
}

export function webSubmitProps(_onSubmit: () => void): Readonly<Record<string, never>> {
  return NONE;
}

export function webRadioProps(_o: {
  groupId: string;
  index: number;
  selectedIndex: number;
  count: number;
  onSelect: (i: number) => void;
}): Readonly<Record<string, never>> {
  return NONE;
}

// 14 S11 (rulings R10, R12; spec §3.12): web heading level and web-only hiding of decorative glyphs. Native: the same
// frozen empty object (RN 0.88 honours `role` and `aria-hidden` on Android, so they must never reach a native element).
export function webHeadingProps(_level: 1 | 2): Readonly<Record<string, never>> {
  return NONE;
}

export function webHiddenProps(): Readonly<Record<string, never>> {
  return NONE;
}

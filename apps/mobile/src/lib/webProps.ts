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

// 14-B B2 (rulings R19, R23): counter tab keyboard and web-only inert for hidden counter lists. Native: the same frozen
// empty object (RN 0.88 honours `tabIndex` on Android, and `aria-selected`/`inert` must never reach a native element).
export function webTabProps(_o: {
  groupId: string;
  index: number;
  selectedIndex: number;
  count: number;
  onSelect: (i: number) => void;
}): Readonly<Record<string, never>> {
  return NONE;
}

export function webInertProps(_hidden: boolean): Readonly<Record<string, never>> {
  return NONE;
}

// 14-B B3 (ruling R46): refund checkbox state and Space on web. Native: the same frozen empty object (RN 0.88 honours
// `aria-checked` on Android, so it must never reach a native element).
export function webCheckboxProps(_o: { checked: boolean; onToggle: () => void }): Readonly<Record<string, never>> {
  return NONE;
}

// 14 maint dialog-focus (W-FOCUS, F-2): BottomSheet's Modal animation on web. Native: the same frozen empty object, so
// the native Modal keeps `animationType="slide"` open or closing.
export function webSheetProps(_visible: boolean): Readonly<Record<string, never>> {
  return NONE;
}

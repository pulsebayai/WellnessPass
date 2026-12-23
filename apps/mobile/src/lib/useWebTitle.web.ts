// 14 (plan S9, S11 ruling R11; spec §3.12; ux §0.9): web build: sets `document.title` to the screen's fixed title
// (never a name, phone, token or balance) on every focus of the enclosing route screen, so Back to a still-mounted
// screen re-applies its title. `null` writes nothing (a child screen owns the title then).
import { useCallback } from 'react';
import { useFocusEffect } from 'expo-router';

type TitleGlobal = { document?: { title: string } };

export function useWebTitle(title: string | null): void {
  useFocusEffect(
    useCallback(() => {
      if (title === null) return;
      const doc = (globalThis as unknown as TitleGlobal).document;
      if (doc) doc.title = title;
    }, [title]),
  );
}

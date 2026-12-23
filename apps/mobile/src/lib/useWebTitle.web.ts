// 14 (plan S9; ux §0.9): web build: sets `document.title` to the screen's fixed title (never a name, phone, token or
// balance).
import { useEffect } from 'react';

type TitleGlobal = { document?: { title: string } };

export function useWebTitle(title: string): void {
  useEffect(() => {
    const doc = (globalThis as unknown as TitleGlobal).document;
    if (doc) doc.title = title;
  }, [title]);
}

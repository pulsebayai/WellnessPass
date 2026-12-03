'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

// Toast (ui-reference): ink background, paper text, bottom centre, role="status", 4 s; never the only place an error
// appears. Lives in the console shell so it survives router.refresh() and the dialog that triggered it closing.

const TOAST_MS = 4000;

const ToastContext = createContext<(text: string) => void>(() => {});

export function useToast(): (text: string) => void {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState<{ text: string; id: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback((text: string) => {
    if (timer.current) clearTimeout(timer.current);
    setMessage({ text, id: Date.now() });
    timer.current = setTimeout(() => setMessage(null), TOAST_MS);
  }, []);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
        {message && (
          <p key={message.id} className="rounded-xl bg-ink px-4 py-3 text-sm font-medium text-paper shadow-lg">
            {message.text}
          </p>
        )}
      </div>
    </ToastContext.Provider>
  );
}

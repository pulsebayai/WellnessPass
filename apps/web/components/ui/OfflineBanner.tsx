'use client';
import { useEffect, useState } from 'react';

/** Browser connection state; true until the first effect runs (server render assumes online). */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** The lime "No connection" banner (extracted from the 01 sign-in form; same text, announced politely). */
export function OfflineBanner({ online, className = '' }: { online: boolean; className?: string }) {
  if (online) return null;
  return (
    <p role="status" className={`flex items-center gap-2 rounded-lg bg-lime px-3 py-2 text-sm ${className}`}>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M1.5 5.5a10 10 0 0 1 13 0M4 8.5a6 6 0 0 1 8 0M6.5 11.3a2.4 2.4 0 0 1 3 0M2 2l12 12" strokeLinecap="round" />
      </svg>
      No connection
    </p>
  );
}

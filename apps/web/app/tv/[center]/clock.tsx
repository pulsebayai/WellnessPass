'use client';
import { useEffect, useState } from 'react';

const fmt = () => new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });

export function Clock() {
  const [now, setNow] = useState<string | null>(null);
  useEffect(() => {
    setNow(fmt());
    const t = setInterval(() => setNow(fmt()), 10_000);
    return () => clearInterval(t);
  }, []);
  return <p data-testid="tv-clock" className="text-5xl tabular-nums">{now ?? '--:--'}</p>;
}

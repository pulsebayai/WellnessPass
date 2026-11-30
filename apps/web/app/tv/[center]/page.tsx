import { Clock } from './clock';

// Public, read-only. Shows no personal data (DSP-01). Real token data arrives in 06-tv-display.
export default function TvPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-ink text-cream">
      <p className="text-3xl font-semibold uppercase tracking-widest text-lime">Wellness Pass</p>
      <h1 className="text-7xl font-bold">Token board</h1>
      <Clock />
    </main>
  );
}

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isValidCenterSlug } from '@wp/domain';

// Target of the center QR code (D-47, AC-19, UX §10). Public and static: it reads nothing (no database, session,
// cookie or header) and is identical for every valid slug, so it never reveals whether a center exists. Invalid format → 404.
export const metadata: Metadata = { title: 'Wellness Pass check-in' };

export default async function CenterLandingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidCenterSlug(slug)) notFound();
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-lg border border-line bg-paper p-8 text-center">
        <h1 className="text-3xl font-bold">Wellness Pass</h1>
        <p className="mt-4 text-lg">To check in, open the Wellness Pass app and tap Check in.</p>
        <p className="mt-2 text-muted">Scanning this code with your phone camera doesn’t check you in.</p>
      </div>
    </main>
  );
}

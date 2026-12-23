import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isValidCenterSlug } from '@wp/domain';

// Target of the center QR code (D-47, AC-19, UX §10). Public and static: it reads nothing (no database, session,
// cookie or header) and is identical for every valid slug, so it never reveals whether a center exists. Invalid format → 404.
export const metadata: Metadata = { title: 'Wellness Pass check-in' };

// 14 (D-71, OD-4; spec API §4): one link to the web app's check-in, only when the build-time origin is valid (checked
// once at module load); unset or invalid → no link, the page is exactly the link-less page. Same text for every slug.
const ORIGIN_RE = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$|^http:\/\/(localhost|127\.0\.0\.1):[0-9]{2,5}$/;
const RAW_WEB_APP_URL = process.env.NEXT_PUBLIC_WP_WEB_APP_URL;
const WEB_APP_URL = typeof RAW_WEB_APP_URL === 'string' && ORIGIN_RE.test(RAW_WEB_APP_URL) ? RAW_WEB_APP_URL : null;

export default async function CenterLandingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!isValidCenterSlug(slug)) notFound();
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-lg border border-line bg-paper p-8 text-center">
        <h1 className="text-3xl font-bold">Wellness Pass</h1>
        <p className="mt-4 text-lg">To check in, open the Wellness Pass app and tap Check in.</p>
        <p className="mt-2 text-muted">Scanning this code with your phone camera doesn’t check you in.</p>
        {WEB_APP_URL ? (
          <a
            href={`${WEB_APP_URL}/checkin/${slug}`}
            data-testid="c-checkin-link"
            className="mt-6 flex h-[52px] w-full items-center justify-center rounded-xl bg-green px-5 font-semibold text-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2"
          >
            Check in in your browser
          </a>
        ) : null}
      </div>
    </main>
  );
}

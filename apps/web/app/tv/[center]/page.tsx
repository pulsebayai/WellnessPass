import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isValidCenterSlug } from '@wp/domain';
import { TV_COPY, TV_CSS, TV_NOSCRIPT_CSS, TV_WATCHDOG_JS } from '@/lib/tv-labels';
import { TvBoard } from './tv-board';

// Public, read-only TV token board (06, variant R; spec API → page.tsx, D-60, D-61). Rendered per request; reads no
// database, cookie or header and puts no token data in the HTML or the RSC payload: the client component polls
// Supabase as anon. Invalid-format or reserved slug → 404 before any board prop exists (AC-4b).
// 09: the client also reads the center name as anon (rpc/tv_center, the third TV read beside tv_board and tv_settings,
// D-60 amended); this server page still reads no database, so no center name is in the HTML or the RSC payload (AC-11).
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: TV_COPY.title, robots: { index: false, follow: false } };

export default async function TvPage({ params }: { params: Promise<{ center: string }> }): Promise<React.JSX.Element> {
  const { center } = await params;
  if (!isValidCenterSlug(center)) notFound();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('TV board is not configured');

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: TV_CSS }} />
      <TvBoard slug={center} restUrl={url.replace(/\/+$/, '') + '/rest/v1'} apikey={key} serverNow={new Date().toISOString()} />
      <noscript>
        <style dangerouslySetInnerHTML={{ __html: TV_NOSCRIPT_CSS }} />
        <div data-testid="tv-fallback" className="tv-noscript">
          <p className="tv-fallback-title">{TV_COPY.fallbackTitle}</p>
          <p className="tv-fallback-body">{TV_COPY.fallbackBody}</p>
          <p className="tv-fallback-staff">{TV_COPY.fallbackStaff}</p>
        </div>
      </noscript>
      <script dangerouslySetInnerHTML={{ __html: TV_WATCHDOG_JS }} />
    </>
  );
}

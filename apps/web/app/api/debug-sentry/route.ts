// AC-15: deliberate test error, available only outside production.
export const dynamic = 'force-dynamic';
export function GET() {
  // Only on dev/staging; anything else (including a missing value) is treated as production.
  if (!['dev', 'staging'].includes(process.env.NEXT_PUBLIC_WP_ENV ?? '')) return new Response('Not found', { status: 404 });
  throw new Error('Wellness Pass Sentry test error (web)');
}

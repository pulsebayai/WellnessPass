// AC-15: deliberate test error, available only outside production.
export const dynamic = 'force-dynamic';
export function GET() {
  if (process.env.NEXT_PUBLIC_WP_ENV === 'prod') return new Response('Not found', { status: 404 });
  throw new Error('Wellness Pass Sentry test error (web)');
}

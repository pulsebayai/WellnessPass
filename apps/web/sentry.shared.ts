import { scrubEvent } from '@wp/domain';

export const sentryOptions = {
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  enabled: Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN),
  environment: process.env.NEXT_PUBLIC_WP_ENV ?? 'local',
  release: process.env.NEXT_PUBLIC_WP_RELEASE,
  tracesSampleRate: 0,
  sendDefaultPii: false,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  beforeSend: (event: any) => scrubEvent(event),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  beforeBreadcrumb: (crumb: any) => scrubEvent(crumb),
};

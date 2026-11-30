import * as Sentry from '@sentry/react-native';
import { scrubEvent } from '@wp/domain';

const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;

export function initSentry() {
  Sentry.init({
    dsn,
    enabled: Boolean(dsn),
    environment: process.env.EXPO_PUBLIC_WP_ENV ?? 'local',
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubEvent(crumb),
  });
}

export { Sentry };

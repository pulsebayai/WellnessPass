import * as Sentry from '@sentry/react-native';
import { scrubEvent } from '@wp/domain';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;

export function initSentry() {
  Sentry.init({
    dsn,
    enabled: Boolean(dsn),
    environment: process.env.EXPO_PUBLIC_WP_ENV ?? 'local',
    // Release = app version; dist = EAS Update id so JS-only updates are distinguishable (AC-15).
    release: `wellnesspass@${Constants.expoConfig?.version ?? '0.0.0'}`,
    dist: Updates.updateId ?? 'embedded',
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => scrubEvent(crumb),
  });
}

export { Sentry };

// SPIKE 14-A1 prototype: Sentry on web via @sentry/react-native's JS path; records whether init threw.
import * as Sentry from '@sentry/react-native';
import { scrubEvent } from '@wp/domain';
import Constants from 'expo-constants';

const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
const DROP = new Set(['ui.click', 'ui.input', 'ui.keypress', 'console']);

export function initSentry() {
  const w = globalThis as unknown as { __wpSentryInit?: string };
  try {
    Sentry.init({
      dsn,
      enabled: Boolean(dsn),
      environment: process.env.EXPO_PUBLIC_WP_ENV ?? 'local',
      release: `wellnesspass@${Constants.expoConfig?.version ?? '0.0.0'}`,
      dist: 'web',
      sendDefaultPii: false,
      tracesSampleRate: 0,
      beforeSend: (event) => scrubEvent(event),
      beforeBreadcrumb: (crumb) => (crumb.category && DROP.has(crumb.category) ? null : scrubEvent(crumb)),
    });
    w.__wpSentryInit = 'ok';
  } catch (e) {
    w.__wpSentryInit = `threw: ${e instanceof Error ? e.name + ': ' + e.message : String(e)}`;
  }
}

export { Sentry };

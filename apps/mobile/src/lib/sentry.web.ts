// Web build only (14 spec §3.7): same exports as sentry.ts. No updates module on web (dist is the fixed 'web'),
// no Session Replay, no tracing. DOM and console breadcrumbs are dropped (they can carry element text such as
// names); every other event and breadcrumb goes through scrubEvent.
import * as Sentry from '@sentry/react-native';
import { scrubEvent } from '@wp/domain';
import Constants from 'expo-constants';

const DROPPED_BREADCRUMBS = new Set(['ui.click', 'ui.input', 'ui.keypress', 'console']);

export function initSentry() {
  const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  Sentry.init({
    dsn,
    enabled: Boolean(dsn),
    environment: process.env.EXPO_PUBLIC_WP_ENV ?? 'local',
    release: `wellnesspass@${Constants.expoConfig?.version ?? '0.0.0'}`,
    dist: 'web',
    sendDefaultPii: false,
    tracesSampleRate: 0,
    // Wrapped, as in sentry.ts: Sentry calls beforeSend(event, hint), and scrubEvent's second parameter is its
    // WeakSet, so passing scrubEvent itself throws on the hint and drops every event.
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => (DROPPED_BREADCRUMBS.has(crumb.category ?? '') ? null : scrubEvent(crumb)),
  });
}

export { Sentry };

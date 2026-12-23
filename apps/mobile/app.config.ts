import type { ConfigContext, ExpoConfig } from 'expo/config';

// WP_E2E=1 builds allow cleartext HTTP so the emulator can reach the local Supabase stack (10.0.2.2)
// and turn EAS Update off (no update server in CI).
// WP_WEB=1 (web-app builds only, 14 §3.9) adds the web platform; without it the config equals the Android-only one.
export default ({ config }: ConfigContext): ExpoConfig => {
  const e2e = process.env.WP_E2E === '1';
  const web = process.env.WP_WEB === '1';
  const projectId = (config.extra?.eas?.projectId as string | undefined) ?? '';
  const updatesReady = !e2e && !projectId.startsWith('REPLACE');
  return {
    ...(config as ExpoConfig),
    platforms: web ? ['android', 'web'] : ['android'],
    ...(web ? { web: { ...(config.web ?? {}), bundler: 'metro', output: 'single' } } : {}),
    updates: { ...(config.updates ?? {}), enabled: updatesReady },
    plugins: [...(config.plugins ?? []), ['expo-build-properties', { android: { usesCleartextTraffic: e2e } }]],
  };
};

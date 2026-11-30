import type { ConfigContext, ExpoConfig } from 'expo/config';

// WP_E2E=1 builds allow cleartext HTTP so the emulator can reach the local Supabase stack (10.0.2.2).
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  plugins: [
    ...(config.plugins ?? []),
    ['expo-build-properties', { android: { usesCleartextTraffic: process.env.WP_E2E === '1' } }],
  ],
});

// 04 B3a (AC-28, D-50; I-8): the scanned-URL test route `src/app/e2e-scan.tsx` exists only in E2E-variant bundles.
// Unless EXPO_PUBLIC_WP_SCAN_HOOK is '1' (EAS `e2e` profile, CI Maestro APK), Metro's blockList drops the file at
// bundle time, so Expo Router's route context never sees it. No runtime redirect.
// Metro loads this file as CommonJS, so require() is the only import form here.
/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const c = getDefaultConfig(__dirname);

if (process.env.EXPO_PUBLIC_WP_SCAN_HOOK !== '1') {
  c.resolver.blockList = [
    ...[].concat(c.resolver.blockList ?? []),
    new RegExp('^' + escapeRe(path.resolve(__dirname, 'src/app/e2e-scan.tsx')) + '$'),
  ];
}

// 14 A1 (R2): expo-camera never enters a web bundle. Web only; every other platform resolves exactly as before.
const upstreamResolveRequest = c.resolver.resolveRequest;
c.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && (moduleName === 'expo-camera' || moduleName.startsWith('expo-camera/'))) {
    return { type: 'empty' };
  }
  return upstreamResolveRequest
    ? upstreamResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

module.exports = c;

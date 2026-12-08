// E2E-variant bundles only (AC-28, D-50): excluded at bundle time by metro.config.js unless
// EXPO_PUBLIC_WP_SCAN_HOOK=1. Maestro opens `wellnesspass://e2e-scan?url=<urlencoded>`; Expo Router has already
// decoded `url`, so the text goes to the camera's own handler unchanged, once. Non-visual.
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useRef } from 'react';
import { onScanned } from '../lib/checkin';

export default function E2eScan() {
  const { url } = useLocalSearchParams<{ url?: string | string[] }>();
  const text = Array.isArray(url) ? url[0] : url;
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current || typeof text !== 'string') return;
    handled.current = true;
    onScanned(text);
  }, [text]);

  return null;
}

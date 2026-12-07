// Check-in flow entry (UX §0, §2, §3): the camera permission screen until the camera is allowed, then the scanner.
// On return to the foreground the permission is re-checked (UX-AC-3): allowed now → the scanner opens without another
// tap and "Camera is on." is announced, only when the permission held at that moment was 2c (denied, cannot ask again:
// the member went to Settings; designer item 7); revoked while open → back to the permission screen.
import { useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';
import { CameraPermissionScreen } from '../components/checkin/CameraPermissionScreen';
import { ScannerScreen } from '../components/checkin/ScannerScreen';
import { clearPendingScan } from '../lib/checkin';

export default function Scan() {
  const router = useRouter();
  const [permission, , getPermission] = useCameraPermissions();
  const granted = permission?.granted === true;
  // Permission as held when an AppState `active` event arrives (not from a preceding `background` event).
  const fromSettingsRef = useRef(false);
  fromSettingsRef.current = permission?.granted === false && permission.canAskAgain === false;

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  const onGranted = useCallback(() => {
    void getPermission().catch(() => undefined);
  }, [getPermission]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const fromSettings = fromSettingsRef.current;
      void getPermission()
        .then((r) => {
          if (r.granted && fromSettings) AccessibilityInfo.announceForAccessibility('Camera is on.');
        })
        .catch(() => undefined);
    });
    return () => sub.remove();
  }, [getPermission]);

  // A scanned text waiting for a scanner (E2E entry) never outlives this route.
  useEffect(() => clearPendingScan, []);

  return granted ? <ScannerScreen onClose={close} /> : <CameraPermissionScreen onGranted={onGranted} onClose={close} />;
}

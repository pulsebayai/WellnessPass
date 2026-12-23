import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { WebShell } from '../components/web/WebShell';
import { initSentry, Sentry } from '../lib/sentry';
import { installWebPlatform } from '../lib/webPlatform';

initSentry();
installWebPlatform();

function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <WebShell>
        <Stack screenOptions={{ headerShown: false }} />
      </WebShell>
    </>
  );
}

export default Sentry.wrap(RootLayout);

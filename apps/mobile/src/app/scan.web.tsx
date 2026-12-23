// SPIKE 14-A1 prototype: static "no camera in the browser" screen.
import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

export default function ScanWeb() {
  return (
    <View testID="scan-web">
      <Text accessibilityRole="header">Scan with your phone camera</Text>
      <Text>The browser version has no scanner. Scan the printed QR code at the counter with your phone camera app.</Text>
      <Pressable onPress={() => router.replace('/')}>
        <Text>Back to home</Text>
      </Pressable>
    </View>
  );
}

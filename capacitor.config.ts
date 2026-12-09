import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.arkcards.app',
  appName: 'Arkcards',
  webDir: 'dist',
  plugins: {
    PushNotifications: {
      presentationOptions: []
    }
  }
};

export default config;

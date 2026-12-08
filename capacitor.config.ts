import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // Deliberately the id of the previous app: Android only installs an update
  // when applicationId and signing key match, so keeping it is what lets the
  // old install be replaced in place. The launcher label is the new name.
  appId: 'io.github.asdfghjkl524.timekeeper',
  appName: '排程助手',
  webDir: 'dist',
  android: {
    // First launch paints before the WebView is measured; keep the same paper.
    backgroundColor: '#FAFAF8',
  },
};

export default config;

import type { ExpoConfig } from 'expo/config';

import { resolveServers } from './servers.ts';

// APP_WEB_URL / APP_API_URL from the environment or mobile/.env; staging by
// default, and never the live service (servers.ts).
const servers = resolveServers(process.env);

const config: ExpoConfig = {
  name: 'Auto Author',
  slug: 'auto-author',
  version: '0.1.0',
  // Must match MOBILE_APP_SCHEME in frontend/src/lib/auth-mobile.ts, which the
  // server trusts as an origin.
  scheme: 'autoauthor',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'app.autoauthor.mobile',
  },
  android: {
    package: 'app.autoauthor.mobile',
    adaptiveIcon: {
      backgroundColor: '#FFF7EA',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
  },
  plugins: ['expo-router', 'expo-secure-store', 'expo-web-browser', 'expo-font'],
  experiments: { typedRoutes: true },
  extra: { ...servers },
};

export default config;

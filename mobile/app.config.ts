import type { ExpoConfig } from 'expo/config';

/**
 * Where a build talks to, chosen when it is built: `APP_ENV=staging` (the
 * default). There is deliberately no live entry yet: a build pointed at the
 * live service is added on purpose, once the owner says so.
 */
const ENVIRONMENTS = {
  staging: {
    /** The Next.js app, which serves better-auth at /api/auth and the web pages. */
    webUrl: 'https://dev.autoauthor.app',
    /** The FastAPI backend. */
    apiUrl: 'https://api.dev.autoauthor.app/api/v1',
  },
} as const;

export type AppEnvironment = keyof typeof ENVIRONMENTS;

const appEnv = (process.env.APP_ENV ?? 'staging') as AppEnvironment;
if (!(appEnv in ENVIRONMENTS)) {
  throw new Error(`Unknown APP_ENV "${process.env.APP_ENV}". Known: ${Object.keys(ENVIRONMENTS).join(', ')}`);
}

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
  extra: {
    appEnv,
    ...ENVIRONMENTS[appEnv],
  },
};

export default config;

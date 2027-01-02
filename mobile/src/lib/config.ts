import Constants from 'expo-constants';

/** Set at build time in app.config.ts (servers.ts: staging by default). */
export interface AppConfig {
  appEnv: string;
  /** The web app: better-auth at /api/auth, and the pages the app links to. */
  webUrl: string;
  /** The FastAPI backend, /api/v1. */
  apiUrl: string;
}

export function readConfig(extra: Record<string, unknown> | undefined): AppConfig {
  const { appEnv, webUrl, apiUrl } = extra ?? {};
  if (typeof appEnv !== 'string' || typeof webUrl !== 'string' || typeof apiUrl !== 'string') {
    throw new Error('The build has no app configuration (app.config.ts extra)');
  }
  return { appEnv, webUrl, apiUrl };
}

export const config = readConfig(Constants.expoConfig?.extra);

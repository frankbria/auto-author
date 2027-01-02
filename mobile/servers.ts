/**
 * Which servers a build talks to, read when it is built (app.config.ts).
 * `APP_WEB_URL` and `APP_API_URL` come from the environment or mobile/.env,
 * and default to staging. The live service is refused until the owner says
 * the app may use it.
 */

export interface Servers {
  appEnv: string;
  /** The Next.js app: better-auth at /api/auth, and the web pages. */
  webUrl: string;
  /** The FastAPI backend, ending in /api/v1. */
  apiUrl: string;
}

export const STAGING = {
  webUrl: 'https://dev.autoauthor.app',
  apiUrl: 'https://api.dev.autoauthor.app/api/v1',
} as const;

/** The live service's hosts. */
const LIVE_HOSTS = ['app.autoauthor.app', 'api.app.autoauthor.app', 'autoauthor.app', 'www.autoauthor.app'];

function checkedUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not an address: "${value}"`);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '10.0.2.2';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(`${name} must use https (plain http only for this computer): "${value}"`);
  }
  if (LIVE_HOSTS.includes(url.hostname.toLowerCase())) {
    throw new Error(`${name} points at the live service, which the app may not use yet`);
  }
  return value.replace(/\/+$/, '');
}

export function resolveServers(env: Record<string, string | undefined>): Servers {
  const webUrl = checkedUrl('APP_WEB_URL', env.APP_WEB_URL?.trim() || STAGING.webUrl);
  const apiUrl = checkedUrl('APP_API_URL', env.APP_API_URL?.trim() || STAGING.apiUrl);
  const isStaging = webUrl === STAGING.webUrl && apiUrl === STAGING.apiUrl;
  return { appEnv: isStaging ? 'staging' : 'custom', webUrl, apiUrl };
}

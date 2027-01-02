// Starts HeyCatch analytics and follows client-side navigation, for
// src/instrumentation-client.ts. The rules live in heycatch-analytics.ts.
import { analytics } from '@heycatch/sdk';
import {
  HEYCATCH_PROJECT_KEY,
  beforeSend,
  isAnalyticsHost,
  isPublicPath,
  sendsPrivacySignal,
} from '@/lib/heycatch-analytics';

type Sdk = Pick<typeof analytics, 'init' | 'optInCapturing' | 'optOutCapturing'>;

interface PageContext {
  hostname: string;
  pathname: string;
  origin: string;
  navigator?: { globalPrivacyControl?: boolean; doNotTrack?: string | null };
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'>;
}

/**
 * The SDK's transport keeps the last opt-in or opt-out in local storage under
 * this prefix, and a stored opt-out outlasts the page load: a visitor who once
 * opened the dashboard would never be counted on a public page again. Each
 * load clears it and decides again from the page it is on. If clearing fails,
 * the visitor stays opted out, which is the safe side.
 */
const CONSENT_KEY_PREFIX = '__ph_opt_in_out_';

function clearStoredChoice(storage: PageContext['storage']): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(CONSENT_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage blocked: nothing was stored either.
  }
}

export interface AnalyticsController {
  /** Whether init ran: an allowed host and no privacy signal. */
  readonly started: boolean;
  /** Call on every client-side navigation with the destination URL. */
  navigate(url: string): void;
}

function currentPage(): PageContext | null {
  if (typeof window === 'undefined') return null;
  const { hostname, pathname, origin } = window.location;
  let storage: PageContext['storage'];
  try {
    storage = window.localStorage;
  } catch {
    storage = undefined;
  }
  return { hostname, pathname, origin, navigator: window.navigator as PageContext['navigator'], storage };
}

const AUTH_PAGE = /^\/auth\/sign-(in|up)\/?$/;

/**
 * Whether the visitor is signed out, asked of our own better-auth endpoint
 * (answers `null` without a session). Anything else, including an error or a
 * timeout, counts as signed in, so nothing is captured when we can't tell.
 */
export async function isSignedOut(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl('/api/auth/get-session', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    return (await res.json()) === null;
  } catch {
    return false;
  }
}

/**
 * Calls init only on an analytics host, for a browser with no GPC or DNT signal,
 * always opted out: nothing is sent or stored until the visitor is on a public
 * page and the session check says they are signed out. The check runs again on
 * every navigation to a public page, so a visitor who signs in stops being
 * counted on the public pages too (the privacy policy: not once signed in).
 */
export function startAnalytics(
  sdk: Sdk = analytics,
  page: PageContext | null = currentPage(),
  signedOut: () => Promise<boolean> = isSignedOut
): AnalyticsController {
  if (!page || !isAnalyticsHost(page.hostname) || sendsPrivacySignal(page.navigator)) {
    return { started: false, navigate: () => {} };
  }

  clearStoredChoice(page.storage);
  sdk.init({
    projectKey: HEYCATCH_PROJECT_KEY,
    install: { framework: 'nextjs', frameworkVersion: '16', agent: 'claude-code' },
    site: 'landing',
    persistence: 'localStorage',
    optOutCapturingByDefault: true,
    beforeSend,
  });

  let capturing = false;
  let currentPath = page.pathname;
  // Only the latest page's answer counts: a slow check for a page the visitor
  // has already left must not switch capture back on.
  let latest = 0;
  const setCapturing = (on: boolean) => {
    if (on === capturing) return;
    capturing = on;
    if (on) sdk.optInCapturing();
    else sdk.optOutCapturing();
  };
  const visit = (pathname: string) => {
    const visitId = ++latest;
    const leftAuthPage = AUTH_PAGE.test(currentPath) && pathname !== currentPath;
    currentPath = pathname;
    // Signing in happens on the sign-in and sign-up pages, and the next page may
    // be a public one: stop at once and let the check decide, so a page view
    // from a just-signed-in visitor can't slip out before the answer.
    if (!isPublicPath(pathname) || leftAuthPage) setCapturing(false);
    if (!isPublicPath(pathname)) return;
    void signedOut().then((out) => {
      if (visitId === latest) setCapturing(out);
    });
  };

  visit(page.pathname);

  return {
    started: true,
    navigate(url: string) {
      let pathname: string;
      try {
        pathname = new URL(url, page.origin).pathname;
      } catch {
        return;
      }
      visit(pathname);
    },
  };
}

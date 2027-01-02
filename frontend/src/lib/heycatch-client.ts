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

/**
 * Calls init only on an analytics host, for a browser with no GPC or DNT signal.
 * A first load on a page that isn't public starts opted out, so nothing is sent
 * or stored until the visitor reaches a public page.
 */
export function startAnalytics(sdk: Sdk = analytics, page: PageContext | null = currentPage()): AnalyticsController {
  if (!page || !isAnalyticsHost(page.hostname) || sendsPrivacySignal(page.navigator)) {
    return { started: false, navigate: () => {} };
  }

  let capturing = isPublicPath(page.pathname);
  clearStoredChoice(page.storage);
  sdk.init({
    projectKey: HEYCATCH_PROJECT_KEY,
    install: { framework: 'nextjs', frameworkVersion: '16', agent: 'claude-code' },
    site: 'landing',
    persistence: 'localStorage',
    optOutCapturingByDefault: !capturing,
    beforeSend,
  });

  return {
    started: true,
    navigate(url: string) {
      let pathname: string;
      try {
        pathname = new URL(url, page.origin).pathname;
      } catch {
        return;
      }
      const shouldCapture = isPublicPath(pathname);
      if (shouldCapture === capturing) return;
      capturing = shouldCapture;
      if (shouldCapture) sdk.optInCapturing();
      else sdk.optOutCapturing();
    },
  };
}

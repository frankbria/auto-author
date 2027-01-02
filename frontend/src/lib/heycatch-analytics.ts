// HeyCatch page analytics for the public pages only. Used by
// src/instrumentation-client.ts, which owns the SDK calls; everything here is a
// plain function so the rules can be tested without the SDK.
//
// What the privacy policy (/privacy §2, §6 and §7) promises, and where it holds:
// - public pages only, never once signed in: isPublicPath(), the opt-out on
//   every other route, and beforeSend() dropping any event from elsewhere;
// - no sign-in or reset token reaches HeyCatch: token pages aren't public, and
//   cleanUrl() strips every query parameter but utm_* and every #fragment;
// - no analytics cookie: persistence is local storage only;
// - no session recording, even if HeyCatch turns it on from its side;
// - no analytics at all for a browser that sends Global Privacy Control or
//   Do Not Track;
// - no identity: nothing here or in the caller names the visitor.

/** The SDK's publishable project key (HeyCatch: safe to ship in the page). */
export const HEYCATCH_PROJECT_KEY = 'hck_pk_krAtQ1NbppJ2muwfzCZ8ykWGh6iYd1Oa';

/** The only hosts that send analytics: staging and live. Localhost and previews send nothing. */
export const ANALYTICS_HOSTS: readonly string[] = ['dev.autoauthor.app', 'app.autoauthor.app'];

/**
 * The public pages, matched on the path alone. Anything else (the dashboard and
 * editor, profile, settings, and the auth pages that carry a token or follow
 * one: reset-password, forgot-password, verify-email, verify-2fa) is not.
 */
const PUBLIC_EXACT = new Set(['/', '/pricing', '/blog', '/privacy', '/terms', '/auth/sign-in', '/auth/sign-up']);

export function isPublicPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (PUBLIC_EXACT.has(path)) return true;
  // One article slug under /blog, nothing deeper.
  return /^\/blog\/[^/]+$/.test(path);
}

export function isAnalyticsHost(hostname: string): boolean {
  return ANALYTICS_HOSTS.includes(hostname);
}

interface PrivacySignals {
  globalPrivacyControl?: boolean;
  doNotTrack?: string | null;
}

/** True when the browser asks not to be tracked (GPC, or DNT set to "1"). */
export function sendsPrivacySignal(nav: PrivacySignals | undefined): boolean {
  if (!nav) return false;
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1';
}

/**
 * The address with its #fragment and every query parameter but utm_* removed.
 * A value that isn't a URL is returned with anything after ? or # cut off.
 */
export function cleanUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value.split(/[?#]/, 1)[0];
  }
  const kept = [...url.searchParams].filter(([key]) => key.toLowerCase().startsWith('utm_'));
  url.search = '';
  for (const [key, val] of kept) url.searchParams.append(key, val);
  url.hash = '';
  return url.toString();
}

/**
 * Cleans every address in a property bag, whatever its key: the transport adds
 * address-carrying keys of its own ($current_url, $referrer, $initial_*,
 * $session_entry_url, …), so any string that is an absolute http(s) address is
 * cleaned, and any key ending in "pathname" is cut at ? or #.
 */
function cleanBag(bag: unknown): void {
  if (!bag || typeof bag !== 'object') return;
  const record = bag as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value !== 'string') continue;
    if (/^https?:\/\//i.test(value)) record[key] = cleanUrl(value);
    else if (/pathname$/i.test(key)) record[key] = value.split(/[?#]/, 1)[0];
  }
}

/** Session-recording traffic: snapshots and anything named for a recording. */
function isRecording(name: string): boolean {
  return name.startsWith('$snapshot') || /recording/i.test(name);
}

/** The path an event was captured on, or null when it carries none. */
function eventPath(properties: Record<string, unknown>): string | null {
  const current = properties.$current_url;
  if (typeof current === 'string') {
    try {
      return new URL(current).pathname;
    } catch {
      // fall through to $pathname
    }
  }
  return typeof properties.$pathname === 'string' ? properties.$pathname : null;
}

export interface CapturedEvent {
  event: string;
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * The SDK's beforeSend: drops recordings and any event not captured on a public
 * page (or carrying no page at all), and cleans the addresses on the rest.
 */
export function beforeSend<T extends CapturedEvent>(event: T | null): T | null {
  if (!event) return null;
  if (isRecording(event.event)) return null;
  const properties = event.properties ?? {};
  const path = eventPath(properties);
  if (path === null || !isPublicPath(path)) return null;
  cleanBag(properties);
  cleanBag(event.$set);
  cleanBag(event.$set_once);
  return event;
}

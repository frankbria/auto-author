// The one switch for HeyCatch, and the site origin the blog's absolute URLs use.

/** Production origin for canonicals and the sitemap (the public site's host). */
export const SITE_ORIGIN = 'https://app.autoauthor.app';
/** The site's own language; an article in another one gets `lang` on its wrapper. */
export const SITE_LANGUAGE = 'en';
/** The marketing engine's blog, linked once from /blog. */
export const MORE_ARTICLES_URL = 'https://blog.autoauthor.app/blog/';

export const HEYCATCH_API_BASE = 'https://api.heycatch.ai/v1';

export interface HeyCatchConfig {
  /** False when the switch is off or no key is set: no call to HeyCatch is made. */
  enabled: boolean;
  /** Present only when enabled. Server-side only: never logged, never rendered. */
  apiKey?: string;
}

/**
 * HEYCATCH_ENABLED=false (or 0/off/no), or no HEYCATCH_API_KEY at all, turns
 * HeyCatch off: the blog then serves only our stored copy, quietly.
 */
export function readHeyCatchConfig(
  env: Record<string, string | undefined> = {
    HEYCATCH_ENABLED: process.env.HEYCATCH_ENABLED,
    HEYCATCH_API_KEY: process.env.HEYCATCH_API_KEY,
  },
): HeyCatchConfig {
  const switchValue = (env.HEYCATCH_ENABLED ?? '').trim().toLowerCase();
  const switchedOff = ['false', '0', 'off', 'no'].includes(switchValue);
  const apiKey = (env.HEYCATCH_API_KEY ?? '').trim();
  if (switchedOff || !apiKey) return { enabled: false };
  return { enabled: true, apiKey };
}

export function articleUrl(slug: string): string {
  return `${SITE_ORIGIN}/blog/${encodeURIComponent(slug)}`;
}

export function blogIndexUrl(page = 1): string {
  return page > 1 ? `${SITE_ORIGIN}/blog?page=${page}` : `${SITE_ORIGIN}/blog`;
}

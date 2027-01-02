import { SITE_LANGUAGE } from './config';

const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur']);

/** A route segment as a slug; a malformed %-escape is kept as typed rather than thrown. */
export function decodeSlug(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** "January 2, 2027" from "2027-01-02", read as a calendar date (no time-zone shift). */
export function formatDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate ?? '');
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(date);
}

export function formatReadTime(minutes: number | null): string {
  return typeof minutes === 'number' && minutes > 0 ? `${minutes} min read` : '';
}

/** `lang` and `dir` for an article wrapper; empty when it is in the site's language. */
export function languageAttributes(language: string | null | undefined): { lang?: string; dir?: 'rtl' } {
  const code = (language ?? '').trim();
  if (!code || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)) return {};
  const primary = code.split('-')[0].toLowerCase();
  if (primary === SITE_LANGUAGE) return {};
  return RTL_LANGUAGES.has(primary) ? { lang: code, dir: 'rtl' } : { lang: code };
}

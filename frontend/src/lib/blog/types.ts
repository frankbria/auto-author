// Shared shapes for the HeyCatch blog (owner request, 2 Jan 2027).
//
// Everything under src/lib/blog/ is plain TypeScript with no Next.js import, so
// the copy, the switch and the sanitiser can move to another stack whole. Only
// src/lib/blog/next.ts and the pages under src/app/blog/ know about Next.

/** One article as HeyCatch's list endpoint returns it. */
export interface HeyCatchSummary {
  id?: string;
  slug: string;
  title: string;
  meta_description?: string;
  published?: string;
  updated?: string;
  read_time?: number;
  language?: string;
  featured_image?: string;
  hero_image_url?: string;
  published_at?: string;
  updated_at?: string;
}

/** One article as HeyCatch's single-article endpoint returns it. */
export interface HeyCatchArticle extends HeyCatchSummary {
  content_html?: string;
  jsonLd?: Record<string, unknown> | null;
}

/**
 * Our own stored copy of a published article: plain fields (HTML plus
 * front-matter-like values), so it can later be exported elsewhere with
 * redirects. content_html is kept as fetched and sanitised on render.
 */
export interface StoredArticle {
  slug: string;
  title: string;
  meta_description: string;
  published: string;
  updated: string;
  /** HeyCatch's own revision stamp, untruncated, so a same-day edit is still seen. */
  source_revision: string;
  read_time: number | null;
  language: string;
  content_html: string;
  jsonLd: Record<string, unknown> | null;
  /** The HeyCatch URL the hero image was copied from, or "" for none. */
  hero_image_source: string;
  /** True when we hold a copy of the hero image (served from our own route). */
  has_hero_image: boolean;
  /** False once HeyCatch stops listing the article; the row is kept. */
  published_state: boolean;
  source: 'heycatch';
  synced_at: Date;
  unpublished_at: Date | null;
}

/** What /blog lists for each entry: title, date and read time, nothing else. */
export interface ArticleListing {
  slug: string;
  title: string;
  published: string;
  updated: string;
  read_time: number | null;
}

export interface StoredImage {
  slug: string;
  source_url: string;
  content_type: string;
  data: Uint8Array;
  fetched_at: Date;
}

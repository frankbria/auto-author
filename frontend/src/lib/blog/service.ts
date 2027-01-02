// The blog's read path. HeyCatch is the source while it answers; our stored
// copy is what serves when it doesn't (error, timeout, 401/403) or when the
// switch is off. Every successful read updates the copy. Nothing here throws:
// a HeyCatch or database failure degrades to the copy, then to the empty state.

import type { HeyCatchClient, FailureReason } from './heycatch';
import type { BlogStore } from './store';
import type { ArticleListing, HeyCatchArticle, HeyCatchSummary, StoredArticle } from './types';

export interface BlogServiceOptions {
  client: HeyCatchClient;
  /** The stored copy; a function so a database that can't connect costs nothing until needed. */
  store: () => Promise<BlogStore>;
  enabled: boolean;
  /** Downloads a hero image into our storage; null when it can't (we then show none). */
  fetchImage?: (url: string) => Promise<{ contentType: string; data: Uint8Array } | null>;
  now?: () => Date;
  /** How often /blog reconciles the copy with HeyCatch's list, per process. */
  syncIntervalMs?: number;
  /** Detail fetches one sync may make; the rest follow on later syncs. */
  maxDetailFetchesPerSync?: number;
  /** How long /blog waits for a sync before answering; the sync then finishes on its own. */
  syncWaitMs?: number;
  /** How long an article whose detail fetch failed sits out, so it can't starve the rest. */
  failedRetryMs?: number;
  log?: (message: string) => void;
}

const MAX_SLUG_LENGTH = 300;

/** The revision HeyCatch reports for an article, full precision, the same from a list entry or a detail. */
export function sourceRevision(a: HeyCatchSummary): string {
  return a.updated_at || a.updated || a.published_at || a.published || '';
}

export function createBlogService(options: BlogServiceOptions) {
  const now = options.now ?? (() => new Date());
  const syncIntervalMs = options.syncIntervalMs ?? 60_000;
  const maxDetail = options.maxDetailFetchesPerSync ?? 20;
  const log = options.log ?? ((m: string) => console.warn(m));
  const syncWaitMs = options.syncWaitMs ?? 2_000;
  let lastSync = 0;
  let syncing: Promise<void> | null = null;
  const failedRetryMs = options.failedRetryMs ?? 10 * 60_000;
  const failedAt = new Map<string, number>();
  // Image downloads that failed, by slug: retried only after failedRetryMs,
  // from the sync and from page views alike.
  const imageFailedAt = new Map<string, number>();

  function waiting(map: Map<string, number>, slug: string): boolean {
    const failed = map.get(slug);
    return failed !== undefined && now().getTime() - failed < failedRetryMs;
  }
  let lastLogged: string | null = null;

  // One line when the state changes, not one per request. Never the key, never a URL.
  function note(state: string | null, message?: string) {
    if (state === lastLogged) return;
    lastLogged = state;
    if (state && message) log(`[blog] ${message}`);
  }

  function heycatchFailed(reason: FailureReason) {
    if (reason === 'disabled') return;
    note(`heycatch:${reason}`, `HeyCatch unavailable (${reason}); serving the stored copy`);
  }

  async function withStore<T>(fallback: T, action: (store: BlogStore) => Promise<T>): Promise<T> {
    try {
      return await action(await options.store());
    } catch {
      note('store:error', 'stored copy unavailable; continuing without it');
      return fallback;
    }
  }

  function toStored(article: HeyCatchArticle, prior: StoredArticle | null, at: Date): StoredArticle {
    const published = article.published || article.published_at?.slice(0, 10) || prior?.published || '';
    const updated = article.updated || article.updated_at?.slice(0, 10) || published;
    const heroSource = article.hero_image_url || article.featured_image || '';
    return {
      slug: article.slug,
      title: article.title,
      meta_description: article.meta_description ?? '',
      published,
      updated,
      source_revision: sourceRevision(article),
      read_time: typeof article.read_time === 'number' ? article.read_time : null,
      language: article.language || 'en',
      content_html: article.content_html ?? prior?.content_html ?? '',
      jsonLd: article.jsonLd && typeof article.jsonLd === 'object' ? article.jsonLd : null,
      hero_image_source: heroSource,
      has_hero_image: Boolean(heroSource && prior?.hero_image_source === heroSource && prior.has_hero_image),
      published_state: true,
      source: 'heycatch',
      synced_at: at,
      unpublished_at: null,
    };
  }

  /** Writes a fresh article into the copy when it differs, copying a new hero image. */
  async function saveArticle(store: BlogStore, article: HeyCatchArticle): Promise<StoredArticle> {
    const prior = await store.get(article.slug);
    const fresh = toStored(article, prior, now());
    if (fresh.hero_image_source && !fresh.has_hero_image && options.fetchImage && !waiting(imageFailedAt, fresh.slug)) {
      const image = await options.fetchImage(fresh.hero_image_source).catch(() => null);
      if (!image) imageFailedAt.set(fresh.slug, now().getTime());
      else imageFailedAt.delete(fresh.slug);
      if (image) {
        await store.putImage({
          slug: fresh.slug,
          source_url: fresh.hero_image_source,
          content_type: image.contentType,
          data: image.data,
          fetched_at: now(),
        });
        fresh.has_hero_image = true;
      }
    }
    if (!prior || !sameContent(prior, fresh)) await store.upsert(fresh);
    return fresh;
  }

  async function sync(list: HeyCatchSummary[]) {
    await withStore(undefined, async (store) => {
      let detailFetches = 0;
      for (const summary of list) {
        const prior = await store.get(summary.slug);
        const heroSource = summary.hero_image_url || summary.featured_image || '';
        const current =
          prior && prior.published_state && prior.content_html && prior.source_revision === sourceRevision(summary) &&
          prior.hero_image_source === heroSource &&
          // A hero image we failed to copy is retried, not taken as done.
          (!heroSource || prior.has_hero_image);
        if (current) continue;
        if (waiting(failedAt, summary.slug)) continue;
        if (detailFetches >= maxDetail) continue;
        detailFetches += 1;
        const res = await options.client.getArticle(summary.slug);
        if (res.ok) {
          const saved = await saveArticle(store, res.value);
          // Saved without its image: retry after the wait, like a failed fetch.
          if (saved.hero_image_source && !saved.has_hero_image) failedAt.set(summary.slug, now().getTime());
          else failedAt.delete(summary.slug);
        } else {
          failedAt.set(summary.slug, now().getTime());
        }
      }
      await store.unpublishAllExcept(list.map((a) => a.slug), now());
    });
  }

  /** Every published article for /blog, newest first. */
  async function listArticles(): Promise<ArticleListing[]> {
    if (options.enabled) {
      const res = await options.client.listAll();
      if (res.ok) {
        note(null);
        if (!syncing && now().getTime() - lastSync >= syncIntervalMs) {
          lastSync = now().getTime();
          syncing = sync(res.value)
            .catch(() => undefined)
            .finally(() => {
              syncing = null;
            });
        }
        // The listing is already in hand: wait briefly for the copy to catch up,
        // never for a slow HeyCatch detail fetch (the sync carries on regardless).
        if (syncing) await Promise.race([syncing, delay(syncWaitMs)]);
        return res.value.map((a) => ({
          slug: a.slug,
          title: a.title,
          published: a.published || a.published_at?.slice(0, 10) || '',
          updated: a.updated || a.updated_at?.slice(0, 10) || '',
          read_time: typeof a.read_time === 'number' ? a.read_time : null,
        }));
      }
      heycatchFailed(res.reason);
    }
    return withStore([], (store) => store.listPublished());
  }

  /** One article for /blog/{slug}; null means the page answers 404. */
  async function getArticle(slug: string): Promise<StoredArticle | null> {
    if (typeof slug !== 'string' || !slug || slug.length > MAX_SLUG_LENGTH) return null;
    if (options.enabled) {
      const res = await options.client.getArticle(slug);
      if (res.ok) {
        note(null);
        const saved = await withStore<StoredArticle | null>(null, (store) => saveArticle(store, res.value));
        return saved ?? toStored(res.value, null, now());
      }
      if (res.reason === 'not_found') {
        // HeyCatch no longer has it: the owner unpublished it. Keep the row.
        await withStore(undefined, (store) => store.unpublish(slug, now()));
        return null;
      }
      heycatchFailed(res.reason);
    }
    return withStore(null, (store) => store.getPublished(slug));
  }

  /** How many articles /blog would list, for the nav link (hidden at 0). */
  async function countArticles(): Promise<number> {
    if (options.enabled) {
      const res = await options.client.countPublished();
      if (res.ok) return res.value;
      heycatchFailed(res.reason);
    }
    return withStore(0, (store) => store.countPublished());
  }

  return { listArticles, getArticle, countArticles };
}

export type BlogService = ReturnType<typeof createBlogService>;

function sameContent(a: StoredArticle, b: StoredArticle): boolean {
  return (
    a.published_state === b.published_state &&
    a.title === b.title &&
    a.meta_description === b.meta_description &&
    a.published === b.published &&
    a.updated === b.updated &&
    a.source_revision === b.source_revision &&
    a.read_time === b.read_time &&
    a.language === b.language &&
    a.content_html === b.content_html &&
    a.hero_image_source === b.hero_image_source &&
    a.has_hero_image === b.has_hero_image &&
    JSON.stringify(a.jsonLd) === JSON.stringify(b.jsonLd)
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

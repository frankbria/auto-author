// HeyCatch API client. Server-side only: the key travels as the `key` query
// parameter (the API's one accepted form) and never appears in a log line,
// an error message or anything rendered.

import { HEYCATCH_API_BASE, type HeyCatchConfig } from './config';
import type { HeyCatchArticle, HeyCatchSummary } from './types';

export type FailureReason =
  | 'disabled'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'timeout'
  | 'error';

export type Result<T> = { ok: true; value: T } | { ok: false; reason: FailureReason; status?: number };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  fetch?: FetchLike;
  /** Extra fetch options, e.g. Next's `{ next: { revalidate } }`. */
  fetchInit?: RequestInit & Record<string, unknown>;
  timeoutMs?: number;
  /** The longest Retry-After we wait out inside a page request. */
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
}

export const PAGE_SIZE = 50;
// A runaway `total` must not turn one page view into thousands of requests.
const MAX_PAGES = 100;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createHeyCatchClient(config: HeyCatchConfig, options: ClientOptions = {}) {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 5000;
  const sleep = options.sleep ?? defaultSleep;
  const baseUrl = options.baseUrl ?? HEYCATCH_API_BASE;

  async function getJson(path: string, params: Record<string, string> = {}): Promise<Result<unknown>> {
    if (!config.enabled || !config.apiKey) return { ok: false, reason: 'disabled' };
    const query = new URLSearchParams({ key: config.apiKey, ...params });
    const url = `${baseUrl}${path}?${query.toString()}`;

    // 429: wait out Retry-After once, then one more try. Never a loop.
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await doFetch(url, {
          ...options.fetchInit,
          method: 'GET',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        // A DOMException (the timeout) need not be `instanceof Error` across realms.
        const name = (error as { name?: unknown } | null)?.name;
        return { ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'error' };
      }
      if (response.ok) {
        try {
          return { ok: true, value: await response.json() };
        } catch {
          return { ok: false, reason: 'error', status: response.status };
        }
      }
      if (response.status === 429 && attempt === 0) {
        const waitMs = retryAfterMs(response.headers.get('retry-after'));
        if (waitMs !== null && waitMs <= maxRetryAfterMs) {
          await sleep(waitMs);
          continue;
        }
        return { ok: false, reason: 'rate_limited', status: 429 };
      }
      return { ok: false, reason: reasonFor(response.status), status: response.status };
    }
    return { ok: false, reason: 'rate_limited', status: 429 };
  }

  /** `total` alone (a limit=1 read), for the nav link. */
  async function countPublished(): Promise<Result<number>> {
    const res = await getJson('/articles', { limit: '1', offset: '0' });
    if (!res.ok) return res;
    const total = (res.value as { total?: unknown })?.total;
    return typeof total === 'number' && total >= 0 ? { ok: true, value: total } : { ok: false, reason: 'error' };
  }

  /** Every published article, newest first, paging through `total` 50 at a time. */
  async function listAll(): Promise<Result<HeyCatchSummary[]>> {
    const articles: HeyCatchSummary[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await getJson('/articles', { limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
      if (!res.ok) return res;
      const body = res.value as { articles?: unknown; total?: unknown };
      if (!Array.isArray(body?.articles) || typeof body.total !== 'number') return { ok: false, reason: 'error' };
      const batch = body.articles.filter(isSummary);
      articles.push(...batch);
      if (articles.length >= body.total || body.articles.length === 0) return { ok: true, value: articles };
    }
    // Out of pages before `total`: an incomplete list must not count as the
    // whole one, or the sync would unpublish everything past the cap.
    return { ok: false, reason: 'error' };
  }

  async function getArticle(slug: string): Promise<Result<HeyCatchArticle>> {
    const res = await getJson(`/articles/${encodeURIComponent(slug)}`);
    if (!res.ok) return res;
    const article = (res.value as { article?: unknown })?.article;
    return isSummary(article) ? { ok: true, value: article as HeyCatchArticle } : { ok: false, reason: 'error' };
  }

  return { countPublished, listAll, getArticle };
}

export type HeyCatchClient = ReturnType<typeof createHeyCatchClient>;

function reasonFor(status: number): FailureReason {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  return 'error';
}

/** Retry-After in seconds or as an HTTP date; null when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

function isSummary(value: unknown): value is HeyCatchSummary {
  const v = value as HeyCatchSummary | null;
  return Boolean(v) && typeof v?.slug === 'string' && v.slug.length > 0 && typeof v.title === 'string';
}

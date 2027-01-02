/** @jest-environment node */
import { createHeyCatchClient, type FetchLike } from '../heycatch';
import { createBlogService } from '../service';
import { createMemoryBlogStore, type BlogStore } from '../store';
import type { HeyCatchArticle, StoredArticle } from '../types';

// The read path against a stand-in HeyCatch (a fetch that answers like the API)
// and the in-memory copy, which behaves like the Mongo one (store.test.ts).

const KEY = 'hck_lv_service_test';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function article(slug: string, overrides: Partial<HeyCatchArticle> = {}): HeyCatchArticle {
  return {
    slug,
    title: `Title ${slug}`,
    meta_description: `About ${slug}`,
    published: '2026-12-10',
    updated: '2026-12-11',
    read_time: 4,
    language: 'en',
    featured_image: '',
    hero_image_url: '',
    content_html: `<h2>Key takeaways</h2><ul><li>${slug}</li></ul><h2 id="one">One</h2><p>Body</p>`,
    jsonLd: { '@type': 'Article', headline: `Title ${slug}` },
    ...overrides,
  };
}

function stored(slug: string, overrides: Partial<StoredArticle> = {}): StoredArticle {
  return {
    slug,
    title: `Stored ${slug}`,
    meta_description: '',
    published: '2026-11-01',
    updated: '2026-11-02',
    source_revision: '2026-11-02',
    read_time: 3,
    language: 'en',
    content_html: '<p>stored</p>',
    jsonLd: null,
    hero_image_source: '',
    has_hero_image: false,
    published_state: true,
    source: 'heycatch',
    synced_at: new Date('2026-11-02T00:00:00Z'),
    unpublished_at: null,
    ...overrides,
  };
}

/** A HeyCatch that publishes `articles`, or answers every request with `failWith`. */
function heycatch(articles: HeyCatchArticle[], failWith?: number | 'timeout') {
  return jest.fn<Promise<Response>, Parameters<FetchLike>>(async (url: string, init?: RequestInit) => {
    if (failWith === 'timeout') {
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    }
    if (typeof failWith === 'number') return json({ error: 'x' }, failWith);
    const u = new URL(url);
    const slug = decodeURIComponent(u.pathname.replace(/^\/v1\/articles\/?/, ''));
    if (slug) {
      const found = articles.find((a) => a.slug === slug);
      return found ? json({ article: found }) : json({ error: 'not found' }, 404);
    }
    const limit = Number(u.searchParams.get('limit'));
    const offset = Number(u.searchParams.get('offset'));
    // The list endpoint carries no content_html or jsonLd.
    const page = articles.slice(offset, offset + limit).map((a) => {
      const summary: Partial<HeyCatchArticle> = { ...a };
      delete summary.content_html;
      delete summary.jsonLd;
      return summary;
    });
    return json({ articles: page, total: articles.length, limit, offset });
  });
}

/** A store whose every method rejects, like a database that is down. */
function brokenStore(message: string): BlogStore {
  // `then` stays undefined, so awaiting the store itself does not hang.
  return new Proxy({} as BlogStore, {
    get: (_target, prop) =>
      prop === 'then'
        ? undefined
        : async () => {
            throw new Error(message);
          },
  });
}

function setup(opts: {
  articles?: HeyCatchArticle[];
  failWith?: number | 'timeout';
  enabled?: boolean;
  seed?: StoredArticle[];
  store?: BlogStore;
  fetchImage?: (url: string) => Promise<{ contentType: string; data: Uint8Array } | null>;
}) {
  const fetch = heycatch(opts.articles ?? [], opts.failWith);
  const enabled = opts.enabled ?? true;
  const config = enabled ? { enabled: true, apiKey: KEY } : { enabled: false };
  const memory = createMemoryBlogStore(opts.seed ?? []);
  const log = jest.fn();
  const service = createBlogService({
    enabled,
    client: createHeyCatchClient(config, { fetch, timeoutMs: 20 }),
    store: async () => opts.store ?? memory,
    fetchImage: opts.fetchImage,
    syncIntervalMs: 0,
    now: () => new Date('2027-01-02T12:00:00Z'),
    log,
  });
  return { service, fetch, memory, log };
}

describe('listing /blog', () => {
  test('lists every published article from HeyCatch, newest first, more than 50', async () => {
    const articles = Array.from({ length: 60 }, (_, i) => article(`a-${String(i).padStart(2, '0')}`));
    const { service } = setup({ articles });
    const list = await service.listArticles();
    expect(list).toHaveLength(60);
    expect(list[0]).toEqual({ slug: 'a-00', title: 'Title a-00', published: '2026-12-10', updated: '2026-12-11', read_time: 4 });
  });

  test('a successful read writes each article, with its content, into the copy', async () => {
    const { service, memory } = setup({ articles: [article('first'), article('second')] });
    await service.listArticles();
    expect(memory.articles.get('first')).toMatchObject({
      slug: 'first',
      title: 'Title first',
      meta_description: 'About first',
      published: '2026-12-10',
      updated: '2026-12-11',
      read_time: 4,
      language: 'en',
      content_html: article('first').content_html,
      jsonLd: { '@type': 'Article', headline: 'Title first' },
      published_state: true,
      source: 'heycatch',
    });
    expect(memory.articles.size).toBe(2);
  });

  test('an unchanged article is not fetched again', async () => {
    const { service, fetch } = setup({ articles: [article('same')] });
    await service.listArticles();
    const detailCalls = () => fetch.mock.calls.filter(([url]) => new URL(url).pathname !== '/v1/articles').length;
    expect(detailCalls()).toBe(1);
    await service.listArticles();
    expect(detailCalls()).toBe(1);
  });

  test('an updated article is fetched and rewritten', async () => {
    const { service, memory } = setup({
      articles: [article('upd', { updated: '2026-12-20', content_html: '<p>new</p>' })],
      seed: [stored('upd', { updated: '2026-11-02', content_html: '<p>old</p>' })],
    });
    await service.listArticles();
    expect(memory.articles.get('upd')).toMatchObject({ updated: '2026-12-20', content_html: '<p>new</p>' });
  });

  test('an article HeyCatch no longer lists is marked unpublished and kept', async () => {
    const { service, memory } = setup({ articles: [article('kept')], seed: [stored('gone'), stored('kept')] });
    const list = await service.listArticles();
    expect(list.map((a) => a.slug)).toEqual(['kept']);
    expect(memory.articles.get('gone')).toMatchObject({ published_state: false, unpublished_at: new Date('2027-01-02T12:00:00Z') });
    expect(await service.listArticles()).toHaveLength(1);
  });

  test.each([401, 403, 500, 'timeout'] as const)('HeyCatch %p: serves the stored copy, without throwing', async (failWith) => {
    const { service, log } = setup({
      failWith,
      seed: [stored('older', { published: '2026-10-01' }), stored('newer', { published: '2026-11-01' }), stored('hidden', { published_state: false })],
    });
    const list = await service.listArticles();
    expect(list.map((a) => a.slug)).toEqual(['newer', 'older']);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).not.toContain(KEY);
  });

  test('HeyCatch failing and an empty copy: the empty state', async () => {
    const { service } = setup({ failWith: 403 });
    expect(await service.listArticles()).toEqual([]);
  });

  test('logs a failure once, not on every request', async () => {
    const { service, log } = setup({ failWith: 403 });
    await service.listArticles();
    await service.listArticles();
    await service.getArticle('x');
    expect(log).toHaveBeenCalledTimes(1);
  });

  test('the database failing too: the empty state, not a crash', async () => {
    const broken = brokenStore('connect ECONNREFUSED');
    const { service } = setup({ failWith: 500, store: broken });
    await expect(service.listArticles()).resolves.toEqual([]);
    await expect(service.getArticle('x')).resolves.toBeNull();
    await expect(service.countArticles()).resolves.toBe(0);
  });

  test('the database failing while HeyCatch answers: HeyCatch content still shows', async () => {
    const broken = brokenStore('down');
    const { service } = setup({ articles: [article('live')], store: broken });
    expect((await service.listArticles()).map((a) => a.slug)).toEqual(['live']);
    expect(await service.getArticle('live')).toMatchObject({ slug: 'live', content_html: article('live').content_html });
  });
});

describe('one article', () => {
  test('comes from HeyCatch and is written into the copy', async () => {
    const { service, memory } = setup({ articles: [article('one')] });
    expect(await service.getArticle('one')).toMatchObject({ slug: 'one', title: 'Title one' });
    expect(memory.articles.get('one')?.content_html).toBe(article('one').content_html);
  });

  test('unknown to HeyCatch: 404 (null), and a stored copy of it is marked unpublished', async () => {
    const { service, memory } = setup({ articles: [], seed: [stored('withdrawn')] });
    expect(await service.getArticle('withdrawn')).toBeNull();
    expect(memory.articles.get('withdrawn')?.published_state).toBe(false);
    expect(await service.getArticle('never-existed')).toBeNull();
  });

  test.each([401, 403, 503, 'timeout'] as const)('HeyCatch %p: served from the copy', async (failWith) => {
    const { service } = setup({ failWith, seed: [stored('kept')] });
    expect(await service.getArticle('kept')).toMatchObject({ slug: 'kept', content_html: '<p>stored</p>' });
    expect(await service.getArticle('missing')).toBeNull();
  });

  test('an unpublished copy is not served', async () => {
    const { service } = setup({ failWith: 403, seed: [stored('off', { published_state: false })] });
    expect(await service.getArticle('off')).toBeNull();
  });

  test('rejects an empty or absurdly long slug without asking anyone', async () => {
    const { service, fetch } = setup({ articles: [] });
    expect(await service.getArticle('')).toBeNull();
    expect(await service.getArticle('x'.repeat(301))).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the switch off', () => {
  test('makes no request to HeyCatch at all and serves the copy, quietly', async () => {
    const { service, fetch, log } = setup({ enabled: false, seed: [stored('a'), stored('b', { published: '2026-12-01' })] });
    expect((await service.listArticles()).map((a) => a.slug)).toEqual(['b', 'a']);
    expect(await service.getArticle('a')).toMatchObject({ slug: 'a' });
    expect(await service.countArticles()).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  test('with an empty copy: the empty state and a zero count', async () => {
    const { service, fetch } = setup({ enabled: false });
    expect(await service.listArticles()).toEqual([]);
    expect(await service.countArticles()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the nav count', () => {
  test('is HeyCatch total while it answers', async () => {
    const { service } = setup({ articles: [article('a'), article('b'), article('c')] });
    expect(await service.countArticles()).toBe(3);
  });

  test('is zero when HeyCatch has nothing published', async () => {
    expect(await setup({ articles: [] }).service.countArticles()).toBe(0);
  });

  test('falls back to the copy when HeyCatch fails', async () => {
    expect(await setup({ failWith: 403, seed: [stored('a')] }).service.countArticles()).toBe(1);
  });
});

describe('hero images', () => {
  const png = new Uint8Array([137, 80, 78, 71]);

  test('a hero image is copied into our storage once, never hot-linked', async () => {
    const fetchImage = jest.fn(async () => ({ contentType: 'image/png', data: png }));
    const withHero = article('pic', { hero_image_url: 'https://cdn.heycatch.ai/pic.png' });
    const { service, memory } = setup({ articles: [withHero], fetchImage });
    await service.listArticles();
    expect(memory.articles.get('pic')).toMatchObject({ hero_image_source: 'https://cdn.heycatch.ai/pic.png', has_hero_image: true });
    expect(memory.images.get('pic')).toMatchObject({ content_type: 'image/png', data: png });
    await service.getArticle('pic');
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  test('featured_image counts too; a failed download shows no image', async () => {
    const fetchImage = jest.fn(async () => null);
    const { service, memory } = setup({ articles: [article('f', { featured_image: 'https://cdn.heycatch.ai/f.png' })], fetchImage });
    await service.getArticle('f');
    expect(memory.articles.get('f')).toMatchObject({ has_hero_image: false });
    expect(memory.images.size).toBe(0);
  });

  test('no image today: nothing is downloaded', async () => {
    const fetchImage = jest.fn();
    await setup({ articles: [article('plain')], fetchImage }).service.listArticles();
    expect(fetchImage).not.toHaveBeenCalled();
  });
});

describe('keeping the copy current (review findings on #1525)', () => {
  const detailCalls = (fetch: jest.Mock) => fetch.mock.calls.filter(([url]) => new URL(url).pathname !== '/v1/articles').length;

  test('a second revision on the same day is still picked up', async () => {
    const articles = [article('same-day', { updated_at: '2026-12-20T09:00:00Z', title: 'First' })];
    const { service, memory, fetch } = setup({ articles });
    await service.listArticles();
    articles[0] = article('same-day', { updated_at: '2026-12-20T15:30:00Z', title: 'Corrected' });
    await service.listArticles();
    expect(detailCalls(fetch)).toBe(2);
    expect(memory.articles.get('same-day')).toMatchObject({ title: 'Corrected', source_revision: '2026-12-20T15:30:00Z' });
  });

  test('an article with no updated stamp is fetched once, not on every sync', async () => {
    const { service, fetch } = setup({ articles: [article('undated', { updated: undefined })] });
    await service.listArticles();
    await service.listArticles();
    await service.listArticles();
    expect(detailCalls(fetch)).toBe(1);
  });

  test('a slow HeyCatch detail fetch does not hold /blog up; the copy catches up afterwards', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = heycatch([article('slow')]);
    const fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname !== '/v1/articles') await gate;
      return inner(url, init);
    });
    const memory = createMemoryBlogStore();
    const service = createBlogService({
      enabled: true,
      client: createHeyCatchClient({ enabled: true, apiKey: KEY }, { fetch, timeoutMs: 10_000 }),
      store: async () => memory,
      syncIntervalMs: 0,
      syncWaitMs: 20,
      log: () => undefined,
    });

    expect((await service.listArticles()).map((a) => a.slug)).toEqual(['slow']);
    expect(memory.articles.size).toBe(0);
    // A second request while the first sync is still running starts no second one.
    await service.listArticles();
    expect(detailCalls(fetch)).toBe(1);

    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(memory.articles.get('slow')).toMatchObject({ slug: 'slow' });
  });
});

describe('a detail fetch that keeps failing', () => {
  test('sits out for a while, so articles after it still sync', async () => {
    let clock = new Date('2027-01-02T12:00:00Z').getTime();
    const articles = [article('broken-1'), article('broken-2'), article('fine')];
    const inner = heycatch(articles);
    const fetch = jest.fn(async (url: string, init?: RequestInit) =>
      new URL(url).pathname.startsWith('/v1/articles/broken') ? json({ error: 'x' }, 500) : inner(url, init)
    );
    const memory = createMemoryBlogStore();
    const service = createBlogService({
      enabled: true,
      client: createHeyCatchClient({ enabled: true, apiKey: KEY }, { fetch }),
      store: async () => memory,
      syncIntervalMs: 0,
      maxDetailFetchesPerSync: 2,
      failedRetryMs: 60_000,
      now: () => new Date(clock),
      log: () => undefined,
    });

    await service.listArticles(); // spends both fetches on the broken ones
    expect(memory.articles.has('fine')).toBe(false);
    await service.listArticles(); // they sit out; "fine" gets its turn
    expect(memory.articles.has('fine')).toBe(true);

    const tried = () => fetch.mock.calls.filter(([url]) => new URL(url).pathname === '/v1/articles/broken-1').length;
    expect(tried()).toBe(1);
    clock += 61_000;
    await service.listArticles(); // retried once the wait is over
    expect(tried()).toBe(2);
  });
});

describe('a hero image that failed to copy', () => {
  test('is retried on a later sync once the wait is over', async () => {
    let clock = new Date('2027-01-02T12:00:00Z').getTime();
    const png = new Uint8Array([1, 2, 3]);
    const fetchImage = jest
      .fn<Promise<{ contentType: string; data: Uint8Array } | null>, [string]>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ contentType: 'image/png', data: png });
    const memory = createMemoryBlogStore();
    const service = createBlogService({
      enabled: true,
      client: createHeyCatchClient(
        { enabled: true, apiKey: KEY },
        { fetch: heycatch([article('pic', { hero_image_url: 'https://cdn.heycatch.ai/p.png' })]) }
      ),
      store: async () => memory,
      fetchImage,
      syncIntervalMs: 0,
      failedRetryMs: 60_000,
      now: () => new Date(clock),
      log: () => undefined,
    });

    await service.listArticles();
    expect(memory.articles.get('pic')?.has_hero_image).toBe(false);
    await service.listArticles(); // still inside the wait: no second download
    expect(fetchImage).toHaveBeenCalledTimes(1);

    clock += 61_000;
    await service.listArticles();
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(memory.articles.get('pic')?.has_hero_image).toBe(true);
    expect(memory.images.get('pic')?.data).toEqual(png);
  });
});

describe('page views and a failing image host', () => {
  test('a view does not retry a failed image download until the wait is over', async () => {
    let clock = new Date('2027-01-02T12:00:00Z').getTime();
    const fetchImage = jest.fn<Promise<{ contentType: string; data: Uint8Array } | null>, [string]>().mockResolvedValue(null);
    const service = createBlogService({
      enabled: true,
      client: createHeyCatchClient(
        { enabled: true, apiKey: KEY },
        { fetch: heycatch([article('pic', { hero_image_url: 'https://cdn.heycatch.ai/p.png' })]) }
      ),
      store: async () => createMemoryBlogStore(),
      fetchImage,
      failedRetryMs: 60_000,
      now: () => new Date(clock),
      log: () => undefined,
    });

    await service.getArticle('pic');
    await service.getArticle('pic');
    await service.getArticle('pic');
    expect(fetchImage).toHaveBeenCalledTimes(1);
    clock += 61_000;
    await service.getArticle('pic');
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });
});

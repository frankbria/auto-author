/** @jest-environment node */
import { readHeyCatchConfig } from '../config';
import { createHeyCatchClient, retryAfterMs, type FetchLike } from '../heycatch';

// HeyCatch is an outside service, so these tests stand it up as a fetch that
// answers like the API does (its guide: ops/heycatch-guide/blog-agents.md).

const KEY = 'hck_lv_test_key_123';
const ON = { enabled: true, apiKey: KEY };

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function summaries(from: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    slug: `article-${from + i}`,
    title: `Article ${from + i}`,
    published: '2026-12-01',
    updated: '2026-12-02',
    read_time: 5,
  }));
}

/** A fake list endpoint holding `total` articles. */
function listApi(total: number): jest.MockedFunction<FetchLike> {
  return jest.fn(async (url: string) => {
    const u = new URL(url);
    const limit = Number(u.searchParams.get('limit'));
    const offset = Number(u.searchParams.get('offset'));
    const count = Math.max(0, Math.min(limit, total - offset));
    return json({ articles: summaries(offset, count), total, limit, offset });
  });
}

describe('the switch', () => {
  test('is on with a key and no HEYCATCH_ENABLED', () => {
    expect(readHeyCatchConfig({ HEYCATCH_API_KEY: KEY })).toEqual({ enabled: true, apiKey: KEY });
  });

  test.each(['false', 'FALSE', '0', 'off', 'no', ' false '])('HEYCATCH_ENABLED=%p turns it off', (value) => {
    expect(readHeyCatchConfig({ HEYCATCH_API_KEY: KEY, HEYCATCH_ENABLED: value })).toEqual({ enabled: false });
  });

  test('no key at all turns it off, whatever HEYCATCH_ENABLED says', () => {
    expect(readHeyCatchConfig({ HEYCATCH_ENABLED: 'true' })).toEqual({ enabled: false });
    expect(readHeyCatchConfig({ HEYCATCH_API_KEY: '   ' })).toEqual({ enabled: false });
  });

  test('reads the two server-side variables by default', () => {
    const saved = { ...process.env };
    process.env.HEYCATCH_API_KEY = KEY;
    process.env.HEYCATCH_ENABLED = 'true';
    try {
      expect(readHeyCatchConfig()).toEqual({ enabled: true, apiKey: KEY });
    } finally {
      process.env = saved;
    }
  });
});

describe('the HeyCatch client', () => {
  test('makes no request at all when switched off', async () => {
    const fetch = jest.fn();
    const client = createHeyCatchClient({ enabled: false }, { fetch });
    expect(await client.listAll()).toEqual({ ok: false, reason: 'disabled' });
    expect(await client.getArticle('x')).toEqual({ ok: false, reason: 'disabled' });
    expect(await client.countPublished()).toEqual({ ok: false, reason: 'disabled' });
    expect(fetch).not.toHaveBeenCalled();
  });

  test('sends the key as the key query parameter only, with no headers of its own', async () => {
    const fetch = listApi(1);
    await createHeyCatchClient(ON, { fetch }).listAll();
    const [url, init] = fetch.mock.calls[0];
    expect(new URL(url).origin + new URL(url).pathname).toBe('https://api.heycatch.ai/v1/articles');
    expect(new URL(url).searchParams.get('key')).toBe(KEY);
    expect(init?.headers).toBeUndefined();
    expect(init?.method).toBe('GET');
  });

  test('passes extra fetch options through (Next revalidation)', async () => {
    const fetch = listApi(0);
    await createHeyCatchClient(ON, { fetch, fetchInit: { next: { revalidate: 120 } } }).listAll();
    expect(fetch.mock.calls[0][1]).toMatchObject({ next: { revalidate: 120 } });
  });

  test('pages through total 50 at a time and lists every article (more than 50)', async () => {
    const fetch = listApi(123);
    const res = await createHeyCatchClient(ON, { fetch }).listAll();
    expect(res.ok && res.value).toHaveLength(123);
    expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get('offset'))).toEqual(['0', '50', '100']);
    expect(fetch.mock.calls.every(([url]) => new URL(url).searchParams.get('limit') === '50')).toBe(true);
  });

  test('stops when a page comes back empty, even if total says more', async () => {
    const fetch = jest.fn(async () => json({ articles: [], total: 10, limit: 50, offset: 0 }));
    const res = await createHeyCatchClient(ON, { fetch }).listAll();
    expect(res).toEqual({ ok: true, value: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('reads the count for the nav link with limit=1', async () => {
    const fetch = listApi(7);
    expect(await createHeyCatchClient(ON, { fetch }).countPublished()).toEqual({ ok: true, value: 7 });
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get('limit')).toBe('1');
  });

  test('url-encodes the slug for one article', async () => {
    const fetch = jest.fn<Promise<Response>, [string, RequestInit?]>(async () => json({ article: { slug: 'a b/c', title: 'T', content_html: '<p>x</p>' } }));
    const res = await createHeyCatchClient(ON, { fetch }).getArticle('a b/c');
    expect(res.ok).toBe(true);
    expect(new URL(fetch.mock.calls[0][0]).pathname).toBe('/v1/articles/a%20b%2Fc');
  });

  test.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [500, 'error'],
  ])('answers %i as %s without throwing', async (status, reason) => {
    const fetch = jest.fn(async () => json({ error: 'nope', hint: 'x' }, status));
    expect(await createHeyCatchClient(ON, { fetch }).getArticle('a')).toEqual({ ok: false, reason, status });
  });

  test('a timeout is a timeout, not a crash', async () => {
    const fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
      return json({});
    });
    const res = await createHeyCatchClient(ON, { fetch, timeoutMs: 20 }).listAll();
    expect(res).toEqual({ ok: false, reason: 'timeout' });
  });

  test('a network failure is an error, and the key is in no result', async () => {
    const fetch = jest.fn(async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    });
    const res = await createHeyCatchClient(ON, { fetch }).listAll();
    expect(res).toEqual({ ok: false, reason: 'error' });
    expect(JSON.stringify(res)).not.toContain(KEY);
  });

  test('an unreadable body is an error', async () => {
    const fetch = jest.fn(async () => new Response('<html>', { status: 200 }));
    expect(await createHeyCatchClient(ON, { fetch }).listAll()).toEqual({ ok: false, reason: 'error', status: 200 });
    const fetch2 = jest.fn(async () => json({ nothing: true }));
    expect(await createHeyCatchClient(ON, { fetch: fetch2 }).listAll()).toEqual({ ok: false, reason: 'error' });
    expect(await createHeyCatchClient(ON, { fetch: fetch2 }).getArticle('a')).toEqual({ ok: false, reason: 'error' });
    expect(await createHeyCatchClient(ON, { fetch: fetch2 }).countPublished()).toEqual({ ok: false, reason: 'error' });
  });

  test('429: waits Retry-After once, then tries once more', async () => {
    const sleep = jest.fn(async () => undefined);
    const fetch = jest
      .fn<Promise<Response>, [string, RequestInit?]>()
      .mockResolvedValueOnce(json({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(json({ articles: [], total: 0, limit: 50, offset: 0 }));
    const res = await createHeyCatchClient(ON, { fetch, sleep }).listAll();
    expect(res).toEqual({ ok: true, value: [] });
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test('429 twice: gives up after the one retry, never a loop', async () => {
    const sleep = jest.fn(async () => undefined);
    const fetch = jest.fn(async () => json({}, 429, { 'retry-after': '1' }));
    const res = await createHeyCatchClient(ON, { fetch, sleep }).getArticle('a');
    expect(res).toEqual({ ok: false, reason: 'rate_limited', status: 429 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  test('429 with a long or missing Retry-After: no waiting inside a page request', async () => {
    const sleep = jest.fn(async () => undefined);
    const long = jest.fn(async () => json({}, 429, { 'retry-after': '600' }));
    expect(await createHeyCatchClient(ON, { fetch: long, sleep }).listAll()).toEqual({
      ok: false,
      reason: 'rate_limited',
      status: 429,
    });
    const none = jest.fn(async () => json({}, 429));
    expect((await createHeyCatchClient(ON, { fetch: none, sleep }).listAll()).ok).toBe(false);
    expect(sleep).not.toHaveBeenCalled();
    expect(long).toHaveBeenCalledTimes(1);
  });

  test('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterMs('3')).toBe(3000);
    expect(retryAfterMs(null)).toBeNull();
    expect(retryAfterMs('soon')).toBeNull();
    const now = Date.parse('2027-01-02T00:00:00Z');
    expect(retryAfterMs('Sat, 02 Jan 2027 00:00:04 GMT', now)).toBe(4000);
    expect(retryAfterMs('Fri, 01 Jan 2027 00:00:00 GMT', now)).toBe(0);
  });
});

describe('a listing longer than the page cap', () => {
  test('is a failure, not a shortened list the sync could unpublish from', async () => {
    const fetch = listApi(5001);
    const res = await createHeyCatchClient(ON, { fetch }).listAll();
    expect(res).toEqual({ ok: false, reason: 'error' });
    expect(fetch).toHaveBeenCalledTimes(100);
  });

  test('exactly at the cap is still complete', async () => {
    const res = await createHeyCatchClient(ON, { fetch: listApi(5000) }).listAll();
    expect(res.ok && res.value.length).toBe(5000);
  });
});

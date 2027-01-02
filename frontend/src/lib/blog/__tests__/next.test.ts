/** @jest-environment node */
// The Next.js wiring: the switch reaches the service, the fetch cache is set,
// and the nav check never throws. The pieces it joins are tested on their own.

jest.mock('server-only', () => ({}));

const listArticles = jest.fn();
const getArticle = jest.fn();
const countArticles = jest.fn();
const createBlogService = jest.fn<object, unknown[]>(() => ({ listArticles, getArticle, countArticles }));
const createHeyCatchClient = jest.fn<object, unknown[]>(() => ({}));

jest.mock('../service', () => ({ createBlogService: (...args: unknown[]) => createBlogService(...args) }));
jest.mock('../heycatch', () => ({ createHeyCatchClient: (...args: unknown[]) => createHeyCatchClient(...args) }));

const ENV = { ...process.env };

async function load(env: Record<string, string | undefined>) {
  jest.resetModules();
  createBlogService.mockClear();
  createHeyCatchClient.mockClear();
  process.env = { ...ENV, ...env };
  return import('../next');
}

afterEach(() => {
  process.env = { ...ENV };
});

describe('the blog wiring', () => {
  test('switched on: the service is enabled and HeyCatch reads are cached for 120 s', async () => {
    const next = await load({ HEYCATCH_ENABLED: 'true', HEYCATCH_API_KEY: 'hck_lv_test' });
    countArticles.mockResolvedValue(3);
    expect(await next.hasBlogArticles()).toBe(true);
    expect(createBlogService.mock.calls[0][0]).toMatchObject({ enabled: true });
    expect(createHeyCatchClient.mock.calls[0][1]).toEqual({ fetchInit: { next: { revalidate: 120 } } });
  });

  test.each([
    ['HEYCATCH_ENABLED=false', { HEYCATCH_ENABLED: 'false', HEYCATCH_API_KEY: 'hck_lv_test' }],
    ['no key', { HEYCATCH_ENABLED: 'true', HEYCATCH_API_KEY: '' }],
  ])('switched off (%s): the service is disabled', async (_name, env) => {
    const next = await load(env);
    countArticles.mockResolvedValue(0);
    expect(await next.hasBlogArticles()).toBe(false);
    expect(createBlogService.mock.calls[0][0]).toMatchObject({ enabled: false });
  });

  test('the nav check answers false rather than throwing', async () => {
    const next = await load({});
    countArticles.mockRejectedValue(new Error('unexpected'));
    await expect(next.hasBlogArticles()).resolves.toBe(false);
  });

  test('builds the service once', async () => {
    const next = await load({});
    listArticles.mockResolvedValue([]);
    getArticle.mockResolvedValue(null);
    await next.listBlogArticles();
    await next.getBlogArticle('a');
    expect(createBlogService).toHaveBeenCalledTimes(1);
  });
});

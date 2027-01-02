/** @jest-environment node */
import { createImageFetcher } from '../image';

const png = (n: number) => new Uint8Array(n).fill(7);

function respond(body: BodyInit | null, headers: Record<string, string>, status = 200) {
  return jest.fn<Promise<Response>, [string, RequestInit?]>(async () => new Response(body, { status, headers }));
}

describe('copying a hero image', () => {
  test('downloads an image over https, without following redirects', async () => {
    const fetch = respond(png(10), { 'content-type': 'image/png; charset=binary' });
    const image = await createImageFetcher({ fetch })('https://cdn.heycatch.ai/a.png');
    expect(image).toEqual({ contentType: 'image/png', data: png(10) });
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error', cache: 'no-store' });
  });

  test.each(['http://cdn.heycatch.ai/a.png', 'ftp://x/a.png', 'data:image/png;base64,AAAA', '/local.png', ''])(
    'refuses %p without a request',
    async (url) => {
      const fetch = respond(png(1), { 'content-type': 'image/png' });
      expect(await createImageFetcher({ fetch })(url)).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  test.each(['text/html', 'image/svg+xml', 'application/octet-stream', ''])('refuses content type %p', async (type) => {
    const fetch = respond(png(4), type ? { 'content-type': type } : {});
    expect(await createImageFetcher({ fetch })('https://cdn.test/a')).toBeNull();
  });

  test('refuses an error status', async () => {
    const fetch = respond(png(4), { 'content-type': 'image/png' }, 404);
    expect(await createImageFetcher({ fetch })('https://cdn.test/a')).toBeNull();
  });

  test('refuses a declared size over the cap before reading it', async () => {
    const fetch = respond(png(4), { 'content-type': 'image/png', 'content-length': '999' });
    expect(await createImageFetcher({ fetch, maxBytes: 100 })('https://cdn.test/a')).toBeNull();
  });

  test('stops reading a body with no declared size once it passes the cap', async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(png(40));
      },
    });
    const fetch = respond(endless, { 'content-type': 'image/webp' });
    expect(await createImageFetcher({ fetch, maxBytes: 100 })('https://cdn.test/a')).toBeNull();
    expect(pulled).toBeLessThan(10);
  });

  test('joins a body that arrives in pieces', async () => {
    const pieces = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });
    const fetch = respond(pieces, { 'content-type': 'image/jpeg' });
    expect(await createImageFetcher({ fetch })('https://cdn.test/a')).toEqual({ contentType: 'image/jpeg', data: new Uint8Array([1, 2, 3]) });
  });

  test('an empty body, a network error or a broken stream gives no image', async () => {
    expect(await createImageFetcher({ fetch: respond(new Uint8Array(0), { 'content-type': 'image/png' }) })('https://cdn.test/a')).toBeNull();
    const failing = jest.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await createImageFetcher({ fetch: failing })('https://cdn.test/a')).toBeNull();
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('reset'));
      },
    });
    expect(await createImageFetcher({ fetch: respond(broken, { 'content-type': 'image/png' }) })('https://cdn.test/a')).toBeNull();
  });
});

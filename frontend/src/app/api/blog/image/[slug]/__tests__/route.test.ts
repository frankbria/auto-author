/** @jest-environment node */
import { GET } from '../route';
import { getBlogStore } from '@/lib/blog/next';
import { createMemoryBlogStore } from '@/lib/blog/store';

jest.mock('@/lib/blog/next', () => ({ getBlogStore: jest.fn() }));

const store = getBlogStore as jest.Mock;
const call = (slug: string) => GET(new Request('https://app.autoauthor.app/api/blog/image/x'), { params: Promise.resolve({ slug }) });

describe('GET /api/blog/image/{slug}', () => {
  test('serves the stored copy with its type, locked down', async () => {
    const memory = createMemoryBlogStore();
    await memory.putImage({ slug: 'my post', source_url: 'https://cdn.test/a.png', content_type: 'image/png', data: new Uint8Array([9, 8, 7]), fetched_at: new Date() });
    store.mockResolvedValue(memory);

    const res = await call('my%20post');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([9, 8, 7]);
  });

  test('no stored image: 404', async () => {
    store.mockResolvedValue(createMemoryBlogStore());
    expect((await call('none')).status).toBe(404);
  });

  test('the database down: 404, not a crash', async () => {
    store.mockRejectedValue(new Error('down'));
    expect((await call('x')).status).toBe(404);
  });
});

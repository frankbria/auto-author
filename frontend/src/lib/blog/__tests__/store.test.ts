/** @jest-environment node */
import os from 'node:os';
import { MongoClient, type Db } from 'mongodb';
import { createMemoryBlogStore, createMongoBlogStore, type BlogStore } from '../store';
import type { StoredArticle } from '../types';

// The stored copy against a real MongoDB (CI's Frontend Tests job runs one),
// and the in-memory store the service tests use, held to the same behaviour.
// Without TEST_MONGO_URI the Mongo half is skipped locally and FAILS in CI, so
// it can never pass by not running.

const MONGO = process.env.TEST_MONGO_URI;

function stored(slug: string, overrides: Partial<StoredArticle> = {}): StoredArticle {
  return {
    slug,
    title: `Title ${slug}`,
    meta_description: `About ${slug}`,
    published: '2026-12-01',
    updated: '2026-12-02',
    source_revision: '2026-12-02',
    read_time: 5,
    language: 'en',
    content_html: `<p>${slug}</p>`,
    jsonLd: { '@type': 'Article' },
    hero_image_source: '',
    has_hero_image: false,
    published_state: true,
    source: 'heycatch',
    synced_at: new Date('2027-01-01T00:00:00Z'),
    unpublished_at: null,
    ...overrides,
  };
}

function behavesLikeTheCopy(name: string, make: () => Promise<BlogStore>) {
  describe(name, () => {
    let store: BlogStore;
    beforeEach(async () => {
      store = await make();
    });

    test('upserts by slug: a second write replaces the first', async () => {
      await store.upsert(stored('a'));
      await store.upsert(stored('a', { title: 'Renamed', content_html: '<p>v2</p>' }));
      expect(await store.get('a')).toMatchObject({ title: 'Renamed', content_html: '<p>v2</p>' });
      expect(await store.countPublished()).toBe(1);
    });

    test('lists published articles newest first, title/date/read time only', async () => {
      await store.upsert(stored('old', { published: '2026-10-01' }));
      await store.upsert(stored('new', { published: '2026-12-15' }));
      await store.upsert(stored('off', { published_state: false }));
      expect(await store.listPublished()).toEqual([
        { slug: 'new', title: 'Title new', published: '2026-12-15', updated: '2026-12-02', read_time: 5 },
        { slug: 'old', title: 'Title old', published: '2026-10-01', updated: '2026-12-02', read_time: 5 },
      ]);
    });

    test('unpublishes what HeyCatch no longer lists, keeping the rows', async () => {
      await store.upsert(stored('keep'));
      await store.upsert(stored('drop1'));
      await store.upsert(stored('drop2'));
      const at = new Date('2027-01-02T00:00:00Z');
      expect(await store.unpublishAllExcept(['keep'], at)).toBe(2);
      expect((await store.listPublished()).map((a) => a.slug)).toEqual(['keep']);
      expect(await store.get('drop1')).toMatchObject({ published_state: false, unpublished_at: at, content_html: '<p>drop1</p>' });
      expect(await store.getPublished('drop1')).toBeNull();
    });

    test('unpublishes one article by slug', async () => {
      await store.upsert(stored('x'));
      await store.unpublish('x', new Date('2027-01-02T00:00:00Z'));
      expect(await store.getPublished('x')).toBeNull();
      expect(await store.countPublished()).toBe(0);
    });

    test('a slug is matched as a string, never as a query', async () => {
      await store.upsert(stored('real'));
      expect(await store.getPublished({ $ne: 'nothing' } as unknown as string)).toBeNull();
    });

    test('keeps and returns a hero image as bytes', async () => {
      const data = new Uint8Array([1, 2, 3, 250]);
      await store.putImage({ slug: 'pic', source_url: 'https://cdn.test/p.png', content_type: 'image/png', data, fetched_at: new Date() });
      const image = await store.getImage('pic');
      expect(image?.content_type).toBe('image/png');
      expect(Array.from(image!.data)).toEqual([1, 2, 3, 250]);
      expect(await store.getImage('none')).toBeNull();
    });
  });
}

behavesLikeTheCopy('the in-memory copy', async () => createMemoryBlogStore());

describe('the Mongo copy', () => {
  if (!MONGO) {
    test('needs TEST_MONGO_URI (CI sets it)', () => {
      if (process.env.CI) throw new Error('TEST_MONGO_URI is not set: the Mongo store tests would not run');
    });
    return;
  }

  let client: MongoClient;
  let db: Db;
  const dbName = `aa_blog_store_test_${process.pid}`;

  beforeAll(async () => {
    // The driver loads `os` with a dynamic import(), which jest's CommonJS runtime
    // cannot do; its handshake then goes out without client metadata and the
    // server refuses it. Handing `os` in is the driver's own option for that.
    client = await new MongoClient(MONGO, { serverSelectionTimeoutMS: 5000, runtimeAdapters: { os } }).connect();
    db = client.db(dbName);
  }, 20_000);

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  behavesLikeTheCopy('against MongoDB', async () => {
    await db.collection('blog_articles').deleteMany({});
    await db.collection('blog_images').deleteMany({});
    return createMongoBlogStore(db);
  });

  test('one document per slug, enforced by a unique index', async () => {
    const store = createMongoBlogStore(db);
    await store.upsert(stored('unique'));
    await expect(db.collection('blog_articles').insertOne({ ...stored('unique') })).rejects.toThrow(/duplicate key/);
  });
});

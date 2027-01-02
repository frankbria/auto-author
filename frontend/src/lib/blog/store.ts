// Our own copy of HeyCatch's published articles, so every article already on
// /blog keeps working at the same URL after HeyCatch is turned off. MongoDB
// collection `blog_articles`, one document per slug; hero images in
// `blog_images`. Both sit in Auto Author's database, which is backed up nightly.

import type { Collection, Db } from 'mongodb';
import type { ArticleListing, StoredArticle, StoredImage } from './types';

export interface BlogStore {
  listPublished(): Promise<ArticleListing[]>;
  countPublished(): Promise<number>;
  /** A published article by slug; null when unknown or unpublished. */
  getPublished(slug: string): Promise<StoredArticle | null>;
  /** Any article by slug, published or not (for sync decisions). */
  get(slug: string): Promise<StoredArticle | null>;
  upsert(article: StoredArticle): Promise<void>;
  /** Marks every published article whose slug is not in `slugs` unpublished. */
  unpublishAllExcept(slugs: string[], at: Date): Promise<number>;
  unpublish(slug: string, at: Date): Promise<void>;
  getImage(slug: string): Promise<StoredImage | null>;
  putImage(image: StoredImage): Promise<void>;
}

export const ARTICLES_COLLECTION = 'blog_articles';
export const IMAGES_COLLECTION = 'blog_images';

const LISTING_FIELDS = { _id: 0, slug: 1, title: 1, published: 1, updated: 1, read_time: 1 } as const;

function byNewest(a: ArticleListing, b: ArticleListing): number {
  return b.published.localeCompare(a.published) || a.slug.localeCompare(b.slug);
}

export function createMongoBlogStore(db: Db): BlogStore {
  const articles: Collection<StoredArticle> = db.collection<StoredArticle>(ARTICLES_COLLECTION);
  const images: Collection<StoredImage> = db.collection<StoredImage>(IMAGES_COLLECTION);
  let indexed: Promise<unknown> | null = null;
  const ensureIndexes = () => {
    indexed ??= Promise.all([
      articles.createIndex({ slug: 1 }, { unique: true }),
      articles.createIndex({ published_state: 1, published: -1 }),
      images.createIndex({ slug: 1 }, { unique: true }),
    ]).catch((error) => {
      indexed = null;
      throw error;
    });
    return indexed;
  };

  return {
    async listPublished() {
      const rows = await articles
        .find({ published_state: true }, { projection: LISTING_FIELDS })
        .sort({ published: -1, slug: 1 })
        .toArray();
      return rows as unknown as ArticleListing[];
    },
    countPublished() {
      return articles.countDocuments({ published_state: true });
    },
    async getPublished(slug) {
      return articles.findOne({ slug: String(slug), published_state: true }, { projection: { _id: 0 } });
    },
    async get(slug) {
      return articles.findOne({ slug: String(slug) }, { projection: { _id: 0 } });
    },
    async upsert(article) {
      await ensureIndexes();
      await articles.replaceOne({ slug: article.slug }, article, { upsert: true });
    },
    async unpublishAllExcept(slugs, at) {
      const res = await articles.updateMany(
        { published_state: true, slug: { $nin: slugs.map(String) } },
        { $set: { published_state: false, unpublished_at: at } },
      );
      return res.modifiedCount;
    },
    async unpublish(slug, at) {
      await articles.updateOne(
        { slug: String(slug), published_state: true },
        { $set: { published_state: false, unpublished_at: at } },
      );
    },
    async getImage(slug) {
      const row = await images.findOne({ slug: String(slug) }, { projection: { _id: 0 } });
      if (!row) return null;
      // The driver hands back a BSON Binary; callers want plain bytes.
      const data = row.data as unknown as { buffer?: Uint8Array } | Uint8Array;
      return { ...row, data: data instanceof Uint8Array ? data : (data.buffer ?? new Uint8Array()) };
    },
    async putImage(image) {
      await ensureIndexes();
      await images.replaceOne({ slug: image.slug }, image, { upsert: true });
    },
  };
}

/** In-memory store with the same behaviour, for tests and for a store-less stack. */
export function createMemoryBlogStore(seed: StoredArticle[] = []): BlogStore & {
  articles: Map<string, StoredArticle>;
  images: Map<string, StoredImage>;
} {
  const articles = new Map(seed.map((a) => [a.slug, { ...a }]));
  const images = new Map<string, StoredImage>();
  const listing = (a: StoredArticle): ArticleListing => ({
    slug: a.slug,
    title: a.title,
    published: a.published,
    updated: a.updated,
    read_time: a.read_time,
  });
  return {
    articles,
    images,
    async listPublished() {
      return [...articles.values()].filter((a) => a.published_state).map(listing).sort(byNewest);
    },
    async countPublished() {
      return [...articles.values()].filter((a) => a.published_state).length;
    },
    async getPublished(slug) {
      const a = articles.get(slug);
      return a?.published_state ? { ...a } : null;
    },
    async get(slug) {
      const a = articles.get(slug);
      return a ? { ...a } : null;
    },
    async upsert(article) {
      articles.set(article.slug, { ...article });
    },
    async unpublishAllExcept(slugs, at) {
      const keep = new Set(slugs);
      let n = 0;
      for (const a of articles.values()) {
        if (a.published_state && !keep.has(a.slug)) {
          a.published_state = false;
          a.unpublished_at = at;
          n += 1;
        }
      }
      return n;
    },
    async unpublish(slug, at) {
      const a = articles.get(slug);
      if (a?.published_state) {
        a.published_state = false;
        a.unpublished_at = at;
      }
    },
    async getImage(slug) {
      return images.get(slug) ?? null;
    },
    async putImage(image) {
      images.set(image.slug, image);
    },
  };
}

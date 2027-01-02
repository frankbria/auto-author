import 'server-only';

// The Next.js side of the blog: the database handle, the 120 s fetch cache and
// per-request de-duplication. Everything else lives in the portable modules.

import { cache } from 'react';
import { MongoClient, type Db } from 'mongodb';
import { readHeyCatchConfig } from './config';
import { createHeyCatchClient } from './heycatch';
import { createImageFetcher } from './image';
import { createBlogService, type BlogService } from './service';
import { createMongoBlogStore, type BlogStore } from './store';

export const REVALIDATE_SECONDS = 120;

let clientPromise: Promise<MongoClient> | null = null;
let store: BlogStore | null = null;
let service: BlogService | null = null;

async function getDb(): Promise<Db> {
  clientPromise ??= new MongoClient(process.env.DATABASE_URL || 'mongodb://localhost:27017/auto_author', {
    // A database that is down must cost a page a few seconds, not a hang.
    serverSelectionTimeoutMS: 3000,
    connectTimeoutMS: 3000,
    maxPoolSize: 5,
  })
    .connect()
    .catch((error) => {
      clientPromise = null;
      throw error;
    });
  const client = await clientPromise;
  return client.db(process.env.DATABASE_NAME || 'auto_author');
}

export async function getBlogStore(): Promise<BlogStore> {
  store ??= createMongoBlogStore(await getDb());
  return store;
}

function getService(): BlogService {
  if (service) return service;
  const config = readHeyCatchConfig();
  service = createBlogService({
    enabled: config.enabled,
    client: createHeyCatchClient(config, { fetchInit: { next: { revalidate: REVALIDATE_SECONDS } } }),
    store: getBlogStore,
    fetchImage: createImageFetcher(),
  });
  return service;
}

// cache(): generateMetadata and the page share one read per request.
export const listBlogArticles = cache(() => getService().listArticles());
export const getBlogArticle = cache((slug: string) => getService().getArticle(slug));
export const countBlogArticles = cache(() => getService().countArticles());

/** For the nav link: true when /blog has something to list. Never throws. */
export async function hasBlogArticles(): Promise<boolean> {
  try {
    return (await countBlogArticles()) > 0;
  } catch {
    return false;
  }
}

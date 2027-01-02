import type { MetadataRoute } from 'next';
import { articleUrl, blogIndexUrl, SITE_ORIGIN } from '@/lib/blog/config';
import { listBlogArticles } from '@/lib/blog/next';

// /sitemap.xml: the public pages, /blog and every blog article (all of them,
// not the first 50), each article's lastmod from its `updated` date. Built per
// request, never at build time, so HeyCatch or the database being down can
// never fail a build: the article list then comes from the stored copy, or is empty.
export const dynamic = 'force-dynamic';

const PUBLIC_PAGES = ['/', '/pricing', '/privacy', '/terms'];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  let articles: Awaited<ReturnType<typeof listBlogArticles>> = [];
  try {
    articles = await listBlogArticles();
  } catch {
    articles = [];
  }
  return [
    ...PUBLIC_PAGES.map((path) => ({ url: path === '/' ? SITE_ORIGIN : `${SITE_ORIGIN}${path}` })),
    { url: blogIndexUrl() },
    ...articles.map((article) => ({
      url: articleUrl(article.slug),
      ...(article.updated ? { lastModified: article.updated } : {}),
    })),
  ];
}

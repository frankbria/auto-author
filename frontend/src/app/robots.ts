import type { MetadataRoute } from 'next';
import { SITE_ORIGIN } from '@/lib/blog/config';

// /robots.txt, naming the sitemap. Only the production build invites crawlers:
// staging (dev.autoauthor.app) asks them to stay out, so it never competes with
// the live pages its canonicals already point at. NEXT_PUBLIC_ENVIRONMENT is
// written in at build time, once per image variant.
export default function robots(): MetadataRoute.Robots {
  const production = (process.env.NEXT_PUBLIC_ENVIRONMENT ?? '').toLowerCase() === 'production';
  return {
    rules: production
      ? { userAgent: '*', allow: '/', disallow: ['/dashboard', '/profile'] }
      : { userAgent: '*', disallow: '/' },
    sitemap: `${SITE_ORIGIN}/sitemap.xml`,
  };
}

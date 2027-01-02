import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SiteFooter from '@/components/SiteFooter';
import MarketingHeader from '@/components/marketing/MarketingHeader';
import Analytics from '@/components/marketing/Analytics';
import { articleUrl } from '@/lib/blog/config';
import { decodeSlug, formatDate, formatReadTime, languageAttributes } from '@/lib/blog/format';
import { serializeJsonLd } from '@/lib/blog/jsonld';
import { getBlogArticle } from '@/lib/blog/next';
import { sanitizeArticleHtml } from '@/lib/blog/sanitize';
import { buildToc } from '@/lib/blog/toc';
import '../blog.css';

// /blog/{slug}: one HeyCatch article (owner request, 2 Jan 2027). The title is
// the only h1; content_html is rendered sanitised, with a table of contents
// after the Key takeaways. meta_description goes into the head and nowhere else.

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const article = await getBlogArticle(decodeSlug(slug));
  if (!article) return { title: 'Not found | Auto Author' };
  const canonical = articleUrl(article.slug);
  return {
    title: article.title,
    description: article.meta_description || undefined,
    alternates: { canonical },
    openGraph: {
      title: article.title,
      description: article.meta_description || undefined,
      type: 'article',
      url: canonical,
    },
  };
}

export default async function BlogArticlePage({ params }: Props) {
  const { slug } = await params;
  const article = await getBlogArticle(decodeSlug(slug));
  if (!article) notFound();

  const canonical = articleUrl(article.slug);
  const toc = buildToc(sanitizeArticleHtml(article.content_html));
  const jsonLd = serializeJsonLd(article.jsonLd, canonical);
  const date = formatDate(article.published);
  const readTime = formatReadTime(article.read_time);

  return (
    <div className="marketing min-h-screen flex flex-col bg-background text-foreground">
      <MarketingHeader showBlogLink />
      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-3xl flex-1 px-4 py-12">
        {jsonLd && (
          // Data, not code: never executed, and every "<" is escaped.
          <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
        )}
        <p className="mb-6 text-sm">
          <Link href="/blog" className="font-semibold text-cta-deep underline underline-offset-4">
            Blog
          </Link>
        </p>
        <article {...languageAttributes(article.language)}>
          <header className="mb-8">
            <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">{article.title}</h1>
            <p className="mt-3 text-sm text-muted-foreground">
              {date && <time dateTime={article.published}>{date}</time>}
              {date && readTime && <span aria-hidden="true"> · </span>}
              {readTime}
            </p>
          </header>
          {article.has_hero_image && (
            // Our own copy of the image (never HeyCatch's host); decorative next to the title.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/blog/image/${encodeURIComponent(article.slug)}`}
              alt=""
              className="mb-8 w-full rounded-lg"
            />
          )}
          <div className="blog-content">
            {toc.before && <div dangerouslySetInnerHTML={{ __html: toc.before }} />}
            {toc.entries.length > 0 && (
              <nav aria-labelledby="blog-toc" className="blog-toc">
                <h2 id="blog-toc">Table of contents</h2>
                <ol>
                  {toc.entries.map((entry) => (
                    <li key={entry.id}>
                      <a href={`#${entry.id}`}>{entry.text}</a>
                    </li>
                  ))}
                </ol>
              </nav>
            )}
            <div dangerouslySetInnerHTML={{ __html: toc.after }} />
          </div>
        </article>
      </main>
      <SiteFooter />
      <Analytics />
    </div>
  );
}

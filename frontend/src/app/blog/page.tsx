import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SiteFooter from '@/components/SiteFooter';
import MarketingHeader from '@/components/marketing/MarketingHeader';
import Analytics from '@/components/marketing/Analytics';
import { blogIndexUrl, MORE_ARTICLES_URL } from '@/lib/blog/config';
import { formatDate, formatReadTime } from '@/lib/blog/format';
import { listBlogArticles } from '@/lib/blog/next';

// /blog: every HeyCatch article the owner has published, newest first (owner
// request, 2 Jan 2027). Title, date and read time only. Served from our stored
// copy whenever HeyCatch is off or not answering.

const ENTRIES_PER_PAGE = 50;

type Props = { searchParams: Promise<{ page?: string | string[] }> };

function pageNumber(raw: string | string[] | undefined): number | null {
  if (raw === undefined) return 1;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return /^[1-9]\d{0,4}$/.test(value) ? Number(value) : null;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const page = pageNumber((await searchParams).page) ?? 1;
  const description = 'Articles on writing nonfiction books with Auto Author.';
  return {
    title: page > 1 ? `Blog, page ${page} | Auto Author` : 'Blog | Auto Author',
    description,
    alternates: { canonical: blogIndexUrl(page) },
    openGraph: { title: 'Blog | Auto Author', description, type: 'website', url: blogIndexUrl(page) },
  };
}

export default async function BlogIndexPage({ searchParams }: Props) {
  const page = pageNumber((await searchParams).page);
  if (page === null) notFound();
  const articles = await listBlogArticles();
  const pageCount = Math.max(1, Math.ceil(articles.length / ENTRIES_PER_PAGE));
  if (page > pageCount) notFound();
  const shown = articles.slice((page - 1) * ENTRIES_PER_PAGE, page * ENTRIES_PER_PAGE);

  return (
    <div className="marketing min-h-screen flex flex-col bg-background text-foreground">
      <MarketingHeader showBlogLink={articles.length > 0} />
      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-3xl flex-1 px-4 py-12">
        <h1 className="mb-8 text-4xl font-extrabold tracking-tight text-ink sm:text-5xl">Blog</h1>

        {shown.length === 0 ? (
          <p className="text-muted-foreground">No articles yet.</p>
        ) : (
          <ul className="divide-y divide-border" aria-label="Articles">
            {shown.map((article) => {
              const date = formatDate(article.published);
              const readTime = formatReadTime(article.read_time);
              return (
                <li key={article.slug} className="py-5">
                  <h2 className="text-xl font-bold text-ink">
                    <Link href={`/blog/${encodeURIComponent(article.slug)}`} className="hover:underline underline-offset-4">
                      {article.title}
                    </Link>
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {date && <time dateTime={article.published}>{date}</time>}
                    {date && readTime && <span aria-hidden="true"> · </span>}
                    {readTime}
                  </p>
                </li>
              );
            })}
          </ul>
        )}

        {pageCount > 1 && (
          <nav aria-label="Blog pages" className="mt-8 flex justify-between text-sm font-semibold">
            {page > 1 ? (
              <Link href={page === 2 ? '/blog' : `/blog?page=${page - 1}`} className="text-cta-deep underline underline-offset-4">
                Newer articles
              </Link>
            ) : (
              <span />
            )}
            {page < pageCount && (
              <Link href={`/blog?page=${page + 1}`} className="text-cta-deep underline underline-offset-4">
                Older articles
              </Link>
            )}
          </nav>
        )}

        <p className="mt-12 text-sm text-muted-foreground">
          <a href={MORE_ARTICLES_URL} className="font-semibold text-cta-deep underline underline-offset-4">
            More articles
          </a>{' '}
          on the Auto Author blog.
        </p>
      </main>
      <SiteFooter />
      <Analytics />
    </div>
  );
}

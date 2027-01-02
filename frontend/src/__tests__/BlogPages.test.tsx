import { render, screen, within } from '@testing-library/react';
import BlogIndexPage, { generateMetadata as indexMetadata } from '@/app/blog/page';
import BlogArticlePage, { generateMetadata as articleMetadata } from '@/app/blog/[slug]/page';
import MarketingHeader from '@/components/marketing/MarketingHeader';
import sitemap from '@/app/sitemap';
import robots from '@/app/robots';
import { countBlogArticles, getBlogArticle, listBlogArticles } from '@/lib/blog/next';
import type { ArticleListing, StoredArticle } from '@/lib/blog/types';

// The HeyCatch blog's pages (owner request, 2 Jan 2027). The read path itself
// (HeyCatch, the stored copy, the switch) is tested in src/lib/blog/__tests__.

jest.mock('@/lib/blog/next', () => ({
  listBlogArticles: jest.fn(),
  getBlogArticle: jest.fn(),
  countBlogArticles: jest.fn(),
  hasBlogArticles: jest.fn().mockResolvedValue(false),
}));
jest.mock('@/lib/auth-client', () => ({
  useSession: jest.fn().mockReturnValue({ data: null, isPending: false, error: null }),
  authClient: { signOut: jest.fn() },
}));
jest.mock('@/components/marketing/Analytics', () => ({ __esModule: true, default: () => null }));

const notFoundError = new Error('NEXT_NOT_FOUND');
jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => {
    throw notFoundError;
  }),
}));

const list = listBlogArticles as jest.Mock;
const get = getBlogArticle as jest.Mock;
const count = countBlogArticles as jest.Mock;

function listing(n: number): ArticleListing[] {
  return Array.from({ length: n }, (_, i) => ({
    slug: `post-${i + 1}`,
    title: `Post ${i + 1}`,
    published: '2026-12-10',
    updated: `2026-12-${String((i % 20) + 10).padStart(2, '0')}`,
    read_time: 6,
  }));
}

const ARTICLE: StoredArticle = {
  slug: 'how-to-start',
  title: 'How to start your book',
  meta_description: 'A hidden description for search engines only.',
  published: '2026-12-10',
  updated: '2026-12-12',
  source_revision: '2026-12-12',
  read_time: 7,
  language: 'en',
  content_html:
    '<h2>Key takeaways</h2><ul><li>Start small</li></ul><p>Intro</p>' +
    '<h2 id="outline">Outline first</h2><p>Body <a href="javascript:alert(1)">bad</a></p>' +
    '<script>alert(1)</script><img src="https://cdn.heycatch.ai/x.png">' +
    '<h2 id="faq">FAQ</h2><h3>Why?</h3><p>Because.</p>',
  jsonLd: { '@type': 'Article', headline: 'How to start </script>' },
  hero_image_source: '',
  has_hero_image: false,
  published_state: true,
  source: 'heycatch',
  synced_at: new Date('2027-01-01T00:00:00Z'),
  unpublished_at: null,
};

const params = (slug: string) => ({ params: Promise.resolve({ slug }) });
const search = (page?: string) => ({ searchParams: Promise.resolve(page === undefined ? {} : { page }) });

beforeEach(() => {
  list.mockReset();
  get.mockReset();
  count.mockReset();
});

describe('/blog', () => {
  test('with no articles: 200 with a short line, and no Blog link in the nav', async () => {
    list.mockResolvedValue([]);
    render(await BlogIndexPage(search()));
    expect(screen.getByRole('heading', { level: 1, name: 'Blog' })).toBeInTheDocument();
    expect(screen.getByText('No articles yet.')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Blog' })).not.toBeInTheDocument();
  });

  test('each entry: title linking to the article, date and read time, nothing else', async () => {
    list.mockResolvedValue([{ slug: 'a b', title: 'First post', published: '2026-12-10', updated: '2026-12-11', read_time: 6 }]);
    render(await BlogIndexPage(search()));
    const entries = within(screen.getByRole('list', { name: 'Articles' })).getAllByRole('listitem');
    expect(entries).toHaveLength(1);
    expect(within(entries[0]).getByRole('link', { name: 'First post' })).toHaveAttribute('href', '/blog/a%20b');
    expect(entries[0]).toHaveTextContent(/^First postDecember 10, 2026 · 6 min read$/);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Blog' })).toHaveAttribute('href', '/blog');
  });

  test('more than 50 articles: paged with ?page=N on /blog itself', async () => {
    list.mockResolvedValue(listing(120));
    render(await BlogIndexPage(search()));
    expect(screen.getAllByRole('listitem').filter((li) => li.closest('[aria-label="Articles"]'))).toHaveLength(50);
    expect(screen.getByRole('link', { name: 'Older articles' })).toHaveAttribute('href', '/blog?page=2');
  });

  test('the last page links back and holds the remainder', async () => {
    list.mockResolvedValue(listing(120));
    render(await BlogIndexPage(search('3')));
    expect(within(screen.getByRole('list', { name: 'Articles' })).getAllByRole('listitem')).toHaveLength(20);
    expect(screen.getByRole('link', { name: 'Newer articles' })).toHaveAttribute('href', '/blog?page=2');
    expect(screen.queryByRole('link', { name: 'Older articles' })).not.toBeInTheDocument();
  });

  test('page 2 links back to /blog, not ?page=1', async () => {
    list.mockResolvedValue(listing(120));
    render(await BlogIndexPage(search('2')));
    expect(screen.getByRole('link', { name: 'Newer articles' })).toHaveAttribute('href', '/blog');
  });

  test.each(['4', '0', 'abc', '-1'])('page %p is a 404', async (page) => {
    list.mockResolvedValue(listing(120));
    await expect(BlogIndexPage(search(page))).rejects.toBe(notFoundError);
  });

  test('one modest link to the marketing engine blog', async () => {
    list.mockResolvedValue([]);
    render(await BlogIndexPage(search()));
    expect(screen.getByRole('link', { name: 'More articles' })).toHaveAttribute('href', 'https://blog.autoauthor.app/blog/');
  });

  test('metadata: absolute canonical, page-aware', async () => {
    expect(await indexMetadata(search())).toMatchObject({
      alternates: { canonical: 'https://app.autoauthor.app/blog' },
      title: 'Blog | Auto Author',
    });
    expect((await indexMetadata(search('2'))).alternates).toEqual({ canonical: 'https://app.autoauthor.app/blog?page=2' });
  });
});

describe('/blog/{slug}', () => {
  test('unknown slug: the 404 page', async () => {
    get.mockResolvedValue(null);
    await expect(BlogArticlePage(params('nope'))).rejects.toBe(notFoundError);
    expect((await articleMetadata(params('nope'))).title).toBe('Not found | Auto Author');
  });

  test('the title is the only h1, with date and read time, and no visible meta description', async () => {
    get.mockResolvedValue(ARTICLE);
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('How to start your book');
    expect(screen.getByText('December 10, 2026')).toBeInTheDocument();
    expect(screen.getByText('7 min read')).toBeInTheDocument();
    expect(container).not.toHaveTextContent('A hidden description');
  });

  test('renders the content sanitised: no script, no img, no javascript: link', async () => {
    get.mockResolvedValue(ARTICLE);
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    const content = container.querySelector('.blog-content')!;
    expect(content.querySelector('script')).toBeNull();
    expect(content.querySelector('img')).toBeNull();
    expect(content.innerHTML).not.toMatch(/javascript:/i);
    expect(content.querySelector('h2#outline')).toHaveTextContent('Outline first');
  });

  test('a table of contents right after the Key takeaways list, linking each h2 id but faq', async () => {
    get.mockResolvedValue(ARTICLE);
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    const toc = screen.getByRole('navigation', { name: 'Table of contents' });
    expect(within(toc).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['#outline']);
    const blocks = Array.from(container.querySelector('.blog-content')!.children);
    expect(blocks[0]).toHaveTextContent('Key takeaways');
    expect(blocks[1]).toBe(toc);
    expect(blocks[2]).toHaveTextContent(/^Intro/);
  });

  test('JSON-LD with every "<" escaped, url and mainEntityOfPage set to the canonical', async () => {
    get.mockResolvedValue(ARTICLE);
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    const script = container.querySelector('script[type="application/ld+json"]')!;
    expect(script.innerHTML).not.toContain('</script');
    expect(JSON.parse(script.textContent!)).toEqual({
      '@type': 'Article',
      headline: 'How to start </script>',
      url: 'https://app.autoauthor.app/blog/how-to-start',
      mainEntityOfPage: 'https://app.autoauthor.app/blog/how-to-start',
    });
  });

  test('no JSON-LD when the article has none', async () => {
    get.mockResolvedValue({ ...ARTICLE, jsonLd: null });
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    expect(container.querySelector('script[type="application/ld+json"]')).toBeNull();
  });

  test('head: title, description, og:type article and an absolute canonical', async () => {
    get.mockResolvedValue(ARTICLE);
    expect(await articleMetadata(params('how-to-start'))).toEqual({
      title: 'How to start your book',
      description: 'A hidden description for search engines only.',
      alternates: { canonical: 'https://app.autoauthor.app/blog/how-to-start' },
      openGraph: {
        title: 'How to start your book',
        description: 'A hidden description for search engines only.',
        type: 'article',
        url: 'https://app.autoauthor.app/blog/how-to-start',
      },
    });
  });

  test('an article in another language gets lang (and dir for RTL) on its wrapper', async () => {
    get.mockResolvedValue({ ...ARTICLE, language: 'ar' });
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    expect(container.querySelector('article')).toHaveAttribute('lang', 'ar');
    expect(container.querySelector('article')).toHaveAttribute('dir', 'rtl');
  });

  test('a stored hero image is served from our own route, never HeyCatch', async () => {
    get.mockResolvedValue({ ...ARTICLE, has_hero_image: true, hero_image_source: 'https://cdn.heycatch.ai/h.png' });
    const { container } = render(await BlogArticlePage(params('how-to-start')));
    expect(container.querySelector('article img')).toHaveAttribute('src', '/api/blog/image/how-to-start');
    expect(container.innerHTML).not.toContain('heycatch.ai');
  });

  test('a malformed %-escape in the slug is passed on as typed, not thrown', async () => {
    get.mockResolvedValue(null);
    await expect(BlogArticlePage(params('100%'))).rejects.toBe(notFoundError);
    expect(get).toHaveBeenCalledWith('100%');
  });
});

describe('the Blog link in the main nav', () => {
  test('hidden by default (no articles)', () => {
    render(<MarketingHeader />);
    expect(screen.queryByRole('link', { name: 'Blog' })).not.toBeInTheDocument();
  });

  test('shown when the page says there are articles', () => {
    render(<MarketingHeader showBlogLink />);
    expect(screen.getByRole('link', { name: 'Blog' })).toHaveAttribute('href', '/blog');
  });
});

describe('sitemap and robots', () => {
  test('the sitemap lists the public pages, /blog and every article with lastmod from updated', async () => {
    list.mockResolvedValue(listing(60));
    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls.slice(0, 5)).toEqual([
      'https://app.autoauthor.app',
      'https://app.autoauthor.app/pricing',
      'https://app.autoauthor.app/privacy',
      'https://app.autoauthor.app/terms',
      'https://app.autoauthor.app/blog',
    ]);
    expect(urls).toHaveLength(65);
    expect(entries[5]).toEqual({ url: 'https://app.autoauthor.app/blog/post-1', lastModified: '2026-12-10' });
  });

  test('the sitemap still answers when the article read fails', async () => {
    list.mockRejectedValue(new Error('boom'));
    expect((await sitemap()).map((e) => e.url)).toContain('https://app.autoauthor.app/blog');
  });

  test('robots names the sitemap; only production invites crawlers', () => {
    const saved = process.env.NEXT_PUBLIC_ENVIRONMENT;
    try {
      process.env.NEXT_PUBLIC_ENVIRONMENT = 'production';
      expect(robots()).toEqual({
        rules: { userAgent: '*', allow: '/', disallow: ['/dashboard', '/profile'] },
        sitemap: 'https://app.autoauthor.app/sitemap.xml',
      });
      process.env.NEXT_PUBLIC_ENVIRONMENT = 'staging';
      expect(robots().rules).toEqual({ userAgent: '*', disallow: '/' });
    } finally {
      process.env.NEXT_PUBLIC_ENVIRONMENT = saved;
    }
  });
});

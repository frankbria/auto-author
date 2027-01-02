/** @jest-environment node */
import nextConfig from '../../next.config';

describe('next.config redirects (#1094)', () => {
  it('sends the legacy chapter URL to the book page with the chapter in ?chapter=', async () => {
    const rules = await nextConfig.redirects!();
    expect(rules).toContainEqual({
      source: '/dashboard/books/:bookId/chapters/:chapterId',
      destination: '/dashboard/books/:bookId?chapter=:chapterId',
      permanent: false,
    });
  });
});

describe('next.config HeyCatch short links', () => {
  it('sends the platform letters home with their source, campaign and letter, as 302s', async () => {
    const rules = await nextConfig.redirects!();
    expect(rules).toContainEqual({
      source: '/x',
      destination: '/?utm_source=x&utm_campaign=heycatch&utm_content=x',
      statusCode: 302,
    });
    expect(rules).toContainEqual({
      source: '/i',
      destination: '/?utm_source=instagram&utm_campaign=heycatch&utm_content=i',
      statusCode: 302,
    });
    const letters = rules.filter((r) => /^\/[a-z0-9]$/.test(r.source)).map((r) => r.source.slice(1));
    expect(letters.sort()).toEqual(['f', 'h', 'i', 'l', 'p', 'r', 't', 'x', 'y']);
  });

  it('sends every other single character home with the campaign, after the platform rules', async () => {
    const rules = await nextConfig.redirects!();
    const catchAll = rules.findIndex((r) => r.source === '/:char([a-z0-9])');
    expect(rules[catchAll]).toEqual({
      source: '/:char([a-z0-9])',
      destination: '/?utm_campaign=heycatch&utm_content=:char',
      statusCode: 302,
    });
    expect(rules.findIndex((r) => r.source === '/x')).toBeLessThan(catchAll);
  });
});

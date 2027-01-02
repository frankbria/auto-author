/** @jest-environment node */
import { serializeJsonLd } from '../jsonld';
import { sanitizeArticleHtml } from '../sanitize';
import { buildToc } from '../toc';
import { readSiteOrigin } from '../config';
import { decodeSlug, formatDate, formatReadTime, languageAttributes } from '../format';

describe('sanitizeArticleHtml', () => {
  test('keeps the article elements and the id on h2', () => {
    const html =
      '<h2>Key takeaways</h2><ul><li><strong>One</strong></li></ul>' +
      '<h2 id="why">Why</h2><p>Text with <em>em</em>, <code>code</code> and <a href="https://example.com/x" title="t">a link</a>.</p>' +
      '<h3>Sub</h3><ol><li>a</li></ol><blockquote><p>quote</p></blockquote>' +
      '<table><thead><tr><th scope="col">H</th></tr></thead><tbody><tr><td colspan="2">D</td></tr></tbody></table>';
    expect(sanitizeArticleHtml(html)).toBe(html);
  });

  test('drops script, style and iframe, contents included', () => {
    const out = sanitizeArticleHtml(
      '<p>a</p><script>alert(1)</script><style>p{color:red}</style><iframe src="https://x">fallback</iframe><p>b</p>',
    );
    expect(out).toBe('<p>a</p><p>b</p>');
  });

  test('drops on* attributes', () => {
    expect(sanitizeArticleHtml('<p onclick="alert(1)" onmouseover="x()">a</p><a href="/x" onfocus="y()">l</a>')).toBe(
      '<p>a</p><a href="/x">l</a>',
    );
  });

  test('drops javascript: and other non-web URLs, keeps http, https, mailto and relative', () => {
    const out = sanitizeArticleHtml(
      '<a href="javascript:alert(1)">j</a><a href="JaVaScRiPt:alert(1)">J</a><a href="data:text/html,x">d</a>' +
        '<a href="//evil.example/x">p</a><a href="mailto:a@b.c">m</a><a href="/blog/x">r</a><a href="http://x.test">h</a>',
    );
    expect(out).not.toMatch(/javascript|data:|evil/i);
    expect(out).toContain('<a href="mailto:a@b.c">m</a>');
    expect(out).toContain('<a href="/blog/x">r</a>');
    expect(out).toContain('<a href="http://x.test">h</a>');
  });

  test('drops <img>, and any id or attribute not on the list', () => {
    expect(sanitizeArticleHtml('<p>a<img src="https://cdn.heycatch.ai/x.png" onerror="x()">b</p>')).toBe('<p>ab</p>');
    expect(sanitizeArticleHtml('<h3 id="x" class="c" style="color:red">t</h3>')).toBe('<h3>t</h3>');
  });

  test('turns a stray h1 into an h2, so the title stays the only h1', () => {
    expect(sanitizeArticleHtml('<h1>Extra</h1>')).toBe('<h2>Extra</h2>');
  });

  test('drops an h2 id that is not a plain slug', () => {
    expect(sanitizeArticleHtml('<h2 id="a b">x</h2><h2 id="1st">y</h2><h2 id="ok-id_2">z</h2>')).toBe(
      '<h2>x</h2><h2>y</h2><h2 id="ok-id_2">z</h2>',
    );
  });

  test('empty in, empty out', () => {
    expect(sanitizeArticleHtml('')).toBe('');
    expect(sanitizeArticleHtml(null)).toBe('');
  });
});

describe('buildToc', () => {
  const article =
    '<h2>Key takeaways</h2><ul><li>One</li><li>Two <ul><li>nested</li></ul></li></ul>' +
    '<p>Intro</p><h2 id="getting-started">Getting <em>started</em></h2><p>x</p>' +
    '<h2 id="next-steps">Next steps</h2><h2>No id here</h2><h2 id="faq">FAQ</h2><h3>Q?</h3><p>A.</p>';

  test('one link per h2 with an id, in order, except faq and headings without one', () => {
    expect(buildToc(sanitizeArticleHtml(article)).entries).toEqual([
      { id: 'getting-started', text: 'Getting started' },
      { id: 'next-steps', text: 'Next steps' },
    ]);
  });

  test('goes right after the Key takeaways list (nested lists included)', () => {
    const { before, after } = buildToc(sanitizeArticleHtml(article));
    expect(before).toBe('<h2>Key takeaways</h2><ul><li>One</li><li>Two <ul><li>nested</li></ul></li></ul>');
    expect(after.startsWith('<p>Intro</p>')).toBe(true);
    expect(before + after).toBe(sanitizeArticleHtml(article));
  });

  test('goes above the content when there are no takeaways', () => {
    const html = '<p>Intro</p><h2 id="a">A</h2>';
    expect(buildToc(html)).toEqual({ entries: [{ id: 'a', text: 'A' }], before: '', after: html });
  });

  test('goes above the content when the takeaways heading is not followed by a list', () => {
    const html = '<h2>Key takeaways</h2><p>No list</p><ul><li>later</li></ul><h2 id="a">A</h2>';
    expect(buildToc(html).before).toBe('');
  });

  test('goes above the content when another section starts before any list', () => {
    const html = '<h2>Key takeaways</h2><h2 id="a">A</h2><ul><li>part of A</li></ul>';
    expect(buildToc(html)).toEqual({ entries: [{ id: 'a', text: 'A' }], before: '', after: html });
  });

  test('is empty when no heading qualifies', () => {
    expect(buildToc('<h2>Key takeaways</h2><ul><li>x</li></ul><h2 id="faq">FAQ</h2>').entries).toEqual([]);
  });

  test('reads ids from the sanitised HTML, so a dropped id is never linked', () => {
    const html = sanitizeArticleHtml('<h2 id="bad id">Bad</h2><h2 id="good">Good</h2>');
    expect(buildToc(html).entries).toEqual([{ id: 'good', text: 'Good' }]);
  });

  test('decodes entities in heading text', () => {
    expect(buildToc('<h2 id="qa">Q &amp; A</h2>').entries).toEqual([{ id: 'qa', text: 'Q & A' }]);
  });
});

describe('serializeJsonLd', () => {
  const canonical = 'https://app.autoauthor.app/blog/x';

  test('escapes every "<" so the script element cannot be closed', () => {
    const out = serializeJsonLd({ '@type': 'Article', headline: '</script><script>alert(1)</script>' }, canonical)!;
    expect(out).not.toContain('<');
    expect(out).toContain('\\u003c/script>');
    expect(JSON.parse(out).headline).toBe('</script><script>alert(1)</script>');
  });

  test('sets url and mainEntityOfPage to the canonical when missing', () => {
    expect(JSON.parse(serializeJsonLd({ '@type': 'Article' }, canonical)!)).toEqual({
      '@type': 'Article',
      url: canonical,
      mainEntityOfPage: canonical,
    });
  });

  test('keeps url and mainEntityOfPage when given', () => {
    const data = { url: 'https://a.test/u', mainEntityOfPage: { '@id': 'https://a.test/m' } };
    expect(JSON.parse(serializeJsonLd(data, canonical)!)).toEqual(data);
  });

  test('nothing for an empty or missing object', () => {
    expect(serializeJsonLd({}, canonical)).toBeNull();
    expect(serializeJsonLd(null, canonical)).toBeNull();
    expect(serializeJsonLd([], canonical)).toBeNull();
    expect(serializeJsonLd('x', canonical)).toBeNull();
  });

  test('escapes line and paragraph separators too', () => {
    expect(serializeJsonLd({ a: 'x\u2028y\u2029z' }, canonical)).toContain('x\\u2028y\\u2029z');
  });
});

describe('formatting', () => {
  test('dates read as calendar dates, in any time zone', () => {
    expect(formatDate('2027-01-02')).toBe('January 2, 2027');
    expect(formatDate('2027-01-02T23:59:59Z')).toBe('January 2, 2027');
    expect(formatDate('')).toBe('');
    expect(formatDate('soon')).toBe('');
  });

  test('read time in minutes, or nothing', () => {
    expect(formatReadTime(6)).toBe('6 min read');
    expect(formatReadTime(0)).toBe('');
    expect(formatReadTime(null)).toBe('');
  });

  test('lang only when the article is not in the site language, dir=rtl for RTL languages', () => {
    expect(languageAttributes('en')).toEqual({});
    expect(languageAttributes('en-GB')).toEqual({});
    expect(languageAttributes('')).toEqual({});
    expect(languageAttributes('de')).toEqual({ lang: 'de' });
    expect(languageAttributes('ar')).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(languageAttributes('he')).toEqual({ lang: 'he', dir: 'rtl' });
    expect(languageAttributes('fa-IR')).toEqual({ lang: 'fa-IR', dir: 'rtl' });
    expect(languageAttributes('ur')).toEqual({ lang: 'ur', dir: 'rtl' });
    expect(languageAttributes('"><script>')).toEqual({});
  });

  test('a malformed slug escape is kept as typed', () => {
    expect(decodeSlug('a%20b')).toBe('a b');
    expect(decodeSlug('100%')).toBe('100%');
  });
});

describe('the site origin (SITE_ORIGIN)', () => {
  test('unset or blank: the production site, which staging keeps', () => {
    expect(readSiteOrigin(undefined)).toBe('https://app.autoauthor.app');
    expect(readSiteOrigin('  ')).toBe('https://app.autoauthor.app');
  });

  test('a bare origin is used, with any trailing slash dropped', () => {
    expect(readSiteOrigin('https://example.test/')).toBe('https://example.test');
    expect(readSiteOrigin('http://localhost:3000')).toBe('http://localhost:3000');
  });

  test.each(['not a url', 'javascript:alert(1)', 'https://example.test/path', 'https://example.test/?q=1', 'ftp://example.test'])(
    'ignores %p',
    (value) => {
      expect(readSiteOrigin(value)).toBe('https://app.autoauthor.app');
    }
  );
});

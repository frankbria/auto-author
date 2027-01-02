// Sanitiser for HeyCatch's content_html. An allowlist, deliberately small:
// headings, paragraphs, lists, tables, links, blockquotes, strong/em/code (and
// pre/br for code and line breaks). `id` is kept on h2 only, for the table of
// contents. Everything else goes: script/style/iframe with their contents, on*
// attributes, javascript: and other non-web URLs, and <img> (we serve no image
// HeyCatch hosts; see the hero image copy in sync.ts).

import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
  'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'pre',
  'ul', 'ol', 'li',
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'a', 'blockquote', 'strong', 'em', 'code',
];

// Tags dropped together with everything inside them (sanitize-html otherwise
// keeps the text of a disallowed tag).
const DROP_WITH_CONTENT = [
  'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template',
  'textarea', 'option', 'select', 'svg', 'math', 'title', 'head',
];

// An h2 id must stay a usable fragment: HeyCatch's ids are slugs.
const SAFE_ID = /^[A-Za-z][\w-]{0,99}$/;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ['href', 'title'],
    h2: ['id'],
    th: ['colspan', 'rowspan', 'scope'],
    td: ['colspan', 'rowspan'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: DROP_WITH_CONTENT,
  // content_html carries no h1 (the page title is the only one); if one ever
  // arrives it becomes an h2 rather than a second h1.
  transformTags: { h1: 'h2' },
};

export function sanitizeArticleHtml(html: string | null | undefined): string {
  if (!html) return '';
  const clean = sanitizeHtml(html, OPTIONS);
  // Drop an h2 id that isn't a plain slug, rather than render something odd.
  return clean.replace(/<h2 id="([^"]*)">/g, (whole, id: string) => (SAFE_ID.test(id) ? whole : '<h2>'));
}

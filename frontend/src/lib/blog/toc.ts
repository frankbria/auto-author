// Table of contents for an article, read from the *sanitised* HTML, so every
// link has its target. One entry per <h2> with an id, except id="faq", in
// order. It goes right after the list that follows <h2>Key takeaways</h2>, or
// above the content when there is no such list.

import { Parser } from 'htmlparser2';

export interface TocEntry {
  id: string;
  text: string;
}

export interface TocLayout {
  entries: TocEntry[];
  /** content_html before the table of contents ("" when it goes on top). */
  before: string;
  /** content_html after the table of contents. */
  after: string;
}

const LIST_TAGS = new Set(['ul', 'ol']);

export function buildToc(sanitizedHtml: string): TocLayout {
  const entries: TocEntry[] = [];
  let openTags = 0;
  let h2: { id: string | null; text: string; depth: number } | null = null;
  let takeawaysSeen = false;
  let takeawaysList: { tag: string; depth: number } | null = null;
  let splitAt: number | null = null;

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === 'h2') {
          // A new section before any list: the Key takeaways heading had none.
          if (takeawaysSeen && takeawaysList === null) takeawaysSeen = false;
          h2 = { id: attribs.id ?? null, text: '', depth: openTags };
        } else if (
          takeawaysSeen &&
          splitAt === null &&
          takeawaysList === null &&
          LIST_TAGS.has(name) &&
          openTags === 0
        ) {
          takeawaysList = { tag: name, depth: openTags };
        } else if (takeawaysSeen && takeawaysList === null && splitAt === null && openTags === 0 && name !== 'br') {
          // Something other than a list follows the Key takeaways heading.
          takeawaysSeen = false;
        }
        openTags += 1;
      },
      ontext(text) {
        if (h2) h2.text += text;
      },
      onclosetag(name) {
        openTags = Math.max(0, openTags - 1);
        if (name === 'h2' && h2) {
          const text = h2.text.replace(/\s+/g, ' ').trim();
          if (h2.id && h2.id !== 'faq' && text) entries.push({ id: h2.id, text });
          if (!h2.id && h2.depth === 0 && splitAt === null && /^key takeaways$/i.test(text)) takeawaysSeen = true;
          h2 = null;
        } else if (takeawaysList && name === takeawaysList.tag && openTags === takeawaysList.depth) {
          splitAt = parser.endIndex + 1;
          takeawaysList = null;
          takeawaysSeen = false;
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.write(sanitizedHtml);
  parser.end();

  if (splitAt === null) return { entries, before: '', after: sanitizedHtml };
  return { entries, before: sanitizedHtml.slice(0, splitAt), after: sanitizedHtml.slice(splitAt) };
}

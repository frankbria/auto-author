import type { Content } from '@tiptap/react';

const BLOCK = /^\s*<(p|h[1-6]|ul|ol|li|blockquote|div)\b/i;
/** Punctuation, and any closing quote or bracket after it. */
const ENDS_PUNCTUATED = /[.,;:!?…。！？，、；：\-–—]["'”’)\]]*$/;
/** One full stop (not an ellipsis) before only closing tags. */
const LAST_FULL_STOP = /(?<!\.)[.。]((?:<\/\w+>)*)$/;
/** "U.S.", "p.m.", "Ph.D.", or a short form that is rarely the last word of a sentence. */
const ENDS_ABBREVIATED =
  /(?:^|[^\p{L}\p{N}.])(?:\p{L}{1,2}(?:\.\p{L}{1,2})+|Mr|Mrs|Ms|Dr|Prof|Jr|Sr|Inc|Ltd|Corp|Co|etc|vs)\.$/u;

/**
 * An AI rewrite (HTML) of the text `selected`, ready to take its place in a paragraph
 * (#1458). The AI answers with a whole sentence, without the spaces around it, so
 * the selection's own spaces go back, and a full stop it didn't have comes off,
 * unless it belongs to an abbreviation. `next` is the character after the selection.
 */
export function fitRewrite(selected: string, rewrite: string, next: string): Content {
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
  const only = parse(rewrite.trim()).childNodes;
  // One paragraph is its contents: the selection's own paragraph is already there.
  let html = only.length === 1 && only[0] instanceof HTMLParagraphElement ? only[0].innerHTML : rewrite;
  if (BLOCK.test(html)) return html;
  const words = selected.trim();
  const before = selected.slice(0, selected.length - selected.trimStart().length);
  const after = selected.slice(selected.trimEnd().length);
  html = html.trim();
  const abbreviated = ENDS_ABBREVIATED.test(parse(html).textContent ?? '');
  if (!ENDS_PUNCTUATED.test(words) && (next === '.' || !abbreviated)) {
    html = html.replace(LAST_FULL_STOP, '$1');
  }

  const body = parse(html);
  // As a node: TipTap puts a string without tags in as it is, so "&quot;" would show (#1465).
  if (!body.childElementCount) return { type: 'text', text: before + body.textContent + after };
  return before + html + after;
}

import type { Content } from '@tiptap/react';

const BLOCK = /^\s*<(p|h[1-6]|ul|ol|li|blockquote|div)\b/i;
/** Punctuation, and any closing quote or bracket after it. */
const ENDS_PUNCTUATED = /[.,;:!?…。！？，、；：\-–—]["'”’)\]]*$/;
/** One full stop (not an ellipsis) before only closing tags. */
const LAST_FULL_STOP = /(?<!\.)[.。]((?:<\/\w+>)*)$/;

/**
 * An AI rewrite (HTML) of the text `selected`, ready to take its place in a paragraph
 * (#1458). The AI answers with a whole sentence, without the spaces around it, so
 * the selection's own spaces go back, and a full stop it didn't have comes off.
 */
export function fitRewrite(selected: string, rewrite: string): Content {
  if (BLOCK.test(rewrite)) return rewrite;
  const words = selected.trim();
  const before = selected.slice(0, selected.length - selected.trimStart().length);
  const after = selected.slice(selected.trimEnd().length);
  let html = rewrite.trim();
  if (!ENDS_PUNCTUATED.test(words)) html = html.replace(LAST_FULL_STOP, '$1');

  const body = new DOMParser().parseFromString(html, 'text/html').body;
  // As a node: TipTap puts a string without tags in as it is, so "&quot;" would show (#1465).
  if (!body.childElementCount) return { type: 'text', text: before + body.textContent + after };
  return before + html + after;
}

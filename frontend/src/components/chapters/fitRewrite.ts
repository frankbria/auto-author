import type { Content } from '@tiptap/react';

/**
 * An AI rewrite (HTML) as content to put in place of a selection (#1465). TipTap
 * puts a string without tags in as it is, so "&quot;" would show; a node is text.
 */
export function fitRewrite(rewrite: string): Content {
  const body = new DOMParser().parseFromString(rewrite, 'text/html').body;
  return body.childElementCount ? rewrite : { type: 'text', text: body.textContent ?? '' };
}

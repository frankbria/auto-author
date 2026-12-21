import { useRef } from 'react';
import type { Editor } from '@tiptap/react';
import { DOMSerializer, type Node } from '@tiptap/pm/model';
import { TextSelection, type Selection } from '@tiptap/pm/state';
import { fitRewrite } from './fitRewrite';

/** Ends in a full stop that rarely ends a sentence: "Dr.", "Fig.", "J.", "U.S.", "p.m.". */
const SHORT_FORM =
  /(?:^|[^\p{L}\p{N}])(?:\p{L}|\p{L}{1,3}(?:\.\p{L}{1,3})+|Mr|Mrs|Ms|Dr|Prof|Rev|Gen|Sen|Capt|Lt|Col|Sgt|St|Mt|Jr|Sr|Inc|Ltd|Corp|Co|Nos?|Figs?|Vol|Ch|pp|vs|etc|approx|Ave|Rd|Blvd)\.$/u;
const STARTS_LOWERCASE = /^[\p{P}\s]*\p{Ll}/u;
const ENDS_QUOTED_QUESTION = /[?!…]["”’']$/;
const STARTS_QUOTED = /^["“‘'(]/;

const count = (text: string, mark: RegExp) => text.match(mark)?.length ?? 0;

/**
 * Where the sentences of a paragraph start. Intl.Segmenter also stops after "Dr." and
 * inside a quotation; where that is in doubt the two parts stay together, because a
 * sentence too many is harmless and part of one is not (#1472).
 */
function sentenceStarts(text: string): number[] {
  if (!Intl.Segmenter) return [0];
  const starts = [0];
  let previous = '';
  let quotes = 0;
  let curly = 0;
  let brackets = 0;
  for (const { segment, index } of new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)) {
    const end = previous.trimEnd().slice(-20);
    const goesOn =
      quotes % 2 === 1 ||
      curly > 0 ||
      brackets > 0 ||
      SHORT_FORM.test(end) ||
      STARTS_LOWERCASE.test(segment) ||
      (ENDS_QUOTED_QUESTION.test(end) && !STARTS_QUOTED.test(segment));
    if (index > 0 && !goesOn) {
      starts.push(index);
      quotes = curly = brackets = 0;
    }
    quotes += count(segment, /"/g);
    curly += count(segment, /“/g) - count(segment, /”/g);
    brackets += count(segment, /\(/g) - count(segment, /\)/g);
    previous = segment;
  }
  return starts;
}

/** The parts of a range in each paragraph, heading or list item it has words in. */
function blocks(doc: Node, from: number, to: number) {
  const found: { start: number; text: string; from: number; to: number }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const start = pos + 1;
    // A line break takes one position, as a space does, so offsets here are positions.
    const text = node.textBetween(0, node.content.size, '', ' ').replace(/\n/g, ' ');
    const cut = text.slice(Math.max(from - start, 0), Math.max(to - start, 0));
    if (cut.trim()) {
      const first = Math.max(from - start, 0) + cut.length - cut.trimStart().length;
      found.push({ start, text, from: first, to: first + cut.trim().length });
    }
    return false;
  });
  return found;
}

/** The whole sentences a selection touches, and whether that is more than was selected. */
export function wholeSentences(selection: Selection): { from: number; to: number; grew: boolean } {
  const { from, to } = selection;
  const touched = selection instanceof TextSelection ? blocks(selection.$from.doc, from, to) : [];
  if (!touched.length) return { from, to, grew: false };
  const first = touched[0];
  const last = touched[touched.length - 1];

  const start = sentenceStarts(first.text).filter((at) => at <= first.from).pop() ?? 0;
  const next = sentenceStarts(last.text).find((at) => at >= last.to) ?? last.text.length;
  const lead = first.text.slice(start).length - first.text.slice(start).trimStart().length;
  const whole = { from: first.start + start + lead, to: last.start + last.text.slice(0, next).trimEnd().length };
  return { ...whole, grew: whole.from < first.start + first.from || whole.to > last.start + last.to };
}

/** The text of a range, or its HTML when it has formatting for the rewrite to keep. */
export function rewriteContent(doc: Node, from: number, to: number): string {
  let formatted = false;
  let html = '';
  const serializer = DOMSerializer.fromSchema(doc.type.schema);
  doc.nodesBetween(from, to, (node, pos) => {
    formatted ||= node.isInline && (!node.isText || node.marks.length > 0);
    if (!node.isTextblock) return;
    // Empty paragraphs too: the reply replaces them.
    const paragraph = document.createElement('p');
    const part = node.slice(Math.max(from - pos - 1, 0), Math.min(to - pos - 1, node.content.size));
    paragraph.append(serializer.serializeFragment(part.content));
    html += paragraph.outerHTML;
  });
  return formatted ? html : doc.textBetween(from, to, '\n\n');
}

/** What enhancing (#57) and dictation clean-up (#56) rewrite: the selected sentences, else the whole chapter. */
export function useRewriteTarget(editor: Editor | null) {
  const rangeRef = useRef<{ from: number; to: number; text: string } | null>(null);

  /** Select whole sentences, and say whether that took more than was selected. */
  const widen = (): boolean => {
    if (!editor || editor.state.selection.empty) return false;
    const { from, to, grew } = wholeSentences(editor.state.selection);
    if (grew) editor.commands.setTextSelection({ from, to });
    return grew;
  };

  const getContent = (): string => {
    if (!editor) return '';
    rangeRef.current = null;
    if (editor.state.selection.empty) return editor.getHTML();
    widen(); // again: a retry from a toast can come after the selection moved
    const { from, to } = wholeSentences(editor.state.selection);
    const { doc } = editor.state;
    rangeRef.current = { from, to, text: doc.textBetween(from, to, '\n\n') };
    return rewriteContent(doc, from, to);
  };

  const replace = (rewrite: string) => {
    if (!editor) return;
    const range = rangeRef.current;
    if (!range) {
      editor.commands.setContent(rewrite);
      return;
    }
    const { doc } = editor.state;
    const next = doc.textBetween(range.to, Math.min(range.to + 1, doc.resolve(range.to).end()));
    editor.chain().focus().insertContentAt(range, fitRewrite(range.text, rewrite, next)).run();
  };

  return { widen, getContent, replace };
}

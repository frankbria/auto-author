/** Which sentences a selection touches, on the REAL TipTap editor. */
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { rewriteContent, wholeSentences } from '../wholeSentences';

jest.unmock('@tiptap/react');
jest.unmock('@tiptap/starter-kit');

/** One paragraph per string; `[` and `]` mark the selection. */
function select(...paragraphs: string[]) {
  const editor = new Editor({
    extensions: [StarterKit],
    content: { type: 'doc', content: paragraphs.map((p) => ({
      type: 'paragraph',
      content: p.replace(/[[\]]/g, '') ? [{ type: 'text', text: p.replace(/[[\]]/g, '') }] : [],
    })) },
  });
  let from = 0, to = 0, start = 1;
  for (const p of paragraphs) {
    if (p.includes('[')) from = start + p.indexOf('[');
    if (p.includes(']')) to = start + p.replace('[', '').indexOf(']');
    start += p.replace(/[[\]]/g, '').length + 2;
  }
  editor.commands.setTextSelection({ from, to });
  const range = wholeSentences(editor.state.selection);
  return { text: editor.state.doc.textBetween(range.from, range.to, '|'), grew: range.grew };
}

it.each([
  ['I [had already paid] Harris & Cole. Then I left.', 'I had already paid Harris & Cole.'],
  ['One. Two [three] four. Five.', 'Two three four.'],
  ['One two. Three [four. Five] six. Seven.', 'Three four. Five six.'],
  ['One. [T]wo three.', 'Two three.'],
  ['No full stop [at all] here', 'No full stop at all here'],
  ['Why me? Why [now]? I left.', 'Why now?'],
  // Abbreviations don't end a sentence.
  ['We met Dr. Smith [on Friday]. He left.', 'We met Dr. Smith on Friday.'],
  ['We [met] Mr. J. R. Hartley. He left.', 'We met Mr. J. R. Hartley.'],
  ['The U.S. Army [came]. It left.', 'The U.S. Army came.'],
  ['See Fig. 3 [for more]. Then stop.', 'See Fig. 3 for more.'],
  ['We use e.g. [this] one. Next.', 'We use e.g. this one.'],
  ['Version 3.5 [is] out. Next.', 'Version 3.5 is out.'],
  // Nor does what is said inside a quotation, or a bracket.
  ['He came. “Did you pay?” she [asked]. I had.', '“Did you pay?” she asked.'],
  ['He came. "Did you [pay]?" Harris asked. I had.', '"Did you pay?" Harris asked.'],
  ['He came. “I paid. I [left].” She nodded.', '“I paid. I left.”'],
  ['He came. "I [paid]. I left." She nodded.', '"I paid. I left."'],
  ['He came. We paid (it was late. Very [late].) in cash. Then left.', 'We paid (it was late. Very late.) in cash.'],
  ['He came. “It never [closes. I left.', '“It never closes. I left.', ']'],
  ['我来了。我[走]了。他也走了。', '我走了。'],
])('%s', (marked, expected, close = '') => {
  expect(select(marked + close)).toEqual({ text: expected, grew: true });
});

it.each([
  ['a whole sentence', ['One. [Two three.] Four.'], 'Two three.'],
  ['a sentence and the space after it', ['One. [Two three. ]Four.'], 'Two three.'],
  ['a whole paragraph, up to the start of the next', ['[One. Two.', ']Three.'], 'One. Two.'],
  ['whole paragraphs', ['[One. Two.', '', 'Three.]'], 'One. Two.||Three.'],
])('leaves alone %s', (_name, paragraphs, text) => {
  expect(select(...paragraphs)).toEqual({ text, grew: false });
});

it('widens each end in its own paragraph', () => {
  expect(select('One. Two [three.', 'Four] five. Six.')).toEqual({ text: 'Two three.|Four five.', grew: true });
});

it('takes the paragraph when the browser cannot find sentences', () => {
  const { Segmenter } = Intl;
  Object.assign(Intl, { Segmenter: undefined });
  try {
    expect(select('One. Two [three]. Four.', 'Five.').text).toBe('One. Two three. Four.');
  } finally {
    Object.assign(Intl, { Segmenter });
  }
});

it('stays quick on a very long paragraph', () => {
  const start = performance.now();
  select(`“${'He paid. '.repeat(20_000)}[He] left.`);
  expect(performance.now() - start).toBeLessThan(3000);
});

it('leaves everything selected (Ctrl+A), or no words, as it is', () => {
  const editor = new Editor({ extensions: [StarterKit], content: '<p>One.   Two.</p><p>Three.</p>' });
  editor.commands.selectAll();
  expect(wholeSentences(editor.state.selection)).toEqual({ from: 0, to: editor.state.doc.content.size, grew: false });
  editor.commands.setContent({ type: 'paragraph', content: [{ type: 'text', text: 'One.   Two.' }] });
  editor.commands.setTextSelection({ from: 5, to: 7 });
  expect(wholeSentences(editor.state.selection)).toEqual({ from: 5, to: 7, grew: false });
});

describe('what is sent', () => {
  const content = (html: string) => {
    const { doc } = new Editor({ extensions: [StarterKit], content: html }).state;
    return rewriteContent(doc, 1, doc.content.size - 1);
  };

  it('is text when there is no formatting', () => {
    expect(content('<p>R&amp;D &lt; 5.</p><p>Two.</p>')).toBe('R&D < 5.\n\nTwo.');
  });

  it('is HTML when there is, so the reply can keep it', () => {
    expect(content('<p>R&amp;D is <strong>big</strong>.</p><p>One<br>two.</p>')).toBe(
      '<p>R&amp;D is <strong>big</strong>.</p><p>One<br>two.</p>'
    );
  });
});

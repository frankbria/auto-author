/**
 * Enhancing a selection keeps its paragraphs (#1452), on the REAL TipTap editor.
 * The page sends plain text and the server answers with the editor's HTML, or
 * with bare text for a single paragraph. Only bookClient is stubbed.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
import { ChapterEditor } from '../ChapterEditor';
import bookClient from '@/lib/api/bookClient';

jest.unmock('@tiptap/react');
jest.unmock('@tiptap/starter-kit');
jest.unmock('@tiptap/extension-placeholder');
jest.unmock('@tiptap/extension-character-count');

jest.mock('@/lib/api/bookClient');
jest.mock('../questions/QuestionContainer', () => ({ __esModule: true, default: () => null }));
// jsdom has no layout; the editor asks for it when it scrolls to the cursor.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const api = bookClient as jest.Mocked<typeof bookClient>;

type Target = { from: number; to: number } | null;
const TOOLS = {
  enhance: { open: /^enhance$/i, run: /^enhance$/i },
  dictation: { open: /^clean up dictation$/i, run: /^clean up$/i },
  style: { open: /^transform style$/i, run: /^transform$/i },
};

async function enhance(html: string, range: Target, enhanced: string, tool: keyof typeof TOOLS = 'enhance') {
  api.getChapterContent.mockResolvedValue({ content: html, chapter_id: 'A', book_id: 'bk' } as never);
  api.saveChapterContent.mockResolvedValue({} as never);
  api.enhanceChapterText.mockResolvedValue({ enhanced, metadata: {} } as never);
  api.enhanceVoiceTranscription.mockResolvedValue({ enhanced, metadata: {} } as never);
  api.transformChapterStyle.mockResolvedValue({ transformed: enhanced, metadata: {} } as never);
  const user = userEvent.setup();
  const { container } = render(<ChapterEditor bookId="bk" chapterId="A" />);
  const editor = () => (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
  await waitFor(() => expect(editor().getHTML()).toBe(html));
  if (range) act(() => { editor().commands.setTextSelection(range); });

  await user.click(screen.getByRole('button', { name: TOOLS[tool].open }));
  const intro = screen.getByRole('dialog').textContent;
  const { from, to } = editor().state.selection;
  const selected = editor().state.doc.textBetween(from, to);
  await user.click(screen.getAllByRole('button', { name: TOOLS[tool].run }).at(-1)!);
  await user.click(await screen.findByRole('button', { name: /apply/i }));
  const call = (tool === 'dictation' ? api.enhanceVoiceTranscription : api.enhanceChapterText).mock.lastCall;
  return { sent: call?.[2].content, html: editor().getHTML(), intro, selected };
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
});

it('sends a blank line between paragraphs, and puts paragraphs back', async () => {
  const result = await enhance('<p>One.</p><p>Two.</p>', { from: 1, to: 11 }, '<p>First.</p><p>Second.</p>');

  expect(result.sent).toBe('One.\n\nTwo.');
  expect(result.html).toBe('<p>First.</p><p>Second.</p>');
});

it('replaces a sentence without splitting its paragraph', async () => {
  const result = await enhance('<p>One. Two. Three.</p>', { from: 6, to: 10 }, 'And <strong>2</strong>.');

  expect(result.sent).toBe('Two.');
  expect(result.html).toBe('<p>One. And <strong>2</strong>. Three.</p>');
});

describe('quotes, signs and tags in a reply show as they are (#1465)', () => {
  const REPLY = 'He said, &quot;R&amp;D &lt; 5, so use the &lt;p&gt; tag&quot;.';
  const SHOWN = 'He said, "R&amp;D &lt; 5, so use the &lt;p&gt; tag".';

  it.each(['enhance', 'dictation'] as const)('in part of a paragraph: %s', async (tool) => {
    const result = await enhance('<p>He said no. Then he left.</p>', { from: 1, to: 11 }, REPLY, tool);
    expect(result.html).toBe(`<p>${SHOWN} Then he left.</p>`);
  });

  it.each(['enhance', 'dictation', 'style'] as const)('in a whole chapter of one paragraph: %s', async (tool) => {
    expect((await enhance('<p>He said no.</p>', null, REPLY, tool)).html).toBe(`<p>${SHOWN}</p>`);
  });

  it.each(['enhance', 'dictation', 'style'] as const)('in a chapter of several: %s', async (tool) => {
    const html = `<p>${REPLY}</p><p>Then <em>&quot;no&quot;</em>.</p>`;
    expect((await enhance('<p>He said no.</p><p>Then no.</p>', null, html, tool)).html).toBe(
      `<p>${SHOWN}</p><p>Then <em>"no"</em>.</p>`
    );
  });

  it('beside bold, in part of a paragraph', async () => {
    const result = await enhance('<p>He said no. Then.</p>', { from: 1, to: 11 }, 'He <strong>said</strong>, &quot;&lt;b&gt; no&quot;.');
    expect(result.html).toBe('<p>He <strong>said</strong>, "&lt;b&gt; no". Then.</p>');
  });
});

describe('part of a sentence is widened to the whole of it', () => {
  const HTML = '<p>He came. I had already paid Harris &amp; Cole. Then I left.</p>';
  const PART = { from: 12, to: 28 }; // "had already paid"
  const NOTE = /so the full sentence is selected/i;

  it.each(['enhance', 'dictation'] as const)('sent, replaced, selected and said so: %s', async (tool) => {
    const result = await enhance(HTML, PART, 'I had paid Harris &amp; Cole already.', tool);
    expect(result.sent).toBe('I had already paid Harris & Cole.');
    expect(result.html).toBe('<p>He came. I had paid Harris &amp; Cole already. Then I left.</p>');
    expect(result.selected).toBe('I had already paid Harris & Cole.');
    expect(result.intro).toMatch(NOTE);
  });

  it.each(['enhance', 'dictation'] as const)('says nothing about a whole sentence, or no selection: %s', async (tool) => {
    const whole = await enhance('<p>One. Two three. Four.</p>', { from: 6, to: 17 }, 'Two and three.', tool);
    expect(whole.sent).toBe('Two three.');
    expect(whole.html).toBe('<p>One. Two and three. Four.</p>');
    expect(whole.intro).not.toMatch(NOTE);
    cleanup();
    expect((await enhance('<p>One. Two.</p>', null, '<p>One.</p>', tool)).intro).not.toMatch(NOTE);
  });

  it('keeps the formatting of the words around the selection', async () => {
    const result = await enhance(
      '<p>One. I <strong>never</strong> paid them. Two.</p>', { from: 14, to: 18 },
      '<p>I <strong>never</strong> did pay them.</p>'
    );
    expect(result.sent).toBe('<p>I <strong>never</strong> paid them.</p>');
    expect(result.html).toBe('<p>One. I <strong>never</strong> did pay them. Two.</p>');
  });

  it('keeps empty paragraphs and line breaks between formatted sentences', async () => {
    const html = '<p><strong>First.</strong><br></p><p></p><p>Second.</p>';
    const result = await enhance(html, { from: 3, to: 18 }, html);
    expect(result.sent).toBe(html);
    expect(result.html).toBe(html);
  });

  it('gives a heading no full stop', async () => {
    const result = await enhance('<h2>What we paid</h2><p>One.</p>', { from: 6, to: 8 }, 'What we really paid.');
    expect(result.html).toBe('<h2>What we really paid</h2><p>One.</p>');
  });
});

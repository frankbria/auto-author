/**
 * Enhancing a selection keeps its paragraphs (#1452), on the REAL TipTap editor.
 * The page sends plain text and the server answers with the editor's HTML, or
 * with bare text for a single paragraph. Only bookClient is stubbed.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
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
  await user.click(screen.getAllByRole('button', { name: TOOLS[tool].run }).at(-1)!);
  await user.click(await screen.findByRole('button', { name: /apply/i }));
  return { sent: api.enhanceChapterText.mock.calls[0]?.[2].content, html: editor().getHTML() };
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

it('replaces a phrase without splitting its paragraph', async () => {
  const result = await enhance('<p>One two three.</p>', { from: 5, to: 8 }, 'and <strong>2</strong>');

  expect(result.sent).toBe('two');
  expect(result.html).toBe('<p>One and <strong>2</strong> three.</p>');
});

describe('quotes, signs and tags in a reply show as they are (#1465)', () => {
  const REPLY = 'He said, &quot;R&amp;D &lt; 5, so use the &lt;p&gt; tag&quot;';
  const SHOWN = 'He said, "R&amp;D &lt; 5, so use the &lt;p&gt; tag"';

  it.each(['enhance', 'dictation'] as const)('in part of a paragraph: %s', async (tool) => {
    const result = await enhance('<p>He said no. Then he left.</p>', { from: 1, to: 11 }, REPLY, tool);
    expect(result.html).toBe(`<p>${SHOWN}. Then he left.</p>`);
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
    const result = await enhance('<p>He said no. Then.</p>', { from: 1, to: 11 }, 'He <strong>said</strong>, &quot;&lt;b&gt; no&quot;');
    expect(result.html).toBe('<p>He <strong>said</strong>, "&lt;b&gt; no". Then.</p>');
  });
});

describe('fitting a rewrite into the rest of its paragraph (#1458)', () => {
  // "A very good result." with "very good" from 3 to 12.
  it.each([
    ['ends in a space', { from: 3, to: 13 }, 'great', '<p>A great result.</p>'],
    ['starts with a space', { from: 2, to: 12 }, 'great', '<p>A great result.</p>'],
    ['has a space at both ends', { from: 2, to: 13 }, '<strong>great</strong>', '<p>A <strong>great</strong> result.</p>'],
    ['ends in a space, when the reply is a paragraph', { from: 3, to: 13 }, '<p>great.</p>', '<p>A great result.</p>'],
    ['ends in a space, when that paragraph has bold', { from: 3, to: 13 }, '<p>&quot;<strong>great</strong>&quot;</p>', '<p>A "<strong>great</strong>" result.</p>'],
    ['the reply brings its own spaces', { from: 3, to: 13 }, ' great ', '<p>A great result.</p>'],
  ])('keeps the spaces of a selection that %s', async (_name, range, reply, html) => {
    expect((await enhance('<p>A very good result.</p>', range, reply)).html).toBe(html);
  });

  it.each([
    ['I kept a count.', '<p>I kept a count. Eleven.</p>'],
    ['I <strong>kept a count.</strong>', '<p>I <strong>kept a count</strong>. Eleven.</p>'],
    ['I kept a count...', '<p>I kept a count.... Eleven.</p>'],
  ])('drops a full stop the reply added: %s', async (reply, html) => {
    expect((await enhance('<p>I kept count. Eleven.</p>', { from: 1, to: 13 }, reply)).html).toBe(html);
  });

  // "The team met in place today." with "in place" from 14 to 22.
  it.each([
    ['in the U.S.', 'in the U.S. today'],
    ['at 9 <strong>p.m.</strong>', 'at 9 <strong>p.m.</strong> today'],
    ['with a Ph.D.', 'with a Ph.D. today'],
    ['at Larkfield Inc.', 'at Larkfield Inc. today'],
    ['on example.com.', 'on example.com today'],
    ['at version 3.5.', 'at version 3.5 today'],
    ['with the co.', 'with the co today'],
  ])('keeps an abbreviation its full stop, and only that: %s', async (reply, words) => {
    const result = await enhance('<p>The team met in place today.</p>', { from: 14, to: 22 }, reply);
    expect(result.html).toBe(`<p>The team met ${words}.</p>`);
  });

  it('leaves one full stop when an abbreviation meets the one after the selection', async () => {
    const result = await enhance('<p>We met at night. Then.</p>', { from: 8, to: 16 }, 'at 9 p.m.');
    expect(result.html).toBe('<p>We met at 9 p.m. Then.</p>');
  });

  it('keeps the full stop of a selection that had one', async () => {
    const result = await enhance('<p>I kept count. Eleven.</p>', { from: 1, to: 14 }, 'I kept a count.');
    expect(result.html).toBe('<p>I kept a count. Eleven.</p>');
  });
});

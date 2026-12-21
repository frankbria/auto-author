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

async function enhance(html: string, range: { from: number; to: number }, enhanced: string) {
  api.getChapterContent.mockResolvedValue({ content: html, chapter_id: 'A', book_id: 'bk' } as never);
  api.saveChapterContent.mockResolvedValue({} as never);
  api.enhanceChapterText.mockResolvedValue({ enhanced, metadata: {} } as never);
  const user = userEvent.setup();
  const { container } = render(<ChapterEditor bookId="bk" chapterId="A" />);
  const editor = () => (container.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
  await waitFor(() => expect(editor().getHTML()).toBe(html));
  act(() => { editor().commands.setTextSelection(range); });

  await user.click(screen.getByRole('button', { name: /^enhance$/i }));
  await user.click(screen.getAllByRole('button', { name: /^enhance$/i }).at(-1)!);
  await user.click(await screen.findByRole('button', { name: /apply/i }));
  return { sent: api.enhanceChapterText.mock.calls[0][2].content, html: editor().getHTML() };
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

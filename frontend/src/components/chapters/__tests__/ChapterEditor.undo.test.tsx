/**
 * Undo never goes back past a chapter's own text (#1441), on the REAL TipTap
 * editor (jest.setup.ts mocks it globally). bookClient is stubbed at its method
 * boundary. The AI dialogs only hand over their text.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import { ChapterEditor } from '../ChapterEditor';
import bookClient from '@/lib/api/bookClient';

jest.unmock('@tiptap/react');
jest.unmock('@tiptap/starter-kit');
jest.unmock('@tiptap/extension-placeholder');
jest.unmock('@tiptap/extension-character-count');
jest.mock('@/lib/api/bookClient');
jest.mock('../questions/QuestionContainer', () => ({
  __esModule: true,
  default: ({ onDraftGenerated }: { onDraftGenerated: (draft: string) => void }) => (
    <button onClick={() => onDraftGenerated('<p>Draft</p>')}>Use This Draft</button>
  ),
}));
jest.mock('../StyleTransformer', () => ({
  StyleTransformer: ({ onApply }: { onApply: (text: string) => void }) => (
    <button onClick={() => onApply('<p>Rewritten</p>')}>Rewrite</button>
  ),
}));
const client = bookClient as jest.Mocked<typeof bookClient>;

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const editor = () => (document.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
const run = (command: (e: Editor) => unknown) => act(async () => { command(editor()); });
const text = () => editor().getText({ blockSeparator: '|' });
const button = (name: string) => screen.getByRole('button', { name });
/** Undo and Redo, far more often than there are steps. */
const undoAll = () => run((e) => { for (let i = 0; i < 20; i++) e.commands.undo(); });
const redoAll = () => run((e) => { for (let i = 0; i < 20; i++) e.commands.redo(); });
// Steps closer together than this count as one.
const type = async (words: string) => {
  await wait(600);
  await run((e) => e.commands.insertContentAt(e.state.doc.content.size - 1, words));
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.clear();
  sessionStorage.clear();
  jest.useFakeTimers();
  client.saveChapterContent.mockResolvedValue({ last_modified: 'saved' } as never);
  client.getChapterContent.mockImplementation(async (_book, chapter) => ({ content: `<p>Text of ${chapter}</p>`, last_modified: 'loaded' }) as never);
});
afterEach(() => jest.useRealTimers());

async function open(chapterId = 'A') {
  const view = render(<ChapterEditor bookId="bk" chapterId={chapterId} chapterTitle="T" />);
  await wait(0);
  return view;
}

it('does nothing on a chapter just opened, whose Undo and Redo are greyed out', async () => {
  await open();
  expect(button('Undo')).toBeDisabled();
  expect(button('Redo')).toBeDisabled();
  await undoAll();
  await wait(10_000);
  expect(text()).toBe('Text of A');
  expect(client.saveChapterContent).not.toHaveBeenCalled();
});

it('takes back the writer’s own edits, and stops at the text as loaded', async () => {
  await open();
  await type(' one');
  await type(' two');
  expect(button('Undo')).toBeEnabled();
  await run((e) => e.commands.undo());
  expect(text()).toBe('Text of A one');
  await undoAll();
  expect(text()).toBe('Text of A');
  expect(button('Undo')).toBeDisabled();
  await redoAll();
  expect(text()).toBe('Text of A one two');
});

it('never reaches another chapter’s text, even when one editor shows both', async () => {
  const { rerender } = await open('A');
  await type(' one');
  rerender(<ChapterEditor bookId="bk" chapterId="B" chapterTitle="T" />);
  await wait(0);
  expect(text()).toBe('Text of B');
  await undoAll();
  expect(text()).toBe('Text of B');
  await redoAll();
  expect(text()).toBe('Text of B');
});

it('stops at text handed in from outside', async () => {
  const { rerender } = render(<ChapterEditor bookId="bk" chapterId="A" chapterTitle="T" initialContent="<p>First</p>" />);
  await wait(0);
  rerender(<ChapterEditor bookId="bk" chapterId="A" chapterTitle="T" initialContent="<p>Second</p>" />);
  await wait(0);
  await undoAll();
  expect(text()).toBe('Second');
});

it('stops at the newer version after a conflict, and Redo brings nothing back', async () => {
  await open();
  await type(' one');
  await type(' two');
  await run((e) => e.commands.undo());
  client.saveChapterContent.mockRejectedValueOnce(
    Object.assign(new Error('changed'), { statusCode: 409, currentContent: '<p>Newer</p>', currentLastModified: 'newer' })
  );
  await wait(5000);
  fireEvent.click(screen.getByRole('button', { name: /reload/i }));
  await wait(0);
  expect(text()).toBe('Newer');
  await undoAll();
  expect(text()).toBe('Newer');
  await redoAll();
  expect(text()).toBe('Newer');
});

it('stops at a restored backup', async () => {
  localStorage.setItem('chapter-backup-bk-A', JSON.stringify({ content: '<p>Backed up</p>', timestamp: Date.now() }));
  await open();
  fireEvent.click(button('Restore Backup'));
  await wait(0);
  await undoAll();
  expect(text()).toBe('Backed up');
  await wait(5000);
  expect(client.saveChapterContent.mock.calls.map((call) => call[2])).toEqual(['<p>Backed up</p>']);
});

it('takes back an inserted draft and an AI rewrite', async () => {
  await open();
  await wait(600);
  fireEvent.click(button('Rewrite'));
  expect(text()).toBe('Rewritten');
  await run((e) => e.commands.undo());
  expect(text()).toBe('Text of A');

  await wait(600);
  await act(async () => { fireEvent.mouseDown(screen.getByRole('tab', { name: 'Interview Questions' })); });
  fireEvent.click(button('Use This Draft'));
  await act(async () => { fireEvent.mouseDown(screen.getByRole('tab', { name: /editor/i })); });
  expect(text()).toContain('Draft');
  await run((e) => e.commands.undo());
  expect(text()).toBe('Text of A');
});

it('keeps the loaded text when a draft that waited for Retry is undone', async () => {
  client.getChapterContent.mockRejectedValueOnce(new Error('offline'));
  await open();
  await act(async () => { fireEvent.mouseDown(screen.getByRole('tab', { name: 'Interview Questions' })); });
  fireEvent.click(button('Use This Draft'));
  await act(async () => { fireEvent.mouseDown(screen.getByRole('tab', { name: /editor/i })); });
  fireEvent.click(button('Retry'));
  await wait(0);
  expect(text()).toBe('Text of A|Draft');
  await undoAll();
  expect(text()).toBe('Text of A');
});

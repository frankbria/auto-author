/**
 * An empty chapter opens on the editor, with one line pointing to the guided
 * step that leads to a first draft (#1409).
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChapterEditor } from '../ChapterEditor';
import bookClient from '@/lib/api/bookClient';

// The real editor: jest.setup.ts replaces it with a stand-in that is never empty or full.
jest.unmock('@tiptap/react');
jest.unmock('@tiptap/starter-kit');
jest.unmock('@tiptap/extension-placeholder');
jest.unmock('@tiptap/extension-character-count');
// jsdom has no layout, and inserting a draft measures the text.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

jest.mock('@/lib/api/bookClient');
jest.mock('../DraftGenerator', () => ({ DraftGenerator: () => <div>Draft Generator</div> }));
jest.mock('../StyleTransformer', () => ({ StyleTransformer: () => <div>Style Transformer</div> }));
jest.mock('../questions/QuestionContainer', () => ({
  __esModule: true,
  default: ({ onDraftGenerated, onSwitchToEditor }: { onDraftGenerated: (d: string) => void; onSwitchToEditor: () => void }) => (
    <button onClick={() => { onDraftGenerated('<p>A draft</p>'); onSwitchToEditor(); }}>Use a draft</button>
  ),
}));

const client = bookClient as jest.Mocked<typeof bookClient>;
const pointer = () => screen.queryByRole('button', { name: 'Answer questions about this chapter' });
const open = async (content: string) => {
  client.getChapterContent.mockResolvedValue({ content } as never);
  render(<ChapterEditor bookId="b" chapterId="c" chapterTitle="T" />);
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeInTheDocument());
};

describe('ChapterEditor pointer to Interview Questions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each(['', '<p></p>'])('is shown on an empty chapter (%p), and opens the questions with focus on their tab', async (content) => {
    await open(content);

    await userEvent.setup().click(pointer()!);

    const tab = screen.getByRole('tab', { name: 'Interview Questions' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveFocus();
  });

  it('is not shown on a chapter with text', async () => {
    await open('<p>Some writing</p>');
    expect(pointer()).toBeNull();
  });

  it('stays put while the writer types, so the text does not jump', async () => {
    await open('');
    const box = document.querySelector('.ProseMirror') as HTMLElement & { editor: { commands: { insertContent: (t: string) => void } } };
    act(() => { box.editor.commands.insertContent('Hello'); });
    expect(box).toHaveTextContent('Hello');
    expect(pointer()).toBeInTheDocument();
  });

  it('is gone on returning from the questions with a draft', async () => {
    await open('');
    const user = userEvent.setup();
    await user.click(pointer()!);
    await user.click(screen.getByRole('button', { name: 'Use a draft' }));

    await waitFor(() => expect(document.querySelector('.ProseMirror')).toHaveTextContent('A draft'));
    expect(pointer()).toBeNull();
  });

  it('is not shown when an unsaved backup is on offer', async () => {
    localStorage.setItem('chapter-backup-b-c', JSON.stringify({ content: '<p>kept</p>', timestamp: Date.now(), error: 'x' }));
    await open('');
    expect(screen.getByText(/local backup of your content/i)).toBeInTheDocument();
    expect(pointer()).toBeNull();
  });

  it('is not shown when the chapter could not be loaded', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    client.getChapterContent.mockRejectedValue(new Error('down'));
    render(<ChapterEditor bookId="b" chapterId="c" chapterTitle="T" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument());
    expect(pointer()).toBeNull();
  });
});

import React, { Suspense } from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import EditTOCPage from '../edit-toc/page';
import { useSession } from '@/lib/auth-client';
import bookClient from '@/lib/api/bookClient';
import { flushChapterContent } from '@/components/chapters/chapterContentSave';
import { dragTo, layOutRows } from '@/__tests__/helpers/outlineDrag';

jest.mock('@/lib/auth-client');
jest.mock('@/lib/api/bookClient');
jest.mock('@/hooks/useTocSync', () => ({ triggerTocUpdateEvent: jest.fn() }));

const mockBookClient = bookClient as jest.Mocked<typeof bookClient>;

// Pre-fulfilled thenable so React's use(params) reads synchronously (#194).
function fulfilledParams<T>(value: T): Promise<T> {
  const p = Promise.resolve(value) as Promise<T> & { status: string; value: T };
  p.status = 'fulfilled';
  p.value = value;
  return p;
}

// #861: the backend writes status "in-progress" once a chapter passes 100 words.
// The frontend enum used "in_progress", so the indicator threw and the error
// boundary replaced the whole page.
const tocWith = (chapters: unknown[], version?: number) =>
  ({ toc: { chapters, total_chapters: chapters.length, estimated_pages: 15, structure_notes: '' }, version }) as never;

const chapter = (id: string, title: string, order: number, status: string) => ({
  id, title, description: '', level: 1, order, status, word_count: 10, subchapters: [],
});

// Deleting is async since #906: a chapter with writing or answers asks first.
async function deleteChapterAt(index: number, { confirm = false } = {}) {
  const rows = screen.getAllByTitle('Delete Chapter').length;
  fireEvent.click(screen.getAllByTitle('Delete Chapter')[index]);
  if (confirm) {
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete chapter' }));
  }
  await waitFor(() => expect(screen.getAllByTitle('Delete Chapter').length).toBeLessThan(rows));
}

function renderPage() {
  return render(
    <Suspense fallback={null}>
      <EditTOCPage params={fulfilledParams({ bookId: 'book-1' })} />
    </Suspense>
  );
}

describe('Edit TOC page: chapter with backend status "in-progress" (#861)', () => {
  it('shows "In Progress" instead of crashing', async () => {
    (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
    mockBookClient.getToc.mockResolvedValue({
      toc: {
        chapters: [
          {
            id: 'ch1',
            title: 'Drafted Chapter',
            description: 'has a real draft',
            level: 1,
            order: 1,
            status: 'in-progress',
            word_count: 250,
            subchapters: [],
          },
        ],
        total_chapters: 1,
        estimated_pages: 15,
        structure_notes: '',
      },
    } as never);

    render(
      <Suspense fallback={null}>
        <EditTOCPage params={fulfilledParams({ bookId: 'book-1' })} />
      </Suspense>
    );

    expect(await screen.findByDisplayValue('Drafted Chapter')).toBeInTheDocument();
    expect(screen.getByText('In Progress')).toBeInTheDocument();
  });
});

describe('Edit TOC page: editing a TOC that has in-progress chapters (#861)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
    mockBookClient.getToc.mockResolvedValue(
      tocWith([chapter('c1', 'One', 1, 'in-progress'), chapter('c2', 'Two', 2, 'draft')])
    );
    mockBookClient.updateToc.mockResolvedValue(undefined as never);
  });

  it('renames, adds, nests and deletes chapters, then saves the edited tree', async () => {
    renderPage();
    fireEvent.change(await screen.findByDisplayValue('One'), { target: { value: 'One renamed' } });
    fireEvent.change(screen.getAllByPlaceholderText('Chapter description (optional)')[0], {
      target: { value: 'about one' },
    });
    fireEvent.click(screen.getAllByTitle('Add Subchapter')[0]);
    fireEvent.click(screen.getByRole('button', { name: /add chapter/i }));
    await deleteChapterAt(2, { confirm: true }); // One, its new subchapter, then Two
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Chapter title' })[1], { target: { value: 'Added' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Subchapter title' }), { target: { value: 'Nested' } });
    expect(screen.queryByDisplayValue('Two')).not.toBeInTheDocument();
    expect(screen.getByText('In Progress')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalled());
    const saved = mockBookClient.updateToc.mock.calls[0][1] as { chapters: { title: string; subchapters: unknown[] }[] };
    expect(saved.chapters.map((c) => c.title)).toEqual(['One renamed', 'Added']);
    expect(saved.chapters[0].subchapters).toHaveLength(1);
  });

  it('gives added chapters and subchapters ids no other item has (#754)', async () => {
    // Positional ids (`ch${toc.length + 1}`) repeated an existing id after a
    // delete, and one autosave then overwrote both chapters.
    mockBookClient.getToc.mockResolvedValue(
      tocWith([chapter('ch1', 'One', 1, 'draft'), chapter('ch2', 'Two', 2, 'draft'), chapter('ch3', 'Three', 3, 'draft')])
    );
    renderPage();
    await screen.findByDisplayValue('Two');
    await deleteChapterAt(1, { confirm: true }); // Two
    fireEvent.click(screen.getByRole('button', { name: /add chapter/i }));
    fireEvent.click(screen.getAllByTitle('Add Subchapter')[0]);
    fireEvent.click(screen.getAllByTitle('Add Subchapter')[0]);
    await deleteChapterAt(1); // One's first subchapter: added here, empty
    fireEvent.click(screen.getAllByTitle('Add Subchapter')[0]);
    for (const title of screen.getAllByRole('textbox', { name: /title$/ })) {
      fireEvent.change(title, { target: { value: 'Titled' } });
    }

    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalled());
    const saved = mockBookClient.updateToc.mock.calls[0][1] as {
      chapters: { id: string; subchapters: { id: string }[] }[];
    };
    const ids = saved.chapters.flatMap((c) => [c.id, ...c.subchapters.map((s) => s.id)]);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  it('reorders by drag and drop', async () => {
    renderPage();
    layOutRows();
    await screen.findByDisplayValue('One');
    dragTo('Two', 'One', 'upper half');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalled());
    const saved = mockBookClient.updateToc.mock.calls[0][1] as { chapters: { title: string }[] };
    expect(saved.chapters.map((c) => c.title)).toEqual(['Two', 'One']);
    jest.restoreAllMocks();
  });

  it('shows an error when the save fails', async () => {
    mockBookClient.updateToc.mockRejectedValue(new Error('boom'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    expect(await screen.findByText(/failed to save the table of contents/i)).toBeInTheDocument();
  });

  it('says what to do when the server refuses duplicate chapter ids (#885)', async () => {
    mockBookClient.updateToc.mockRejectedValue(
      Object.assign(new Error('Chapter ids must be unique across the table of contents'), { statusCode: 400 })
    );
    jest.spyOn(console, 'error').mockImplementation(() => {});
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    expect(await screen.findByText(/two chapters share an id/i)).toBeInTheDocument();
    expect(screen.queryByText(/failed to save the table of contents/i)).not.toBeInTheDocument();
  });

  it('shows the empty state for a book with no TOC', async () => {
    mockBookClient.getToc.mockResolvedValue({ toc: null } as never);
    renderPage();
    expect(await screen.findByText(/no chapters yet/i)).toBeInTheDocument();
  });
});

describe('Edit TOC page: optimistic lock (#750)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
    mockBookClient.getToc.mockResolvedValue(tocWith([chapter('c1', 'One', 1, 'draft')], 4));
    mockBookClient.updateToc.mockResolvedValue(undefined as never);
  });

  it('sends the version read from GET /toc as expected_version', async () => {
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalled());
    expect(mockBookClient.updateToc.mock.calls[0][1]).toEqual(expect.objectContaining({ expected_version: 4 }));
  });

  it('sends expected_version on a first save too: a book with no TOC yet is version 1 (#871)', async () => {
    mockBookClient.getToc.mockResolvedValue(tocWith([chapter('c1', 'One', 1, 'draft')], 1));
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalled());
    expect(mockBookClient.updateToc.mock.calls[0][1]).toEqual(expect.objectContaining({ expected_version: 1 }));
  });

  it('reads the outline only once text still being saved from the editor has landed (#1440)', async () => {
    const edit = { bookId: 'book-1', chapterId: 'c1', content: '<p>Typed</p>' };
    for (const landed of [true, false]) {
      mockBookClient.getToc.mockClear();
      let finish!: () => void;
      mockBookClient.saveChapterContent.mockReturnValue(new Promise((resolve, reject) => {
        finish = () => (landed ? resolve({ last_modified: 'later' } as never) : reject(new Error('offline')));
      }));
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const save = flushChapterContent(edit, new Map());
      const { unmount } = renderPage();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      expect(mockBookClient.getToc).not.toHaveBeenCalled();
      finish();
      await save;
      await screen.findByDisplayValue('One');
      unmount();
    }
  });

  it('does not wait for ever for a save that never ends', async () => {
    jest.useFakeTimers();
    try {
      mockBookClient.getToc.mockClear();
      let finish!: () => void;
      mockBookClient.saveChapterContent.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ last_modified: 'later' } as never); }));
      const save = flushChapterContent({ bookId: 'book-1', chapterId: 'c1', content: '<p>Typed</p>' }, new Map());
      renderPage();
      await act(async () => { await jest.advanceTimersByTimeAsync(9_900); });
      expect(mockBookClient.getToc).not.toHaveBeenCalled();
      await act(async () => { await jest.advanceTimersByTimeAsync(200); });
      expect(mockBookClient.getToc).toHaveBeenCalled();
      finish(); // or the tests after this one would wait for it
      await save;
    } finally {
      jest.useRealTimers();
    }
  });

  it('on a 409 says the TOC changed elsewhere and Reload refetches the new version', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockBookClient.updateToc.mockRejectedValue(Object.assign(new Error('modified by another user'), { statusCode: 409 }));
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.change(screen.getByDisplayValue('One'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    expect(await screen.findByText(/changed elsewhere/i)).toBeInTheDocument();
    expect(screen.queryByText(/failed to save the table of contents/i)).not.toBeInTheDocument();

    mockBookClient.getToc.mockResolvedValue(tocWith([chapter('c1', 'Theirs', 1, 'draft')], 5));
    fireEvent.click(screen.getByRole('button', { name: /reload/i }));
    expect(await screen.findByDisplayValue('Theirs')).toBeInTheDocument();
    expect(screen.queryByText(/changed elsewhere/i)).not.toBeInTheDocument();

    mockBookClient.updateToc.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalledTimes(2));
    expect(mockBookClient.updateToc.mock.calls[1][1]).toEqual(expect.objectContaining({ expected_version: 5 }));
  });

  it('drops the Reload button when a later save fails for a non-conflict reason', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockBookClient.updateToc.mockRejectedValueOnce(Object.assign(new Error('conflict'), { statusCode: 409 }));
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    expect(await screen.findByRole('button', { name: /reload/i })).toBeInTheDocument();

    mockBookClient.updateToc.mockRejectedValueOnce(Object.assign(new Error('boom'), { statusCode: 500 }));
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    expect(await screen.findByText(/failed to save the table of contents/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reload/i })).not.toBeInTheDocument();
  });
});

describe('Edit TOC page: a table of contents too large to save (#1038)', () => {
  it('shows the server message instead of the generic failure', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
    mockBookClient.getToc.mockResolvedValue(tocWith([chapter('c1', 'One', 1, 'draft')], 4));
    const detail = 'The table of contents is too large to save: the limit is 262,144 bytes.';
    mockBookClient.updateToc.mockRejectedValue(Object.assign(new Error(detail), { statusCode: 413 }));
    renderPage();
    await screen.findByDisplayValue('One');
    fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
    expect(await screen.findByText(detail)).toBeInTheDocument();
    expect(screen.queryByText(/failed to save the table of contents/i)).not.toBeInTheDocument();
  });
});

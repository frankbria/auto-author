/**
 * An outline has two levels, chapters and subchapters (#1428, found in review).
 *
 * The page drew two, but could make a third, and dropped one it loaded: a save
 * then deleted those chapters with their writing and answers, and said nothing.
 */
import React, { Suspense } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useSession } from '@/lib/auth-client';
import { bookClient } from '@/lib/api/bookClient';
import EditTOCPage from '../edit-toc/page';
import { dragTo, layOutRows } from '@/__tests__/helpers/outlineDrag';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/lib/auth-client');
jest.mock('@/lib/api/bookClient');
jest.mock('@/hooks/useTocSync', () => ({ triggerTocUpdateEvent: jest.fn() }));

const mockBookClient = bookClient as jest.Mocked<typeof bookClient>;

function fulfilledParams<T>(value: T): Promise<T> {
  const p = Promise.resolve(value) as Promise<T> & { status: string; value: T };
  p.status = 'fulfilled';
  p.value = value;
  return p;
}

type Saved = { id: string; title: string; level: number; order: number; subchapters?: Saved[] };
const item = (id: string, subchapters: unknown = [], title: string | undefined = id) => ({
  id, title, description: `about ${id}`, level: 1, order: 1, status: 'draft', word_count: 5, subchapters,
});

async function open(chapters: unknown[]) {
  mockBookClient.getToc.mockResolvedValue({
    toc: { chapters, total_chapters: chapters.length, estimated_pages: 1, structure_notes: '' }, version: 3,
  } as never);
  render(
    <Suspense fallback={null}>
      <EditTOCPage params={fulfilledParams({ bookId: 'book-1' })} />
    </Suspense>
  );
  await screen.findByDisplayValue('A');
}

const rowOf = (title: string) => screen.getByDisplayValue(title).closest('[data-chapter-row]')!;
const drop = (dragged: string, target: string) => dragTo(dragged, target, 'upper half');
const shown = () => screen.getAllByRole('textbox', { name: /title$/ }).map((t) => (t as HTMLInputElement).value);

/** Saves, and returns the outline sent: each chapter's id with its subchapters' ids. */
async function saved() {
  fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
  await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalledTimes(1));
  const { chapters } = mockBookClient.updateToc.mock.calls[0][1] as unknown as { chapters: Saved[] };
  for (const chapter of chapters) {
    expect(chapter.level).toBe(1);
    expect((chapter.subchapters ?? []).map((s) => [s.level, s.order, s.subchapters]))
      .toEqual((chapter.subchapters ?? []).map((_, i) => [2, i + 1, undefined]));
  }
  return chapters.map((c) => [c.id, (c.subchapters ?? []).map((s) => s.id)]);
}

beforeEach(() => {
  jest.clearAllMocks();
  layOutRows();
  (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
  mockBookClient.updateToc.mockResolvedValue(undefined as never);
});

it('offers Add Subchapter on chapters only', async () => {
  await open([item('A', [item('a1')]), item('B')]);
  expect(rowOf('A').querySelector('[title="Add Subchapter"]')).toBeInTheDocument();
  expect(rowOf('B').querySelector('[title="Add Subchapter"]')).toBeInTheDocument();
  expect(rowOf('a1').querySelector('[title="Add Subchapter"]')).not.toBeInTheDocument();
});

it('shows and keeps chapters stored any deeper, as subchapters in the same order', async () => {
  await open([item('A', [item('a1', [item('deep', [item('deeper')])]), item('a2')]), item('B')]);
  expect(shown()).toEqual(['A', 'a1', 'deep', 'deeper', 'a2', 'B']);
  expect(await saved()).toEqual([['A', ['a1', 'deep', 'deeper', 'a2']], ['B', []]]);
});

it('warns before removing a chapter that was stored deeper', async () => {
  mockBookClient.getChapterQuestionProgress.mockResolvedValue({ total: 0, completed: 0, in_progress: 0 } as never);
  await open([item('A', [item('a1', [item('deep')])])]);
  fireEvent.click(rowOf('deep').querySelector('[title="Delete Chapter"]')!);
  expect(await screen.findByRole('alertdialog')).toHaveTextContent('5 words');
});

it('asks for the title of a stored chapter that has none, where it can be typed', async () => {
  await open([item('A', [{ ...item('a1', [{ ...item('deep'), title: null }]) }, null])]);
  fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
  expect(mockBookClient.updateToc).not.toHaveBeenCalled();
  const untitled = screen.getAllByRole('textbox', { name: 'Subchapter title' })[1];
  expect(untitled).toHaveFocus();
  fireEvent.change(untitled, { target: { value: 'Named' } });
  expect(await saved()).toEqual([['A', ['a1', 'deep']]]);
});

it('keeps the subchapters of a chapter dropped among another one’s', async () => {
  await open([item('A', [item('a1'), item('a2')]), item('B', [item('b1'), item('b2')])]);
  drop('B', 'a2');
  expect(shown()).toEqual(['A', 'a1', 'B', 'b1', 'b2', 'a2']);
  expect(await saved()).toEqual([['A', ['a1', 'B', 'b1', 'b2', 'a2']]]);
});

it('still moves chapters with their subchapters, and subchapters between levels', async () => {
  await open([item('A', [item('a1')]), item('B', [item('b1')]), item('C')]);
  drop('B', 'A');
  expect(shown()).toEqual(['B', 'b1', 'A', 'a1', 'C']);
  drop('a1', 'C');
  drop('C', 'b1');
  expect(await saved()).toEqual([['B', ['C', 'b1']], ['A', []], ['a1', []]]);
});

it('leaves a chapter where it is when it is dropped on its own subchapter (#1434)', async () => {
  await open([item('A', [item('a1')]), item('B')]);
  drop('A', 'a1');
  expect(await saved()).toEqual([['A', ['a1']], ['B', []]]);
});

/**
 * A writer can put chapters in any order on the outline page (#1434). A dragged
 * chapter always landed before the one it was dropped on, so it could not move
 * one place down or to the end, and nothing but a mouse could move it.
 */
import React, { Suspense } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '@/lib/auth-client';
import { bookClient } from '@/lib/api/bookClient';
import EditTOCPage from '../edit-toc/page';
import { dragOver, dragTo, layOutRows } from '@/__tests__/helpers/outlineDrag';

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

type Item = { id: string; title: string; description: string; subchapters: Item[] };
const item = (id: string, subchapters: Item[] = []): Item => ({ id, title: id, description: `about ${id}`, subchapters });

async function open(...chapters: Item[]) {
  mockBookClient.getToc.mockResolvedValue({ toc: { chapters, total_chapters: chapters.length }, version: 3 } as never);
  render(
    <Suspense fallback={null}>
      <EditTOCPage params={fulfilledParams({ bookId: 'book-1' })} />
    </Suspense>
  );
  await screen.findByDisplayValue(chapters[0].title);
}

/** The outline shown, subchapters marked with a dash. */
const shown = () =>
  screen.getAllByRole('textbox', { name: /title$/ })
    .map((t) => (t.getAttribute('aria-label') === 'Subchapter title' ? '-' : '') + (t as HTMLInputElement).value);

async function saved() {
  fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
  await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalledTimes(1));
  return (mockBookClient.updateToc.mock.calls[0][1] as unknown as { chapters: Item[] }).chapters;
}

const line = () => screen.queryByTestId('drop-line');
const lineIn = () => line()?.closest('[data-chapter-row]')?.querySelector('input')?.value;

beforeEach(() => {
  jest.clearAllMocks();
  layOutRows();
  (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
  mockBookClient.updateToc.mockResolvedValue(undefined as never);
});

describe('dragging', () => {
  it.each([
    ['one place down', 'A', 'B', 'lower half', ['B', 'A', 'C']],
    ['to the end', 'A', 'C', 'lower half', ['B', 'C', 'A']],
    ['below everything', 'A', 'C', 'gap below', ['B', 'C', 'A']],
    ['into the gap between two', 'A', 'B', 'gap below', ['B', 'A', 'C']],
    ['onto the upper half', 'C', 'B', 'upper half', ['A', 'C', 'B']],
    ['to the top', 'C', 'A', 'upper half', ['C', 'A', 'B']],
    ['onto itself', 'B', 'B', 'lower half', ['A', 'B', 'C']],
  ] as const)('moves a chapter %s', async (_what, dragged, target, place, expected) => {
    await open(item('A'), item('B'), item('C'));
    dragTo(dragged, target, place);
    expect(shown()).toEqual(expected);
  });

  it('lands after a chapter’s subchapters, with its own', async () => {
    await open(item('A', [item('a1')]), item('B', [item('b1'), item('b2')]), item('C'));
    dragTo('A', 'B', 'lower half');
    expect(shown()).toEqual(['B', '-b1', '-b2', 'A', '-a1', 'C']);
    expect((await saved())[1]).toMatchObject({ id: 'A', description: 'about A', subchapters: [{ id: 'a1', description: 'about a1' }] });
  });

  it('puts a chapter dropped below a last subchapter at the end, as a chapter', async () => {
    await open(item('A'), item('B', [item('b1')]));
    dragTo('A', 'b1', 'gap below');
    expect(shown()).toEqual(['B', '-b1', 'A']);
  });

  it('moves a subchapter below another', async () => {
    await open(item('A', [item('a1'), item('a2'), item('a3')]));
    dragTo('a1', 'a2', 'lower half');
    expect(shown()).toEqual(['A', '-a2', '-a1', '-a3']);
  });

  it('shows a line where the chapter will land, and only while it is dragged', async () => {
    await open(item('A'), item('B', [item('b1')]), item('C'));
    expect(line()).toBeNull();

    dragOver('A', 'C', 'upper half');
    expect([lineIn(), line()!.dataset.place]).toEqual(['C', 'before']);
    // After B is after its subchapters too, so that is where the line goes.
    const drag = dragOver('A', 'B', 'lower half');
    expect([lineIn(), line()!.dataset.place]).toEqual(['b1', 'after']);

    drag.cancel();
    expect(line()).toBeNull();
    dragTo('A', 'C', 'lower half');
    expect(line()).toBeNull();
  });
});

describe('Move up and Move down', () => {
  const button = (name: string) => screen.getByRole('button', { name });

  it('swaps a chapter with its neighbour, keeps the focus and says where it is', async () => {
    const user = userEvent.setup();
    await open(item('A', [item('a1')]), item('B'), item('C'));
    button('Move A down').focus();
    await user.keyboard('{Enter}');
    expect(shown()).toEqual(['B', 'A', '-a1', 'C']);
    expect(button('Move A down')).toHaveFocus();
    expect(screen.getByText('A, chapter 2 of 3')).toHaveAttribute('role', 'status');

    await user.keyboard('{Enter}');
    expect(shown()).toEqual(['B', 'C', 'A', '-a1']);
    await user.click(button('Move C up'));
    expect(shown()).toEqual(['C', 'B', 'A', '-a1']);
    expect((await saved()).map((c) => [c.id, c.description, c.subchapters.map((s) => s.id)])).toEqual([
      ['C', 'about C', []], ['B', 'about B', []], ['A', 'about A', ['a1']],
    ]);
  });

  it('stays reachable at either end, where it does nothing', async () => {
    const user = userEvent.setup();
    await open(item('A'), item('B'));
    expect(button('Move A up')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Move A up')).toBeEnabled();
    expect(button('Move A down')).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(button('Move A up'));
    await user.click(button('Move B down'));
    expect(shown()).toEqual(['A', 'B']);

    await user.click(button('Move A down'));
    expect(button('Move A down')).toHaveFocus();
    expect(button('Move A down')).toHaveAttribute('aria-disabled', 'true');
  });

  it('moves a subchapter within its own chapter only', async () => {
    const user = userEvent.setup();
    await open(item('A', [item('a1'), item('a2')]), item('B'));
    await user.click(button('Move a1 down'));
    expect(shown()).toEqual(['A', '-a2', '-a1', 'B']);
    expect(screen.getByText('a1, subchapter 2 of 2')).toHaveAttribute('role', 'status');
    await user.click(button('Move a1 down'));
    expect(shown()).toEqual(['A', '-a2', '-a1', 'B']);
  });

  it('names one that has no title yet', async () => {
    const user = userEvent.setup();
    await open(item('A'));
    await user.click(screen.getByRole('button', { name: 'Add Chapter' }));
    await user.click(button('Move untitled chapter up'));
    expect(shown()).toEqual(['', 'A']);
    expect(screen.getByText('Untitled, chapter 1 of 2')).toHaveAttribute('role', 'status');
  });
});

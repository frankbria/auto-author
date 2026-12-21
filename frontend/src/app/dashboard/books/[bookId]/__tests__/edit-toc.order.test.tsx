/**
 * A writer can put chapters in any order on the outline page (#1434). A dragged
 * chapter always landed before the one it was dropped on, so it could not move
 * one place down or to the end, and nothing but a mouse could move it.
 */
import React, { Suspense } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '@/lib/auth-client';
import { bookClient } from '@/lib/api/bookClient';
import EditTOCPage from '../edit-toc/page';
import { dragOver, dragTo, layOutRows, setDragImage } from '@/__tests__/helpers/outlineDrag';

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

  it('starts at the handle only, and shows the whole row', async () => {
    await open(item('A'), item('B'));
    const row = screen.getByDisplayValue('A').closest('[data-chapter-row]')!;
    expect([...row.parentElement!.querySelectorAll('[draggable="true"]')].map((e) => e.getAttribute('title'))).toEqual(['Drag to reorder']);
    dragOver('A', 'B', 'lower half');
    expect(setDragImage).toHaveBeenCalledWith(row, expect.any(Number), expect.any(Number));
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

describe('the outline on the chapter that moved', () => {
  const outlined = () => [...document.querySelectorAll('[data-just-moved]')].map((e) => e.querySelector('input')!.value);

  it('is on one chapter at a time, for 1.5 seconds after its last move', async () => {
    await open(item('A'), item('B'), item('C'));
    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Move A down' }));
      act(() => jest.advanceTimersByTime(1000));
      fireEvent.click(screen.getByRole('button', { name: 'Move A down' }));
      act(() => jest.advanceTimersByTime(1000));
      expect(outlined()).toEqual(['A']);
      fireEvent.click(screen.getByRole('button', { name: 'Move C up' }));
      expect(outlined()).toEqual(['C']);
      act(() => jest.advanceTimersByTime(1500));
      expect(outlined()).toEqual([]);
      dragTo('A', 'B', 'upper half');
      expect(outlined()).toEqual(['A']);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('pressing Move again in the same spot (#1439)', () => {
  /**
   * A page 1000 tall above and around the outline, in a window 800 tall: rows
   * are 100 apart, and the spacers push or extend it as they would for real.
   */
  function layOutPage(scrollY: number, contentHeight: number) {
    const spacers = () => [...document.querySelectorAll<HTMLElement>('[aria-hidden="true"]')].filter((e) => e.tagName === 'DIV' && !e.className);
    const height = (e?: HTMLElement) => parseFloat(e?.style.height || '0');
    const at = { scrollY };
    const full = () => Math.max(800, contentHeight + height(spacers()[0]) + height(spacers()[1]));
    // A page that gets shorter than where it is scrolled to is pulled up at once (#1445).
    const page = {
      get scrollY() { return (at.scrollY = Math.min(at.scrollY, full() - 800)); },
      set scrollY(y) { at.scrollY = Math.min(full() - 800, Math.max(0, y)); },
    };
    jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this); });
    jest.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
    jest.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(full);
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.scrollY });
    window.scrollTo = ((to: ScrollToOptions) => { page.scrollY = to.top!; }) as never;
    window.scrollBy = ((to: ScrollToOptions) => { page.scrollY += to.top!; }) as never;
    (HTMLElement.prototype.getBoundingClientRect as jest.Mock).mockImplementation(function (this: HTMLElement) {
      const row = [...document.querySelectorAll('[data-chapter-row]')].indexOf(this.closest('[data-chapter-row]')!);
      return { top: 300 + height(spacers()[0]) + row * 100 - page.scrollY } as DOMRect;
    });
    return { page, space: () => spacers().map(height) };
  }
  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  });
  const top = (name: string) => screen.getByRole('button', { name }).getBoundingClientRect().top;

  it('scrolls the page where it can, and adds no space', async () => {
    await open(...['A', 'B', 'C', 'D'].map((id) => item(id)));
    const { page, space } = layOutPage(200, 2000);
    const before = top('Move B down');
    fireEvent.click(screen.getByRole('button', { name: 'Move B down' }), { detail: 1 });
    expect([top('Move B down'), page.scrollY, space()]).toEqual([before, 300, [0, 0]]);
    fireEvent.click(screen.getByRole('button', { name: 'Move B up' }), { detail: 1 });
    expect([top('Move B down'), page.scrollY, space()]).toEqual([before, 200, [0, 0]]);
  });

  it('makes room on a page too short to scroll, and takes it away out of sight', async () => {
    await open(item('A'), item('B'), item('C'));
    const { page, space } = layOutPage(0, 700);
    const down = top('Move A down');
    for (let press = 0; press < 3; press++) {
      fireEvent.click(screen.getByRole('button', { name: 'Move A down' }), { detail: 1 });
      expect(top('Move A down')).toBe(down);
    }
    expect(shown()).toEqual(['B', 'C', 'A']);
    // The 100 the page was short of the window, and the 200 A moved.
    expect([page.scrollY, space()]).toEqual([200, [0, 300]]);

    // Back up past where it started: the scrolling goes first, then space above.
    fireEvent.click(screen.getByRole('button', { name: 'Move A up' }), { detail: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Move C up' }), { detail: 1 });
    const c = top('Move C up');
    expect(space()[1]).toBeLessThan(300);

    window.scrollBy({ top: 60 });
    const scrolled = top('Move C up');
    fireEvent(window, new Event('scrollend'));
    expect(top('Move C up')).toBe(scrolled);
    expect(c - scrolled).toBeGreaterThanOrEqual(0);
  });

  it('opens space above for a chapter moved to the top', async () => {
    await open(item('A'), item('B'), item('C'));
    const { page, space } = layOutPage(0, 2000);
    const up = top('Move C up');
    for (let press = 0; press < 3; press++) fireEvent.click(screen.getByRole('button', { name: 'Move C up' }), { detail: 1 });
    expect([shown(), top('Move C up'), space()]).toEqual([['C', 'A', 'B'], up, [200, 0]]);

    window.scrollBy({ top: 150 });
    fireEvent(window, new Event('scrollend'));
    expect([top('Move C up'), space(), page.scrollY]).toEqual([up - 150, [50, 0], 0]);
  });

  it('stays where it is when the space closes at the very bottom (#1445)', async () => {
    await open(item('A'), item('B'), item('C'));
    const { page, space } = layOutPage(0, 2000);
    for (let press = 0; press < 2; press++) fireEvent.click(screen.getByRole('button', { name: 'Move C up' }), { detail: 1 });
    expect(space()).toEqual([200, 0]);
    window.scrollTo({ top: 1e6 });
    const there = top('Move C up');
    fireEvent(window, new Event('scrollend'));
    expect([top('Move C up'), space(), page.scrollY]).toEqual([there, [0, 0], 1200]);
  });

  it('leaves the page alone for the keyboard, which the focus already follows', async () => {
    await open(item('A'), item('B'));
    const { space } = layOutPage(0, 700);
    const scroll = jest.spyOn(Element.prototype, 'scrollIntoView');
    fireEvent.click(screen.getByRole('button', { name: 'Move A down' }), { detail: 0 });
    expect([space(), scroll.mock.calls]).toEqual([[0, 0], [[{ block: 'nearest', behavior: 'instant' }]]]);
  });
});

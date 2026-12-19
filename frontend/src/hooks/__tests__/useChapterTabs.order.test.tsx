/**
 * The chapter list follows the outline until the writer drags a chapter (#1425).
 *
 * Opening a chapter for the first time moved it to the bottom of the list, and
 * that order was saved. A saved order alone cannot say whether a drag or that
 * fault made it, so only one marked `custom_order` is kept.
 */
import { renderHook, waitFor, act } from '@testing-library/react';
import { useChapterTabs } from '../useChapterTabs';
import bookClient from '@/lib/api/bookClient';

jest.mock('@/lib/api/bookClient', () => ({
  __esModule: true,
  default: { getToc: jest.fn(), getChaptersMetadata: jest.fn(), getTabState: jest.fn(), saveTabState: jest.fn() },
}));

const BOOK = 'book-1425';
const toc = (...ids: string[]) => ({
  toc: { chapters: ids.map((id, i) => ({ id, title: id, level: 1, order: i + 1, subchapters: [] })) },
});
async function loaded() {
  const hook = renderHook(() => useChapterTabs(BOOK));
  await waitFor(() => expect(hook.result.current.state.is_loading).toBe(false));
  return hook;
}
const stored = () => JSON.parse(window.localStorage.getItem(`tabState_${BOOK}`)!);

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  (bookClient.getToc as jest.Mock).mockResolvedValue(toc('c1', 'c2', 'c3', 'c4'));
  (bookClient.getTabState as jest.Mock).mockResolvedValue(null);
  (bookClient.saveTabState as jest.Mock).mockResolvedValue({});
});

it('opening chapters leaves them where they are, before and after a reload', async () => {
  const first = await loaded();
  act(() => first.result.current.actions.setActiveChapter('c2'));
  act(() => first.result.current.actions.setActiveChapter('c3'));
  expect(first.result.current.state.tab_order).toEqual(['c1', 'c2', 'c3', 'c4']);

  await act(() => first.result.current.actions.saveTabState());
  first.unmount();
  expect((await loaded()).result.current.state.tab_order).toEqual(['c1', 'c2', 'c3', 'c4']);
});

it('puts a list saved in the wrong order back in the outline order', async () => {
  (bookClient.getTabState as jest.Mock).mockResolvedValue({
    tab_state: { active_chapter_id: 'c3', open_tab_ids: ['c1', 'c2', 'c3'], tab_order: ['c1', 'c4', 'c2', 'c3'] },
  });
  const { result } = await loaded();
  expect(result.current.state.tab_order).toEqual(['c1', 'c2', 'c3', 'c4']);
  expect(result.current.state.active_chapter_id).toBe('c3');
  expect(result.current.state.open_tab_ids).toEqual(['c1', 'c2', 'c3']);
});

it('keeps an order set by dragging, when chapters are opened and after a reload', async () => {
  const first = await loaded();
  await act(() => first.result.current.actions.reorderTabs(3, 0));
  act(() => first.result.current.actions.setActiveChapter('c2'));
  expect(first.result.current.state.tab_order).toEqual(['c4', 'c1', 'c2', 'c3']);

  await act(() => first.result.current.actions.saveTabState());
  expect(stored().custom_order).toBe(true);
  expect(bookClient.saveTabState).toHaveBeenLastCalledWith(BOOK, expect.objectContaining({ custom_order: true }));
  first.unmount();
  expect((await loaded()).result.current.state.tab_order).toEqual(['c4', 'c1', 'c2', 'c3']);
});

it('dropping a chapter where it was is not an order of the writer’s own', async () => {
  const { result } = await loaded();
  await act(() => result.current.actions.reorderTabs(1, 1));
  await act(() => result.current.actions.saveTabState());
  expect(stored().custom_order).toBe(false);
});

it('follows the outline when its chapters are moved or added to', async () => {
  const { result } = await loaded();
  (bookClient.getToc as jest.Mock).mockResolvedValue(toc('c3', 'c1', 'new', 'c2', 'c4'));
  await act(() => result.current.actions.refreshChapters());
  expect(result.current.state.tab_order).toEqual(['c3', 'c1', 'new', 'c2', 'c4']);
});

it('a closed chapter comes back to its place in the outline', async () => {
  const { result } = await loaded();
  act(() => result.current.actions.closeTab('c2'));
  expect(result.current.state.tab_order).toEqual(['c1', 'c3', 'c4']);
  act(() => result.current.actions.setActiveChapter('c2'));
  expect(result.current.state.tab_order).toEqual(['c1', 'c2', 'c3', 'c4']);
});

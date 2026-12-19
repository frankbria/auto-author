import { createEvent, fireEvent, screen, within } from '@testing-library/react';

/**
 * Dragging on the outline page, for jsdom, which has no layout and drops an
 * event's pointer position. Rows are 80px tall with a 20px gap below each.
 * Call `layOutRows` in `beforeEach`.
 */
const rows = () => [...document.querySelectorAll('[data-chapter-row]')];

export function layOutRows() {
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = rows().indexOf(this) * 100;
    return { top, bottom: top + 80, height: 80, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
}

const rowOf = (title: string) => screen.getByDisplayValue(title).closest<HTMLElement>('[data-chapter-row]')!;

const handleOf = (title: string) => within(rowOf(title)).getByTitle('Drag to reorder');

const at = (kind: 'dragOver' | 'drop', row: HTMLElement, clientY: number) => {
  const event = createEvent[kind](row);
  Object.defineProperty(event, 'clientY', { value: clientY });
  fireEvent(row, event);
};

const PLACES = { 'upper half': 10, 'lower half': 70, 'gap below': 90 };

/** The picture the browser was told to show while dragging. */
export const setDragImage = jest.fn();

export function dragOver(dragged: string, target: string, place: keyof typeof PLACES) {
  fireEvent.dragStart(handleOf(dragged), { dataTransfer: { setDragImage } });
  const row = rowOf(target);
  const y = rows().indexOf(row) * 100 + PLACES[place];
  at('dragOver', row, y);
  return { release: () => at('drop', row, y), cancel: () => fireEvent.dragEnd(handleOf(dragged)) };
}

export const dragTo = (...args: Parameters<typeof dragOver>) => dragOver(...args).release();

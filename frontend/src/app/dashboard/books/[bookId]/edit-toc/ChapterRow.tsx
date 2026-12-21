import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowDown01Icon, ArrowUp01Icon } from '@hugeicons/core-free-icons';
import { ChapterStatusIndicator } from '@/components/ui/ChapterStatusIndicator';
import type { Chapter, Landing } from './outlineTree';

/** The focus target after a move: pressing again moves it again. */
export const moveButtonId = (id: string, by: -1 | 1) => `move-${by < 0 ? 'up' : 'down'}-${id}`;

// 44px on a phone, where the buttons have a line of their own (#1434).
const ICON_BUTTON = 'flex h-11 w-11 shrink-0 items-center justify-center text-muted-foreground sm:h-auto sm:w-auto sm:p-1';

interface ChapterRowProps {
  chapter: Chapter;
  isFirst: boolean;
  isLast: boolean;
  isDragging: boolean;
  /** It has just moved, so it is outlined for a moment. */
  justMoved: boolean;
  /** The line showing where a dragged chapter will land, at that chapter's new depth. */
  line?: { place: Landing['place']; depth: number };
  needsTitle: boolean;
  autoFocusTitle: boolean;
  onChange: (field: 'title' | 'description', value: string) => void;
  /** `pressedAt`: how far down the screen the button was pressed, unless the keyboard pressed it. */
  onMove: (by: -1 | 1, pressedAt?: number) => void;
  onAddSubchapter: () => void;
  onDelete: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}

export function ChapterRow({
  chapter, isFirst, isLast, isDragging, justMoved, line, needsTitle, autoFocusTitle,
  onChange, onMove, onAddSubchapter, onDelete, onDragStart, onDragEnd,
}: ChapterRowProps) {
  const kind = chapter.depth === 0 ? 'chapter' : 'subchapter';
  const titleLabel = chapter.depth === 0 ? 'Chapter title' : 'Subchapter title';
  const name = chapter.title.trim() || `untitled ${kind}`;

  const moveButton = (by: -1 | 1) => {
    const atEnd = by < 0 ? isFirst : isLast;
    const way = by < 0 ? 'up' : 'down';
    return (
      <button
        id={moveButtonId(chapter.id, by)}
        type="button"
        onClick={(e) => {
          if (!atEnd) onMove(by, e.detail > 0 ? e.currentTarget.getBoundingClientRect().top : undefined);
        }}
        // Not `disabled`, which would drop the keyboard focus on reaching the end.
        aria-disabled={atEnd || undefined}
        aria-label={`Move ${name} ${way}`}
        title={`Move ${way}`}
        className={`${ICON_BUTTON} touch-manipulation ${atEnd ? 'cursor-not-allowed opacity-40' : 'hover:text-indigo-700 dark:hover:text-indigo-400'}`}
      >
        <HugeiconsIcon icon={by < 0 ? ArrowUp01Icon : ArrowDown01Icon} size={20} />
      </button>
    );
  };

  return (
    <div
      // scroll-mt clears the sticky header when a moved row is scrolled into view.
      className="relative mb-3 scroll-mt-24"
      style={{ marginLeft: `${chapter.depth * 20}px` }}
      data-chapter-row={chapter.id}
    >
      {line && (
        <div
          data-testid="drop-line"
          data-place={line.place}
          aria-hidden="true"
          className={`pointer-events-none absolute right-0 z-10 h-1 rounded-full bg-indigo-600 dark:bg-indigo-400 ${
            line.place === 'before' ? '-top-2' : '-bottom-2'
          }`}
          style={{ left: `${(line.depth - chapter.depth) * 20}px` }}
        />
      )}
      <div
        data-just-moved={justMoved || undefined}
        className={`border border-border rounded-lg ring-indigo-600 transition duration-200 motion-reduce:transition-none dark:ring-indigo-400 ${
          isDragging ? 'opacity-50' : ''
        } ${justMoved ? 'ring-3' : ''}`}
      >
        <div className="bg-muted p-3 rounded-t-lg flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2 sm:flex-1">
            <input
              id={`title-${chapter.id}`}
              type="text"
              aria-label={titleLabel}
              placeholder={titleLabel}
              autoFocus={autoFocusTitle}
              aria-invalid={needsTitle || undefined}
              aria-describedby={needsTitle ? `title-error-${chapter.id}` : undefined}
              value={chapter.title}
              onChange={(e) => onChange('title', e.target.value)}
              className="bg-muted border-none focus:ring-1 focus:ring-indigo-500 outline-hidden text-foreground font-medium min-w-0 flex-1"
            />
            {chapter.status && (
              <span className="hidden shrink-0 sm:inline-flex">
                <ChapterStatusIndicator status={chapter.status} size="sm" showLabel />
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center sm:gap-2">
            {moveButton(-1)}
            {moveButton(1)}
            {chapter.depth === 0 && (
              <button
                type="button"
                onClick={onAddSubchapter}
                className={`${ICON_BUTTON} hover:text-indigo-700 dark:hover:text-indigo-400`}
                title="Add Subchapter"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M5 3a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2V5a2 2 0 00-2-2H5zM5 11a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2v-2a2 2 0 00-2-2H5z" />
                  <path d="M11 5a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V5zM14 11a1 1 0 011 1v1h1a1 1 0 110 2h-1v1a1 1 0 11-2 0v-1h-1a1 1 0 110-2h1v-1a1 1 0 011-1z" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={onDelete}
              className={`${ICON_BUTTON} ml-auto hover:text-red-700 sm:ml-0 dark:hover:text-red-400`}
              title="Delete Chapter"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
            </button>
            {/* For the mouse only: not a button, which the keyboard would stop at for nothing.
                Only this is draggable: a draggable row takes over selecting text in its fields (#1439). */}
            <span
              className="hidden cursor-move p-1 text-muted-foreground sm:block"
              title="Drag to reorder"
              draggable
              onDragStart={(e) => {
                const row = e.currentTarget.closest('[data-chapter-row]')!;
                const { left, top } = row.getBoundingClientRect();
                e.dataTransfer.setDragImage(row, e.clientX - left, e.clientY - top);
                onDragStart();
              }}
              onDragEnd={onDragEnd}
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M5 4a1 1 0 012 0v7.268a2 2 0 000 3.464V16a1 1 0 11-2 0v-1.268a2 2 0 000-3.464V4zM11 4a1 1 0 112 0v1.268a2 2 0 000 3.464V16a1 1 0 11-2 0V8.732a2 2 0 000-3.464V4z" />
              </svg>
            </span>
          </div>
        </div>
        {needsTitle && (
          <p id={`title-error-${chapter.id}`} className="bg-muted px-3 pb-3 text-sm text-red-700 dark:text-red-400">
            This {kind} needs a title. Add one, or delete the {kind}.
          </p>
        )}
        <div className="p-3 bg-card rounded-b-lg">
          <textarea
            value={chapter.description || ''}
            onChange={(e) => onChange('description', e.target.value)}
            placeholder="Chapter description (optional)"
            className="w-full bg-card border border-border rounded-md py-2 px-3 text-muted-foreground text-sm"
            rows={2}
          ></textarea>
        </div>
      </div>
    </div>
  );
}

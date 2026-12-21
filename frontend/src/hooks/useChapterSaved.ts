import { useEffect } from 'react';
import type { ChapterTabMetadata } from '@/types/chapter-tabs';

/** What a save changed about a chapter, as the server counted it. */
export type SavedChapterStats = Partial<
  Pick<ChapterTabMetadata, 'word_count' | 'estimated_reading_time' | 'status' | 'last_modified'>
>;

const EVENT = 'chapterSaved';
type Detail = { bookId: string; chapterId: string; stats: SavedChapterStats };

/**
 * Tells the page a chapter was saved (#1409). An event, like `tocUpdated`: a
 * chapter's last save can land after its editor has gone.
 */
export function announceChapterSaved(bookId: string, chapterId: string, stats: SavedChapterStats) {
  window.dispatchEvent(new CustomEvent<Detail>(EVENT, { detail: { bookId, chapterId, stats } }));
}

/** Calls `onSaved` after each save of one of `bookId`'s chapters. It must be stable. */
export function useChapterSaved(
  bookId: string,
  onSaved: (chapterId: string, stats: SavedChapterStats) => void
) {
  useEffect(() => {
    const listen = (event: Event) => {
      const { detail } = event as CustomEvent<Detail>;
      if (detail.bookId === bookId) onSaved(detail.chapterId, detail.stats);
    };
    window.addEventListener(EVENT, listen);
    return () => window.removeEventListener(EVENT, listen);
  }, [bookId, onSaved]);
}

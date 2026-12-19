import { ChapterStatus } from '@/types/chapter-tabs';

/**
 * The outline as the Edit TOC page holds it: chapters, and subchapters in them.
 *
 * Two levels are all the app supports. The chapter list does not show a deeper
 * chapter and its text cannot be saved, so anything deeper becomes a subchapter
 * of the same chapter, in the same order. Its id, and so its writing, is kept.
 */
export type Chapter = {
  id: string;
  title: string;
  description?: string;
  parent?: string;
  children: Chapter[];
  depth: number;
  status?: ChapterStatus;
  word_count?: number;
  estimated_reading_time?: number;
};

type StoredChapter = Partial<Omit<Chapter, 'children' | 'depth' | 'parent'>> & { id: string; subchapters?: unknown };

/** A stored chapter's subchapters at every depth. AI JSON is stored as it came, so the list may hold anything. */
export function storedSubchapters(subchapters: unknown, parent: string): Chapter[] {
  if (!Array.isArray(subchapters)) return [];
  return subchapters
    .filter((s): s is StoredChapter => !!s && typeof s === 'object')
    .flatMap((s) => [
      {
        id: s.id,
        title: s.title || '',
        description: s.description || '',
        parent,
        depth: 1,
        children: [],
        status: s.status || ChapterStatus.DRAFT,
        word_count: s.word_count || 0,
        estimated_reading_time: s.estimated_reading_time || 0,
      },
      ...storedSubchapters(s.subchapters, parent),
    ]);
}

const insertAt = (list: Chapter[], at: number, ...items: Chapter[]) => [...list.slice(0, at), ...items, ...list.slice(at)];

/** Moves a chapter or subchapter to just before another, at that one's level. */
export function moveChapter(toc: Chapter[], draggedId: string, targetId: string): Chapter[] {
  const dragged = toc.flatMap((c) => [c, ...c.children]).find((c) => c.id === draggedId);
  if (!dragged) return toc;

  const rest = toc
    .filter((c) => c.id !== draggedId)
    .map((c) => ({ ...c, children: c.children.filter((s) => s.id !== draggedId) }));
  const asChapter: Chapter = { ...dragged, depth: 0, parent: undefined };

  const at = rest.findIndex((c) => c.id === targetId);
  if (at >= 0) return insertAt(rest, at, asChapter);

  const parent = rest.find((c) => c.children.some((s) => s.id === targetId));
  // Dropped on its own subchapter, which left with it.
  if (!parent) return [...rest, asChapter];

  const asSubchapters = [dragged, ...dragged.children].map((c) => ({ ...c, depth: 1, parent: parent.id, children: [] }));
  const before = parent.children.findIndex((s) => s.id === targetId);
  return rest.map((c) => (c === parent ? { ...c, children: insertAt(c.children, before, ...asSubchapters) } : c));
}

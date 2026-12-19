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

/** The stored outline, as this page holds it. */
export const convertTocDataToChapters = (tocData: {
  chapters: Array<{
    id: string;
    title: string;
    description: string;
    level: number;
    order: number;
    subchapters: Array<{
      id: string;
      title: string;
      description: string;
      level: number;
      order: number;
    }>;
  }>;
  total_chapters: number;
  estimated_pages: number;
  structure_notes: string;
}): Chapter[] => {
  const chapters: Chapter[] = [];

  if (!tocData || !tocData.chapters) {
    return chapters;
  }

  tocData.chapters.forEach((apiChapter) => {
    const chapter: Chapter = {
      id: apiChapter.id,
      title: apiChapter.title || '',
      description: apiChapter.description || '',
      depth: 0, // Top-level chapters have depth 0
      children: storedSubchapters(apiChapter.subchapters, apiChapter.id),
      status: (apiChapter as { status?: ChapterStatus }).status || ChapterStatus.DRAFT,
      word_count: (apiChapter as { word_count?: number }).word_count || 0,
      estimated_reading_time: (apiChapter as { estimated_reading_time?: number }).estimated_reading_time || 0
    };

    chapters.push(chapter);
  });

  return chapters;
};

/** This page's outline, as it is stored. */
export const convertChaptersToTocData = (chapters: Chapter[]) => {
  const apiChapters: Array<{
    id: string;
    title: string;
    description: string;
    level: number;
    order: number;
    subchapters: Array<{
      id: string;
      title: string;
      description: string;
      level: number;
      order: number;
    }>;
  }> = [];

  chapters.forEach((chapter, index) => {
    if (chapter.depth === 0) { // Only process top-level chapters
      const apiChapter = {
        id: chapter.id,
        title: chapter.title,
        description: chapter.description || '',
        level: 1, // API uses level 1 for chapters
        order: index + 1,
        subchapters: [] as Array<{
          id: string;
          title: string;
          description: string;
          level: number;
          order: number;
        }>
      };

      // Convert children to subchapters
      chapter.children.forEach((child, childIndex) => {
        const apiSubchapter = {
          id: child.id,
          title: child.title,
          description: child.description || '',
          level: 2, // API uses level 2 for subchapters
          order: childIndex + 1
        };
        apiChapter.subchapters.push(apiSubchapter);
      });

      apiChapters.push(apiChapter);
    }
  });

  return {
    chapters: apiChapters,
    total_chapters: apiChapters.length,
    estimated_pages: apiChapters.length * 15, // Rough estimate
    structure_notes: 'Updated via TOC editor'
  };
};

const insertAt = (list: Chapter[], at: number, ...items: Chapter[]) => [...list.slice(0, at), ...items, ...list.slice(at)];

/** Where a dragged chapter lands: just before or just after another, at that one's level. */
export type Landing = { targetId: string; place: 'before' | 'after' };

/** Whether `id` is the chapter itself or one of its subchapters, which move with it. */
const movesWith = (chapter: Chapter, id: string) => [chapter, ...chapter.children].some((c) => c.id === id);

const find = (toc: Chapter[], id: string) => toc.flatMap((c) => [c, ...c.children]).find((c) => c.id === id);

/** Moves a chapter or subchapter. After a chapter means after its subchapters too. */
export function moveChapter(toc: Chapter[], draggedId: string, { targetId, place }: Landing): Chapter[] {
  const dragged = find(toc, draggedId);
  if (!dragged || movesWith(dragged, targetId)) return toc;

  const rest = toc
    .filter((c) => c.id !== draggedId)
    .map((c) => ({ ...c, children: c.children.filter((s) => s.id !== draggedId) }));
  const after = place === 'after' ? 1 : 0;

  const at = rest.findIndex((c) => c.id === targetId);
  if (at >= 0) return insertAt(rest, at + after, { ...dragged, depth: 0, parent: undefined });

  const parent = rest.find((c) => c.children.some((s) => s.id === targetId));
  if (!parent) return toc;
  const asSubchapters = [dragged, ...dragged.children].map((c) => ({ ...c, depth: 1, parent: parent.id, children: [] }));
  const sibling = parent.children.findIndex((s) => s.id === targetId);
  return rest.map((c) => (c === parent ? { ...c, children: insertAt(c.children, sibling + after, ...asSubchapters) } : c));
}

/** The chapters a chapter is ordered among: all of them, or its parent's subchapters. */
export const siblingsOf = (toc: Chapter[], id: string): Chapter[] =>
  toc.some((c) => c.id === id) ? toc : (toc.find((c) => c.children.some((s) => s.id === id))?.children ?? []);

/** Swaps a chapter with the one above (-1) or below (1) it, within its level. */
export function stepChapter(toc: Chapter[], id: string, by: -1 | 1): Chapter[] {
  const siblings = siblingsOf(toc, id);
  const other = siblings[siblings.findIndex((c) => c.id === id) + by];
  return other ? moveChapter(toc, id, { targetId: other.id, place: by < 0 ? 'before' : 'after' }) : toc;
}

/** Says where a chapter is now, for a screen reader. */
export function placeOf(toc: Chapter[], id: string): string {
  const siblings = siblingsOf(toc, id);
  const at = siblings.findIndex((c) => c.id === id);
  if (at < 0) return '';
  const kind = siblings === toc ? 'chapter' : 'subchapter';
  return `${siblings[at].title.trim() || 'Untitled'}, ${kind} ${at + 1} of ${siblings.length}`;
}

/**
 * Where a drop at this height lands. `rows` are the rows on screen, in order.
 * The gap above a row belongs to it, and below them all is the end of the book.
 * Null where the chapter would stay: over itself or its own subchapters.
 */
export function landingAt(toc: Chapter[], draggedId: string, rows: { id: string; top: number; bottom: number }[], y: number): Landing | null {
  const row = rows.find((r) => y < r.bottom);
  const landing: Landing | null = row
    ? { targetId: row.id, place: y < (row.top + row.bottom) / 2 ? 'before' : 'after' }
    : toc.length > 0 ? { targetId: toc[toc.length - 1].id, place: 'after' } : null;
  const dragged = find(toc, draggedId);
  return landing && dragged && !movesWith(dragged, landing.targetId) ? landing : null;
}

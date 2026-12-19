/* eslint-disable react/no-unescaped-entities */
'use client';

import { logger } from '@/lib/logger';

import { useState, useEffect, useLayoutEffect, useRef, use } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/lib/auth-client';
import { chapterSavesSettled } from '@/components/chapters/chapterContentSave';
import bookClient from '@/lib/api/bookClient';
import { triggerTocUpdateEvent } from '@/hooks/useTocSync';
import { ChapterStatus } from '@/types/chapter-tabs';
import { ConfirmChapterDelete, RemovedOnSave, whatDeletingLoses, type PendingDelete } from './ConfirmChapterDelete';
import { ChapterRow, moveButtonId } from './ChapterRow';
import { useHeldPosition } from './useHeldPosition';
import {
  convertChaptersToTocData, convertTocDataToChapters, landingAt, moveChapter, placeOf, siblingsOf, stepChapter,
  type Chapter, type Landing,
} from './outlineTree';

export default function EditTOCPage({ params }: { params: Promise<{ bookId: string }> }) {
  const router = useRouter();
  const { bookId } = use(params);
  const { data: session } = useSession();
  const [toc, setToc] = useState<Chapter[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  // TOC version read from GET /toc, sent back as expected_version so a save over
  // someone else's change is a 409 instead of a silent overwrite (#750).
  const [tocVersion, setTocVersion] = useState<number | undefined>(undefined);
  const [conflict, setConflict] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [draggedItem, setDraggedItem] = useState<string | null>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // The last chapter moved, said aloud; `focus` is the button that moved it (#1434),
  // and `pressedAt` where on the screen it was pressed (#1439).
  const [moved, setMoved] = useState<{ id: string; focus?: string; pressedAt?: number } | null>(null);
  const [outlinedId, setOutlinedId] = useState<string | null>(null);
  const { top: spaceAbove, bottom: spaceBelow, hold } = useHeldPosition();
  // The chapters as stored, id -> title: deleting one of them deletes its answers on save (#906).
  const [storedChapters, setStoredChapters] = useState<Map<string, string>>(new Map());
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // The item just added, whose title takes the cursor, and the ones a save found without a title (#1428).
  const [addedId, setAddedId] = useState<string | null>(null);
  const [untitled, setUntitled] = useState<Set<string>>(new Set());
  // Fetch the TOC on mount and on Reload
  useEffect(() => {
    const fetchTOC = async () => {
      try {
        // Text still being saved from the editor changes the version read here (#1440).
        await chapterSavesSettled(bookId);
        const response = await bookClient.getToc(bookId);

        if (response.toc) {
          // Convert API format (TocData) to local format (Chapter[])
          const chapters = convertTocDataToChapters(response.toc);
          setToc(chapters);
          const flat = chapters.flatMap((c) => [c, ...c.children]);
          setStoredChapters(new Map(flat.map((c) => [c.id, c.title])));
        } else {
          // No TOC exists yet - start with empty state
          setToc([]);
          setStoredChapters(new Map());
        }
        // Sent back on every save, the first included: a book with no TOC yet is
        // version 1 on both sides, so two first saves cannot both land (#871).
        setTocVersion(response.version);
        setError('');
        setConflict(false);
      } catch (err) {
        console.error('Error fetching TOC:', err);
        setError('Failed to load the table of contents. Please try again.');
      } finally {
        setIsLoading(false);
      }
      };

    fetchTOC();
  }, [bookId, session, reloadKey]);

  const reloadTOC = () => {
    setIsLoading(true);
    setReloadKey((k) => k + 1);
  };

  const addNewChapter = () => {
    const newId = crypto.randomUUID();    const newChapter: Chapter = {
      id: newId,
      title: '',
      description: '',
      depth: 0,
      children: [],
      status: ChapterStatus.DRAFT,
      word_count: 0,
      estimated_reading_time: 0
    };

    setToc([...toc, newChapter]);
    setAddedId(newId);
  };

  const addSubchapter = (parentId: string) => {
    const updatedToc = [...toc];

    // Find the parent chapter
    const findAndAddSubchapter = (chapters: Chapter[]) => {
      for (let i = 0; i < chapters.length; i++) {
        if (chapters[i].id === parentId) {
          const newId = crypto.randomUUID();          const newSubchapter: Chapter = {
            id: newId,
            title: '',
            parent: parentId,
            depth: chapters[i].depth + 1,
            children: [],
            status: ChapterStatus.DRAFT,
            word_count: 0,
            estimated_reading_time: 0
          };

          chapters[i].children.push(newSubchapter);
          setAddedId(newId);
          return true;
        }

        if (chapters[i].children.length > 0) {
          if (findAndAddSubchapter(chapters[i].children)) {
            return true;
          }
        }
      }

      return false;
    };

    findAndAddSubchapter(updatedToc);
    setToc(updatedToc);
  };

  const updateChapter = (id: string, field: 'title' | 'description', value: string) => {
    const updatedToc = [...toc];

    const findAndUpdateChapter = (chapters: Chapter[]) => {
      for (let i = 0; i < chapters.length; i++) {
        if (chapters[i].id === id) {
          chapters[i][field] = value;
          return true;
        }

        if (chapters[i].children.length > 0) {
          if (findAndUpdateChapter(chapters[i].children)) {
            return true;
          }
        }
      }

      return false;
    };

    findAndUpdateChapter(updatedToc);
    setToc(updatedToc);
  };

  // From the latest tree: a delete can land after an await (#906), and edits
  // made meanwhile must survive it.
  const deleteChapter = (id: string) => {
    const without = (chapters: Chapter[]): Chapter[] =>
      chapters.filter((c) => c.id !== id).map((c) => ({ ...c, children: without(c.children) }));
    setToc((current) => without(current));
  };
  // Ask first when the chapter holds writing or answers (#906).
  const requestDelete = async (chapter: Chapter) => {
    const loss = await whatDeletingLoses(bookId, chapter, new Set(storedChapters.keys()));
    if (loss.words === 0 && loss.answers === 0) deleteChapter(chapter.id);
    else {
      setPendingDelete(loss);
      setDeleteOpen(true);
    }
  };

  // Read from the rows on the page, so the gaps between them count and moving
  // over a field inside a row changes nothing (#1434).
  const landingUnder = (e: React.DragEvent): Landing | null => {
    if (!draggedItem) return null;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-chapter-row]') ?? [])].map((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return { id: row.dataset.chapterRow!, top, bottom };
    });
    return landingAt(toc, draggedItem, rows, e.clientY);
  };

  const endDrag = () => {
    setDraggedItem(null);
    setLanding(null);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!draggedItem) return;
    e.preventDefault();
    const next = landingUnder(e);
    // This fires many times a second.
    if (next?.targetId !== landing?.targetId || next?.place !== landing?.place) setLanding(next);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    // By position: not every browser says which element was entered instead.
    const list = e.currentTarget.getBoundingClientRect();
    const inside = e.clientX > list.left && e.clientX < list.right && e.clientY > list.top && e.clientY < list.bottom;
    if (!inside) setLanding(null);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!draggedItem) return;
    e.preventDefault();
    const to = landingUnder(e);
    if (to) {
      setToc(moveChapter(toc, draggedItem, to));
      setMoved({ id: draggedItem });
      setOutlinedId(draggedItem);
    }
    endDrag();
  };

  const move = (id: string, by: -1 | 1, pressedAt?: number) => {
    setToc(stepChapter(toc, id, by));
    setMoved({ id, focus: moveButtonId(id, by), pressedAt });
    setOutlinedId(id);
  };

  // Before the browser paints, so the moved row is never seen anywhere else.
  useLayoutEffect(() => {
    const button = moved?.focus ? document.getElementById(moved.focus) : null;
    if (!button) return;
    // Reordering the page can drop the focus from the button just pressed.
    button.focus({ preventScroll: true });
    if (moved?.pressedAt !== undefined) hold(button, moved.pressedAt);
    // At once, not the page's smooth scrolling, so pressing again quickly keeps up.
    else button.closest('[data-chapter-row]')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [moved, hold]);

  useEffect(() => {
    if (!moved) return;
    const timer = setTimeout(() => setOutlinedId(null), 1500);
    return () => clearTimeout(timer);
  }, [moved]);

  // Helper function to flatten TOC for easier reordering calculations
  const flattenTocForReordering = (chapters: Chapter[]): Chapter[] => {
    const flattened: Chapter[] = [];

    const flatten = (items: Chapter[]) => {
      items.forEach(item => {
        flattened.push(item);
        if (item.children.length > 0) {
          flatten(item.children);
        }
      });
    };

    flatten(chapters);
    return flattened;
  };

  const handleSaveTOC = async () => {
    const missing = flattenTocForReordering(toc).filter((c) => !c.title.trim());
    setUntitled(new Set(missing.map((c) => c.id)));
    if (missing.length > 0) {
      document.getElementById(`title-${missing[0].id}`)?.focus();
      return;
    }
    setIsLoading(true);
    setError('');

    try {

      // Convert local Chapter format to API TocData format
      const tocData = convertChaptersToTocData(toc);
      logger.debug('TOC to save:', tocData);

      // Save TOC using the real API
      await bookClient.updateToc(
        bookId,
        tocVersion === undefined ? tocData : { ...tocData, expected_version: tocVersion }
      );

      // Trigger TOC synchronization event for chapter tabs
      triggerTocUpdateEvent(bookId);

      // Navigate to the book page with tabs
      router.push(`/dashboard/books/${bookId}`);
    } catch (err) {
      console.error('Error saving TOC:', err);
      if ((err as { statusCode?: number }).statusCode === 409) {
        setConflict(true);
        setError('This table of contents changed elsewhere since you opened it. Reload to see the latest version; your unsaved edits here will be discarded.');
      } else if ((err as { statusCode?: number }).statusCode === 413 && (err as Error).message) {
        // The server says what the limit is (#1038).
        setConflict(false);
        setError((err as Error).message);
      } else if ((err as { statusCode?: number }).statusCode === 400 && /must be unique/.test((err as Error).message ?? '')) {
        // A book stored before #754 can hold two chapters with one id; start-up repairs them (#885).
        setConflict(false);
        setError('Two chapters share an id, so this table of contents could not be saved. Reload the page to get the repaired chapters, then make your changes again.');
      } else {
        setConflict(false);
        setError('Failed to save the table of contents. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };
  // After a chapter means after its subchapters, so the line goes below the last of them.
  const target = landing && toc.flatMap((c) => [c, ...c.children]).find((c) => c.id === landing.targetId);
  const lineRowId = landing?.place === 'after' ? (target?.children.at(-1)?.id ?? target?.id) : target?.id;

  const renderChapterItem = (chapter: Chapter) => {
    const siblings = siblingsOf(toc, chapter.id);
    return (
      <ChapterRow
        key={chapter.id}
        chapter={chapter}
        isFirst={siblings[0] === chapter}
        isLast={siblings.at(-1) === chapter}
        isDragging={draggedItem === chapter.id}
        justMoved={outlinedId === chapter.id}
        line={landing && target && lineRowId === chapter.id ? { place: landing.place, depth: target.depth } : undefined}
        needsTitle={untitled.has(chapter.id) && !chapter.title.trim()}
        autoFocusTitle={chapter.id === addedId}
        onChange={(field, value) => updateChapter(chapter.id, field, value)}
        onMove={(by, pressedAt) => move(chapter.id, by, pressedAt)}
        onAddSubchapter={() => addSubchapter(chapter.id)}
        onDelete={() => void requestDelete(chapter)}
        onDragStart={() => setDraggedItem(chapter.id)}
        onDragEnd={endDrag}
      />
    );
  };

  if (isLoading && toc.length === 0) {
    return (
      <div className="container mx-auto flex-1 p-6 flex items-center justify-center">
        <div className="flex flex-col items-center space-y-4">
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-indigo-500"></div>
          <p className="text-muted-foreground">Loading table of contents...</p>
        </div>
      </div>
    );
  }

  return (
    // Scroll anchoring off: it would move the page a second time after a move.
    <div className="[overflow-anchor:none]">
    <div ref={spaceAbove} aria-hidden="true" />
    <div className="container mx-auto px-4 py-8 max-w-4xl">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-foreground mb-3">Edit Table of Contents</h1>
        <p className="text-muted-foreground">
          Customize your book's structure by editing, adding, or rearranging chapters and subchapters.
        </p>
      </div>

      {error && (
        <div className="p-4 mb-6 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400">
          {error}
          {conflict && (
            <button
              onClick={reloadTOC}
              className="ml-3 px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-md"
            >
              Reload
            </button>
          )}
        </div>
      )}

      <div className="mb-6 flex justify-end">
        <button
          onClick={addNewChapter}
          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md flex items-center"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 mr-2" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
          </svg>
          Add Chapter
        </button>
      </div>

      <p role="status" className="sr-only">{moved ? placeOf(toc, moved.id) : ''}</p>

      <div
        ref={listRef}
        className="bg-muted border border-border rounded-lg p-3 sm:p-6"
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="space-y-3">
          {toc.map(chapter => (
            <div key={chapter.id}>
              {renderChapterItem(chapter)}
              {chapter.children.map(subchapter => (
                renderChapterItem(subchapter)
              ))}
            </div>
          ))}
        </div>

        {toc.length === 0 && (
          <div className="text-center py-10">
            <p className="text-muted-foreground mb-4">No chapters yet. Add your first chapter to get started.</p>
            <button
              onClick={addNewChapter}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md"
            >
              Add First Chapter
            </button>
          </div>
        )}
      </div>

      <ConfirmChapterDelete
        pending={pendingDelete}
        open={deleteOpen}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => {
          if (pendingDelete) deleteChapter(pendingDelete.chapter.id);
          setDeleteOpen(false);
        }}
      />

      <div className="mt-8 text-right">
        <RemovedOnSave stored={storedChapters} toc={toc} />
      </div>

      <div className="mt-4 flex justify-between">
        <button
          onClick={() => router.back()}
          className="px-4 py-2 bg-secondary hover:bg-secondary/80 text-secondary-foreground rounded-md"
        >
          Back
        </button>
        {/* Disabled for two different reasons (#684). While saving, the label is
            the only signal the action is running, so it keeps full opacity —
            6.29:1 rather than 2.29:1. While merely unavailable (an empty TOC)
            the greyed affordance is correct and WCAG 1.4.3 exempts it. */}
        <button
          onClick={handleSaveTOC}
          disabled={isLoading || toc.length === 0}
          aria-busy={isLoading || undefined}
          className={`px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md ${
            isLoading ? 'disabled:opacity-100 cursor-progress' : 'disabled:opacity-50'
          }`}
        >
          {isLoading ? 'Saving...' : 'Save & Continue'}
        </button>
      </div>

      <div className="mt-8 bg-muted/50 border border-border rounded-lg p-4">
        <h3 className="text-muted-foreground font-medium mb-2">Table of Contents Tips:</h3>
        <ul className="text-muted-foreground text-sm list-disc list-inside space-y-1">
          <li>Move chapters with the arrow buttons, or drag them with a mouse</li>
          <li>Add subchapters to create a nested structure</li>
          <li>Keep chapter titles clear and descriptive</li>
          <li>Include optional descriptions to guide your writing later</li>
          <li>You can always come back to edit your TOC later</li>
        </ul>
      </div>
    </div>
    <div ref={spaceBelow} aria-hidden="true" />
    </div>
  );
}

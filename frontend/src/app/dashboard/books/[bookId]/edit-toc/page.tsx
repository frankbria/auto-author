/* eslint-disable react/no-unescaped-entities */
'use client';

import { logger } from '@/lib/logger';

import { useState, useEffect, use } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/lib/auth-client';
import bookClient from '@/lib/api/bookClient';
import { triggerTocUpdateEvent } from '@/hooks/useTocSync';
import { ChapterStatusIndicator } from '@/components/ui/ChapterStatusIndicator';
import { ChapterStatus } from '@/types/chapter-tabs';
import { ConfirmChapterDelete, RemovedOnSave, whatDeletingLoses, type PendingDelete } from './ConfirmChapterDelete';

type Chapter = {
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

// Helper functions to convert between API format and local format
const convertTocDataToChapters = (tocData: {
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

  tocData.chapters.forEach((apiChapter) => {    const chapter: Chapter = {
      id: apiChapter.id,
      title: apiChapter.title,
      description: apiChapter.description || '',
      depth: 0, // Top-level chapters have depth 0
      children: [],
      status: (apiChapter as { status?: ChapterStatus }).status || ChapterStatus.DRAFT,
      word_count: (apiChapter as { word_count?: number }).word_count || 0,
      estimated_reading_time: (apiChapter as { estimated_reading_time?: number }).estimated_reading_time || 0
    };

    // Convert subchapters to children
    if (apiChapter.subchapters && apiChapter.subchapters.length > 0) {
      apiChapter.subchapters.forEach((apiSubchapter) => {        const subchapter: Chapter = {
          id: apiSubchapter.id,
          title: apiSubchapter.title,
          description: apiSubchapter.description || '',
          parent: apiChapter.id,
          depth: 1, // Subchapters have depth 1
          children: [],
          status: (apiSubchapter as { status?: ChapterStatus }).status || ChapterStatus.DRAFT,
          word_count: (apiSubchapter as { word_count?: number }).word_count || 0,
          estimated_reading_time: (apiSubchapter as { estimated_reading_time?: number }).estimated_reading_time || 0
        };
        chapter.children.push(subchapter);
      });
    }

    chapters.push(chapter);
  });

  return chapters;
};

const convertChaptersToTocData = (chapters: Chapter[]) => {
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
  const [dragOverItem, setDragOverItem] = useState<string | null>(null);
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
        // Fetch TOC from the backend API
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

    const handleDragStart = (id: string) => {
    setDraggedItem(id);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDragEnter = (id: string) => {
    setDragOverItem(id);
  };

  const handleDragLeave = () => {
    setDragOverItem(null);
  };

  const handleDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();

    if (!draggedItem || draggedItem === targetId) {
      setDraggedItem(null);
      setDragOverItem(null);
      return;
    }

    // Find the dragged item and target item
    const flattenedToc = flattenTocForReordering(toc);
    const draggedIndex = flattenedToc.findIndex(item => item.id === draggedItem);
    const targetIndex = flattenedToc.findIndex(item => item.id === targetId);

    if (draggedIndex === -1 || targetIndex === -1) {
      setDraggedItem(null);
      setDragOverItem(null);
      return;
    }

    // Reorder the chapters
    const reorderedToc = reorderChapters(toc, draggedItem, targetId);
    setToc(reorderedToc);

    setDraggedItem(null);
    setDragOverItem(null);
  };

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
  };  // Helper function to reorder chapters in the TOC structure
  const reorderChapters = (originalToc: Chapter[], draggedId: string, targetId: string): Chapter[] => {
    // Create a deep copy
    let newToc = JSON.parse(JSON.stringify(originalToc)) as Chapter[];

    // Find and remove the dragged item
    let draggedChapter: Chapter | null = null;

    const removeDraggedItem = (chapters: Chapter[]): Chapter[] => {
      return chapters.filter(chapter => {
        if (chapter.id === draggedId) {
          draggedChapter = { ...chapter };
          return false;
        }
        chapter.children = removeDraggedItem(chapter.children);
        return true;
      });
    };

    newToc = removeDraggedItem(newToc);

    if (!draggedChapter) return originalToc;

    // Find target and determine insertion logic
    const insertDraggedItem = (chapters: Chapter[], parent: Chapter | null = null): boolean => {
      for (let i = 0; i < chapters.length; i++) {
        if (chapters[i].id === targetId) {
          // Determine the appropriate depth for the dragged item
          const newDepth = parent ? parent.depth + 1 : 0;
            // Update the dragged chapter's depth and parent relationship
          const updatedChapter = draggedChapter as Chapter;
          updatedChapter.depth = newDepth;
          updatedChapter.parent = parent?.id;

          // Recursively update children depths
          const updateChildrenDepth = (chapter: Chapter, baseDepth: number) => {
            chapter.depth = baseDepth;
            chapter.children.forEach(child => updateChildrenDepth(child, baseDepth + 1));
          };

          updateChildrenDepth(updatedChapter, newDepth);

          // Insert before the target
          chapters.splice(i, 0, updatedChapter);
          return true;
        }

        if (chapters[i].children.length > 0) {
          if (insertDraggedItem(chapters[i].children, chapters[i])) {
            return true;
          }
        }
      }
      return false;
    };    if (!insertDraggedItem(newToc)) {
      // If target not found, add at the end of top level
      if (draggedChapter) {
        const updatedChapter = draggedChapter as Chapter;
        updatedChapter.depth = 0;
        delete updatedChapter.parent;

        // Update children depths
        const updateChildrenDepth = (chapter: Chapter, baseDepth: number) => {
          chapter.depth = baseDepth;
          chapter.children.forEach(child => updateChildrenDepth(child, baseDepth + 1));
        };

        updateChildrenDepth(updatedChapter, 0);
        newToc.push(updatedChapter);
      }
    }

    return newToc;
  };  const handleSaveTOC = async () => {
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
    const renderChapterItem = (chapter: Chapter) => {
    const isDragging = draggedItem === chapter.id;
    const isDragOver = dragOverItem === chapter.id;
    const kind = chapter.depth === 0 ? 'chapter' : 'subchapter';
    const titleLabel = chapter.depth === 0 ? 'Chapter title' : 'Subchapter title';
    const needsTitle = untitled.has(chapter.id) && !chapter.title.trim();

    return (
      <div
        key={chapter.id}
        className={`border border-border rounded-lg mb-3 transition-all duration-200 ${
          isDragging ? 'opacity-50 transform scale-95' : ''
        } ${
          isDragOver ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20' : ''
        }`}
        style={{ marginLeft: `${chapter.depth * 20}px` }}
        data-chapter-row
        draggable
        onDragStart={() => handleDragStart(chapter.id)}
        onDragOver={handleDragOver}
        onDragEnter={() => handleDragEnter(chapter.id)}
        onDragLeave={handleDragLeave}
        onDrop={(e) => handleDrop(e, chapter.id)}
      >
        <div className="bg-muted p-3 rounded-t-lg flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 flex-1">
            <input
              id={`title-${chapter.id}`}
              type="text"
              aria-label={titleLabel}
              placeholder={titleLabel}
              autoFocus={chapter.id === addedId}
              aria-invalid={needsTitle || undefined}
              aria-describedby={needsTitle ? `title-error-${chapter.id}` : undefined}
              value={chapter.title}
              onChange={(e) => updateChapter(chapter.id, 'title', e.target.value)}
              className="bg-muted border-none focus:ring-1 focus:ring-indigo-500 outline-hidden text-foreground font-medium min-w-0 flex-1"
            />
            {chapter.status && (
              <ChapterStatusIndicator
                status={chapter.status}
                size="sm"
                showLabel
              />
            )}
          </div>
          <div className="flex shrink-0 items-center space-x-2">
            <button
              onClick={() => addSubchapter(chapter.id)}
              className="text-muted-foreground hover:text-indigo-700 dark:hover:text-indigo-400 p-1"
              title="Add Subchapter"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                <path d="M5 3a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2V5a2 2 0 00-2-2H5zM5 11a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2v-2a2 2 0 00-2-2H5z" />
                <path d="M11 5a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V5zM14 11a1 1 0 011 1v1h1a1 1 0 110 2h-1v1a1 1 0 11-2 0v-1h-1a1 1 0 110-2h1v-1a1 1 0 011-1z" />
              </svg>
            </button>
            <button
              onClick={() => void requestDelete(chapter)}
              className="text-muted-foreground hover:text-red-700 dark:hover:text-red-400 p-1"
              title="Delete Chapter"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
            </button>
            <button
              className="text-muted-foreground hover:text-muted-foreground p-1 cursor-move"
              title="Drag to reorder"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                <path d="M5 4a1 1 0 012 0v7.268a2 2 0 000 3.464V16a1 1 0 11-2 0v-1.268a2 2 0 000-3.464V4zM11 4a1 1 0 112 0v1.268a2 2 0 000 3.464V16a1 1 0 11-2 0V8.732a2 2 0 000-3.464V4z" />
              </svg>
            </button>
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
            onChange={(e) => updateChapter(chapter.id, 'description', e.target.value)}
            placeholder="Chapter description (optional)"
            className="w-full bg-card border border-border rounded-md py-2 px-3 text-muted-foreground text-sm"
            rows={2}
          ></textarea>
        </div>
      </div>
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

      <div className="bg-muted border border-border rounded-lg p-3 sm:p-6">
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
          <li>Drag chapters to reorder them</li>
          <li>Add subchapters to create a nested structure</li>
          <li>Keep chapter titles clear and descriptive</li>
          <li>Include optional descriptions to guide your writing later</li>
          <li>You can always come back to edit your TOC later</li>
        </ul>
      </div>
    </div>
  );
}

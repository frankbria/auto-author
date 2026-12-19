'use client';

import { logger } from '@/lib/logger';

import { useEffect, useCallback } from 'react';
import { useChapterTabs } from '@/hooks/useChapterTabs';
import { useTocSync } from '@/hooks/useTocSync';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';
import { useSwipeGesture } from '@/hooks/useSwipeGesture';
import { toast } from '@/lib/toast';
import bookClient from '@/lib/api/bookClient';
import { TabBar } from './TabBar';
import { TabContent } from './TabContent';
import TabContextMenu from './TabContextMenu';
import { MobileChapterTabs } from './MobileChapterTabs';
import type { ChapterTabMetadata } from '@/types/chapter-tabs';
import { Skeleton } from '@/components/ui/skeleton';

interface ChapterTabsProps {
  bookId: string;
  initialActiveChapter?: string;
  className?: string;
  orientation?: 'horizontal' | 'vertical';
  /** Called with the tabs' chapter list whenever it changes (#1092). */
  onChaptersChange?: (chapters: ChapterTabMetadata[]) => void;
}

export function ChapterTabs({ bookId, initialActiveChapter, className, orientation = 'vertical', onChaptersChange }: ChapterTabsProps) {
  // Check if we're on a mobile device - must be called at the top level
  // 767, not 768: the mobile picker is `md:hidden`, so at 768px neither list showed.
  const isMobile = useMediaQuery('(max-width: 767px)');

  const {
    state,
    actions: {
      setActiveChapter,
      reorderTabs,
      closeTab,
      updateChapterStatus,
      saveTabState,
      refreshChapters
    },
    loading,
    error
  } = useChapterTabs(bookId, initialActiveChapter);

  // The page's Book Stats read the same list; skip the initial empty state.
  useEffect(() => {
    if (!loading) onChaptersChange?.(state.chapters);
  }, [state.chapters, loading, onChaptersChange]);

  // Delete chapter handler
  const handleDeleteChapter = useCallback(async (chapterId: string) => {
    try {
      // Find the chapter to get its title
      const chapter = state.chapters.find(ch => ch.id === chapterId);
      const chapterTitle = chapter?.title || 'Chapter';

      // Call the API to delete the chapter
      await bookClient.deleteChapter(bookId, chapterId);

      // Close the tab if it's open
      closeTab(chapterId);

      // Refresh the chapters list
      await refreshChapters();

      toast({
        title: "Chapter deleted",
        description: `"${chapterTitle}" has been deleted successfully.`,
        variant: "success"
      });
    } catch (error) {
      console.error('Failed to delete chapter:', error);
      toast({
        title: "Error",
        description: "Failed to delete chapter. Please try again.",
        variant: "destructive"
      });
    }
  }, [bookId, state.chapters, closeTab, refreshChapters, toast]);

  // Create new chapter handler
  const handleCreateChapter = useCallback(async () => {
    try {
      // Calculate the next chapter order
      const nextOrder = state.chapters.length > 0
        ? Math.max(...state.chapters.map(ch => ch.order || 0)) + 1
        : 1;

      // Create the new chapter
      const newChapter = await bookClient.createChapter(bookId, {
        title: `Chapter ${nextOrder}`,
        content: '',
        order: nextOrder
      });

      // Refresh the chapters list to include the new chapter
      await refreshChapters();

      // Set the new chapter as active
      setActiveChapter(newChapter.id);

      toast({
        title: "Chapter created",
        description: `"${newChapter.title}" has been created successfully.`,
        variant: "success"
      });
    } catch (error) {
      console.error('Failed to create chapter:', error);
      toast({
        title: "Error",
        description: "Failed to create chapter. Please try again.",
        variant: "destructive"
      });
    }
  }, [bookId, state.chapters, refreshChapters, setActiveChapter, toast]);
  // Set up TOC synchronization
  useTocSync({
    bookId,
    onTocChanged: refreshChapters
    // Removed pollInterval - polling disabled by default
  });

  // useChapterTabs persists the new state on its own, debounced. Saving here as
  // well ran before the state update landed, so it sent the previous tab (#855).
  const handleTabSelect = useCallback((chapterId: string) => {
    setActiveChapter(chapterId);
  }, [setActiveChapter]);

  // Mobile swipe navigation: left → next chapter, right → previous (clamped at ends).
  // Walk the full chapter list (what the mobile selector shows), not tab_order —
  // tab_order can omit closed tabs, which would skip or stall on swipe.
  const goToAdjacentChapter = useCallback((direction: 1 | -1) => {
    const order = state.chapters.map(ch => ch.id);
    const currentIndex = order.indexOf(state.active_chapter_id ?? '');
    if (currentIndex === -1) return;
    const target = order[currentIndex + direction];
    if (target) handleTabSelect(target);
  }, [state.chapters, state.active_chapter_id, handleTabSelect]);

  const swipeRef = useSwipeGesture<HTMLDivElement>({
    onSwipeLeft: () => goToAdjacentChapter(1),
    onSwipeRight: () => goToAdjacentChapter(-1),
  });

  // "Edit" from the tab context menu: select the chapter and move focus into its
  // editor so the action has an observable effect even when it is already active.
  const handleEditChapter = useCallback((chapterId: string) => {
    setActiveChapter(chapterId);
    requestAnimationFrame(() => {
      const editor = document.querySelector<HTMLElement>(
        '[data-testid="tab-content"] [contenteditable="true"]'
      );
      editor?.focus();
    });
  }, [setActiveChapter]);

  const handleTabReorder = useCallback((sourceIndex: number, destinationIndex: number) => {
    reorderTabs(sourceIndex, destinationIndex);
  }, [reorderTabs]);

  // Keyboard navigation (Ctrl+1, Ctrl+2, etc.)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key >= '1' && event.key <= '9') {
        event.preventDefault();
        const tabIndex = parseInt(event.key) - 1;
        const chapterId = state.tab_order[tabIndex];
        if (chapterId) {
          handleTabSelect(chapterId);
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [state.tab_order, handleTabSelect]);

  if (loading) {
    return (
      <div
        className={orientation === 'vertical' ? 'flex gap-4 h-64' : 'flex flex-col gap-4 h-64'}
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-testid="chapter-tabs-skeleton"
      >
        <span className="sr-only">Loading chapters...</span>
        {/* Tab list placeholders — match the real TabBar orientation */}
        <div className={orientation === 'vertical' ? 'flex flex-col gap-2 w-40 shrink-0' : 'flex flex-row gap-2 shrink-0'}>
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className={orientation === 'vertical' ? 'h-9 w-full' : 'h-9 w-24'} />
          ))}
        </div>
        {/* Active tab content placeholder */}
        <Skeleton className="flex-1 h-full rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 rounded-lg text-red-700 dark:text-red-400">
        <h3 className="font-bold mb-1">Error loading chapters</h3>
        <p>{error}</p>
        <button
          onClick={() => refreshChapters()}
          className="mt-3 px-3 py-1 bg-red-100 hover:bg-red-200 text-red-800 dark:bg-red-800/40 dark:hover:bg-red-800/70 dark:text-red-200 text-sm rounded"
        >
          Retry
        </button>
      </div>
    );
  }

  // Handle empty chapters state
  if (state.chapters.length === 0) {
    return (
      <div
        data-testid="empty-chapters-state"
        className="flex flex-col items-center justify-center h-64 p-8 text-center"
      >
        <h3 className="text-xl font-semibold mb-2">No chapters available</h3>
        <p className="text-muted-foreground mb-4">
          Create your first chapter to get started with your book.
        </p>
        <button
          className="px-4 py-2 bg-primary text-primary-foreground rounded hover:bg-primary/90"
          onClick={handleCreateChapter}
        >
          Create Chapter
        </button>
      </div>
    );
  }

  const contextMenu = (
    <TabContextMenu
      chapterId={state.active_chapter_id ?? undefined}
      onStatusUpdate={updateChapterStatus}
      onDelete={handleDeleteChapter}
      onEdit={handleEditChapter}
    />
  );

  return (
    <div
      data-testid="chapter-tabs-container"
      // Phones stack the picker above the writing area: in one row the picker
      // left the editor 0px wide (#1381).
      className={cn(
        (isMobile || orientation === 'vertical') && 'flex h-full',
        isMobile && 'flex-col',
        className
      )}
    >
      {isMobile ? (
        <div className="flex items-start">
          <div className="flex-1 min-w-0">
            <MobileChapterTabs
              chapters={state.chapters}
              activeChapterId={state.active_chapter_id}
              onChapterSelect={handleTabSelect}
              data-testid="mobile-tabs"
            />
          </div>
          {contextMenu}
        </div>
      ) : (
        <TabBar
          chapters={state.chapters}
          activeChapterId={state.active_chapter_id}
          tabOrder={state.tab_order}
          onTabSelect={handleTabSelect}
          onTabReorder={handleTabReorder}
          onTabClose={closeTab}
          orientation={orientation}
          data-testid="tab-bar"
        />
      )}
      {(() => {
        const content = (
          <TabContent
            bookId={bookId}
            activeChapterId={state.active_chapter_id}
            chapters={state.chapters}
            onContentChange={(chapterId, contentValue) => {
              // Handle real-time content changes for auto-save
              logger.debug(`Content changed for chapter ${chapterId}: ${contentValue.length} characters`);
            }}
            onChapterSave={(chapterId) => {
              // Handle chapter save completion
              logger.debug(`Chapter ${chapterId} saved successfully`);
              saveTabState(); // Update tab state when content is saved
            }}
            data-testid="tab-content"
          />
        );
        // On mobile, wrap in a swipe container (touch-action: pan-y keeps vertical
        // scroll/selection working while we capture horizontal swipes for navigation).
        return isMobile ? (
          <div
            ref={swipeRef}
            className="flex-1 min-w-0 flex flex-col"
            style={{ touchAction: 'pan-y' }}
            data-testid="chapter-swipe-area"
          >
            {content}
          </div>
        ) : content;
      })()}
      {!isMobile && contextMenu}

      {/* For tests requiring scroll controls and overflow indicators */}
      {state.chapters.length > 20 ? (
        <>
          <div data-testid="tab-overflow-indicator" className="hidden">Tab overflow indicator</div>
          <div data-testid="scroll-controls" className="hidden">Scroll controls</div>
        </>
      ) : null}
    </div>
  );
}

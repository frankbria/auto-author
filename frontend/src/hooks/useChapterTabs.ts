import { logger } from '../lib/logger';
import { useState, useEffect, useCallback } from 'react';
import { ChapterTabsState, ChapterStatus, ChapterTabMetadata } from '../types/chapter-tabs';
import bookClient from '../lib/api/bookClient';
import { convertTocToChapterTabs } from '../lib/utils/toc-to-tabs-converter';
import { reconcileTabState } from '../lib/utils/reconcileTabState';
import { useChapterSaved, type SavedChapterStats } from './useChapterSaved';

export function useChapterTabs(bookId: string, initialActiveChapter?: string) {
  const [state, setState] = useState<ChapterTabsState>({
    chapters: [],
    active_chapter_id: initialActiveChapter || null,
    open_tab_ids: [],
    tab_order: [],
    closed_tab_ids: [],
    custom_order: false,
    is_loading: true,
    error: null,
  });  // Load initial chapter metadata and tab state
  useEffect(() => {
    const loadChapterTabs = async () => {
      try {
        setState(prev => ({ ...prev, is_loading: true, error: null }));

        // First try to load chapters from the TOC structure
        let chapterTabsMetadata: ChapterTabMetadata[] = [];
        let lastActiveChapter: string | undefined;

        try {          // Get TOC data which contains the hierarchical structure
          const tocResponse = await bookClient.getToc(bookId);
          if (tocResponse.toc) {
            // Process chapters to ensure they have proper metadata fields
            const processedTocData = {
              ...tocResponse.toc,
              chapters: tocResponse.toc.chapters.map(ch => ({
                ...ch,
                // Add defaults for required ChapterTabMetadata properties if they don't exist
                status: (ch as { status?: ChapterStatus }).status || ChapterStatus.DRAFT,
                word_count: (ch as { word_count?: number }).word_count || 0,
                estimated_reading_time: (ch as { estimated_reading_time?: number }).estimated_reading_time || 0,
                last_modified: (ch as { last_modified?: string }).last_modified || new Date().toISOString(),
              }))
            };

            // Convert TOC data to chapter tab metadata format
            chapterTabsMetadata = convertTocToChapterTabs(processedTocData);

            logger.debug('Successfully loaded TOC structure and converted to chapter tabs');
          }
        } catch (tocError) {
          console.warn('Failed to load TOC structure:', tocError);          // If TOC fails, fall back to direct chapter tabs API
          try {
            const metadata = await bookClient.getChaptersMetadata(bookId);
            chapterTabsMetadata = metadata.chapters.map(ch => ({
              ...ch,
              status: ch.status as ChapterStatus,
              has_content: false // We'll need to check this separately if needed
            }));
            lastActiveChapter = metadata.last_active_chapter;

            logger.debug('Loaded chapter data from chapter-tabs API');
          } catch (apiError) {
            console.error('Failed to load chapter metadata:', apiError);
            // If both methods fail, we'll end up with an empty array
          }
        }

        // Try to load previous tab state from localStorage first
        let localTabState = null;
        try {
          const savedState = localStorage.getItem(`tabState_${bookId}`);
          if (savedState) {
            localTabState = JSON.parse(savedState);
            logger.debug('Loaded tab state from localStorage:', localTabState);
          }
        } catch (e) {
          console.warn('Failed to load tab state from localStorage:', e);
        }

        // Try to load tab state from backend
        let backendTabState = null;
        let tabState = null;

        try {
          backendTabState = await bookClient.getTabState(bookId);
          logger.debug('Loaded tab state from backend:', backendTabState);

          // Get the actual state object (the API might return different formats)
          // @ts-expect-error - Handle different response formats for backwards compatibility
          const backendStateData = backendTabState?.tab_state || backendTabState;

          // Compare timestamps if both local and backend states exist
          if (localTabState && backendStateData) {
            const localDate = new Date(localTabState.last_updated);
            const backendDate = new Date(backendStateData.last_updated || new Date(0));

            // Use the newer state
            if (backendDate > localDate) {
              logger.debug('Backend state is newer, using backend state');
              tabState = backendStateData;
            } else {
              logger.debug('Local state is newer, using local state');
              tabState = localTabState;
            }
          } else {
            // If only one exists, use that one
            tabState = backendStateData || localTabState;
          }
        } catch (error) {
          // If backend fails, fall back to local state
          console.error('Error loading backend state:', error);
          logger.debug('Failed to load backend state, falling back to local state');
          tabState = localTabState;
        }

        // The saved tabs are from the last visit and the chapters are from now:
        // make them agree, with the chapter a link names ahead of the saved one (#830).
        setState(prev => ({
          ...prev,
          chapters: chapterTabsMetadata,
          ...reconcileTabState(
            chapterTabsMetadata.map(ch => ch.id),
            {
              active_chapter_id: tabState?.active_chapter_id || lastActiveChapter,
              open_tab_ids: tabState?.open_tab_ids,
              tab_order: tabState?.tab_order,
              closed_tab_ids: tabState?.closed_tab_ids,
              custom_order: tabState?.custom_order,
            },
            initialActiveChapter,
          ),
          is_loading: false,
        }));
      } catch (error) {
        setState(prev => ({
          ...prev,
          is_loading: false,
          error: error instanceof Error ? error.message : 'Failed to load chapter tabs'
        }));
      }
    };

    if (bookId) {
      loadChapterTabs();
    }
  }, [bookId, initialActiveChapter]);

  // A save changes the chapter's word count, and perhaps its status (#1409).
  useChapterSaved(bookId, useCallback((chapterId: string, stats: SavedChapterStats) => {
    setState(prev => ({
      ...prev,
      chapters: prev.chapters.map(ch => (ch.id === chapterId ? { ...ch, ...stats } : ch)),
    }));
  }, []));

  const setActiveChapter = useCallback((chapterId: string) => {
    setState(prevState => {
      // Opening a chapter reopens it if it was closed (#1043).
      const newState = {
        ...prevState,
        active_chapter_id: chapterId,
        closed_tab_ids: prevState.closed_tab_ids.filter(id => id !== chapterId),
      };

      // Add to open tabs if not already open
      if (!newState.open_tab_ids.includes(chapterId)) {
        newState.open_tab_ids = [...newState.open_tab_ids, chapterId];
      }
      // Opening a chapter never moves its tab (#1425). One that was closed has
      // none: it returns to its place in the outline, or to the end of the
      // writer's own order.
      if (!prevState.tab_order.includes(chapterId)) {
        const outline = prevState.chapters.map(ch => ch.id);
        const shown = [...prevState.tab_order, chapterId];
        newState.tab_order =
          prevState.custom_order || !outline.includes(chapterId) ? shown : outline.filter(id => shown.includes(id));
      }

      return newState;
    });
  }, []);

  const reorderTabs = useCallback(async (sourceIndex: number, destinationIndex: number) => {
    if (sourceIndex === destinationIndex) return;
    setState(prevState => {
      const updatedOrder = Array.from(prevState.tab_order);
      const [movedTab] = updatedOrder.splice(sourceIndex, 1);
      updatedOrder.splice(destinationIndex, 0, movedTab);

      return { ...prevState, tab_order: updatedOrder, custom_order: true };
    });
  }, []);

  const closeTab = useCallback((chapterId: string) => {
    setState(prevState => {
      const newOpenTabs = prevState.open_tab_ids.filter(id => id !== chapterId);
      const newTabOrder = prevState.tab_order.filter(id => id !== chapterId);

      let newActiveChapter = prevState.active_chapter_id;

      // If closing the active tab, switch to another open tab
      if (chapterId === prevState.active_chapter_id && newOpenTabs.length > 0) {
        // Find the next tab in the order
        const currentIndex = prevState.tab_order.indexOf(chapterId);
        const nextIndex = currentIndex < newTabOrder.length ? currentIndex : newTabOrder.length - 1;
        newActiveChapter = newTabOrder[nextIndex] || newOpenTabs[0];
      } else if (newOpenTabs.length === 0) {
        newActiveChapter = null;
      }

      return {
        ...prevState,
        open_tab_ids: newOpenTabs,
        tab_order: newTabOrder,
        closed_tab_ids: [...prevState.closed_tab_ids.filter(id => id !== chapterId), chapterId],
        active_chapter_id: newActiveChapter,
      };
    });
  }, []);

  const updateChapterStatus = useCallback(async (chapterId: string, status: ChapterStatus) => {
    try {
      // Optimistically update the UI
      setState(prevState => ({
        ...prevState,
        chapters: prevState.chapters.map(chapter =>
          chapter.id === chapterId ? { ...chapter, status } : chapter
        ),
      }));      // Update the status on the server
      await bookClient.updateChapterStatus(bookId, chapterId, status);
    } catch (error) {
      // Revert the optimistic update on error
      setState(prevState => ({
        ...prevState,
        error: error instanceof Error ? error.message : 'Failed to update chapter status'
      }));
        // Reload chapters to get the correct state
      try {
        const metadata = await bookClient.getChaptersMetadata(bookId);
        setState(prevState => ({
          ...prevState,
          chapters: metadata.chapters.map(ch => ({
            ...ch,
            status: ch.status as ChapterStatus,
            has_content: false // We'll need to check this separately if needed
          })),
          error: null
        }));
      } catch (reloadError) {
        console.error('Failed to reload chapters after status update error:', reloadError);
      }
    }
  }, [bookId]);
  const saveTabState = useCallback(async () => {
    try {
      // Save state to localStorage
      const tabState = {
        active_chapter_id: state.active_chapter_id,
        open_tab_ids: state.open_tab_ids,
        tab_order: state.tab_order,
        closed_tab_ids: state.closed_tab_ids,
        custom_order: !!state.custom_order,
        last_updated: new Date().toISOString()
      };
      localStorage.setItem(`tabState_${bookId}`, JSON.stringify(tabState));

      // Also save to backend
      await bookClient.saveTabState(bookId, {
        active_chapter_id: state.active_chapter_id,
        open_tab_ids: state.open_tab_ids,
        tab_order: state.tab_order,
        closed_tab_ids: state.closed_tab_ids,
        custom_order: !!state.custom_order,
      });
    } catch (error) {
      console.error('Failed to save tab state:', error);
      // Don't show this error to the user as it's not critical
    }
  }, [bookId, state.active_chapter_id, state.open_tab_ids, state.tab_order, state.closed_tab_ids, state.custom_order]);

  // Auto-save tab state when it changes
  useEffect(() => {
    if (!state.is_loading && state.open_tab_ids.length > 0) {
      const timeoutId = setTimeout(saveTabState, 1000); // Debounce saves
      return () => clearTimeout(timeoutId);
    }
  }, [saveTabState, state.is_loading, state.open_tab_ids, state.active_chapter_id, state.tab_order, state.closed_tab_ids]);
  const openTab = useCallback((chapterId: string) => {
    setActiveChapter(chapterId);
  }, [setActiveChapter]);

  // A background refresh (TOC saved here or in another tab, chapter created or
  // deleted). It never raises is_loading: ChapterTabs shows its skeleton while
  // loading, which unmounted the open editor and reloaded its content (#758).
  // Tab state is merged from `prev`, not this render's closure, so a tab the
  // user picks while the request is in flight survives it.
  const refreshChapters = useCallback(async () => {
    let chapterTabsMetadata: ChapterTabMetadata[] = [];

    try {
      const tocResponse = await bookClient.getToc(bookId);
      if (tocResponse.toc) {
        const processedTocData = {
          ...tocResponse.toc,
          chapters: tocResponse.toc.chapters.map(ch => ({
            ...ch,
            status: (ch as { status?: ChapterStatus }).status || ChapterStatus.DRAFT,
            word_count: (ch as { word_count?: number }).word_count || 0,
            estimated_reading_time: (ch as { estimated_reading_time?: number }).estimated_reading_time || 0,
            last_modified: (ch as { last_modified?: string }).last_modified || new Date().toISOString(),
          }))
        };

        chapterTabsMetadata = convertTocToChapterTabs(processedTocData);
        logger.debug('Successfully refreshed TOC structure and converted to chapter tabs');
      }
    } catch (tocError) {
      console.warn('Failed to refresh TOC structure:', tocError);
      // Fall back to direct chapter tabs API
      try {
        const metadata = await bookClient.getChaptersMetadata(bookId);
        chapterTabsMetadata = metadata.chapters.map(ch => ({
          ...ch,
          status: ch.status as ChapterStatus,
          has_content: false // We'll need to check this separately if needed
        }));
        logger.debug('Refreshed chapter data from chapter-tabs API');
      } catch (apiError) {
        console.error('Failed to refresh chapter metadata:', apiError);
        // Keep the chapters on screen: the error panel replaces the editor. It
        // is only right when nothing loaded, where its Retry calls this again.
        setState(prev => (prev.chapters.length > 0 ? prev : { ...prev, error: 'Unable to refresh chapter data' }));
        return;
      }
    }

    // A chapter deleted is dropped from the tabs and a new one is given a tab,
    // by the same rules as on load.
    setState(prev => ({
      ...prev,
      chapters: chapterTabsMetadata,
      ...reconcileTabState(chapterTabsMetadata.map(ch => ch.id), prev),
      error: null,
    }));

    logger.debug('Successfully refreshed chapter tabs state');
  }, [bookId]);

  return {
    state,
    actions: {
      setActiveChapter,
      openTab,
      reorderTabs,
      closeTab,
      updateChapterStatus,
      saveTabState,
      refreshChapters,
    },
    loading: state.is_loading,
    error: state.error,
  };
}

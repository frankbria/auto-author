'use client';

import { useState, useRef, useEffect } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowUp01Icon, ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { ChangeOrderLink } from './ChangeOrderLink';
import { ChapterTab } from './ChapterTab';
import { TabOverflowMenu } from './TabOverflowMenu';
import { AllChaptersMenu } from './AllChaptersMenu';
import { ChapterTabMetadata } from '@/types/chapter-tabs';

interface TabBarProps {
  bookId: string;
  chapters: ChapterTabMetadata[];
  activeChapterId: string | null;
  tabOrder: string[];
  onTabSelect: (chapterId: string) => void;
  onTabClose: (chapterId: string) => void;
  orientation?: 'horizontal' | 'vertical';
  'data-testid'?: string;
}

export function TabBar({
  bookId,
  chapters,
  activeChapterId,
  tabOrder,
  onTabSelect,
  onTabClose,
  orientation = 'vertical',
  'data-testid': testId
}: TabBarProps) {
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const [canScrollUp, setCanScrollUp] = useState(false);
  const [canScrollDown, setCanScrollDown] = useState(false);

  // Handle scrolling
  const handleScroll = () => {
    if (!scrollAreaRef.current) return;

    const element = scrollAreaRef.current.querySelector('[data-radix-scroll-area-viewport]');
    if (!element) return;

    const { scrollTop, scrollHeight, clientHeight } = element as HTMLElement;
    setCanScrollUp(scrollTop > 0);
    setCanScrollDown(scrollTop < scrollHeight - clientHeight);
  };

  // Scroll functions
  const scrollUp = () => {
    if (!scrollAreaRef.current) return;
    const viewport = scrollAreaRef.current.querySelector('[data-radix-scroll-area-viewport]');
    if (!viewport) return;

    (viewport as HTMLElement).scrollBy({
      top: -100,
      behavior: 'smooth'
    });
  };

  const scrollDown = () => {
    if (!scrollAreaRef.current) return;
    const viewport = scrollAreaRef.current.querySelector('[data-radix-scroll-area-viewport]');
    if (!viewport) return;

    (viewport as HTMLElement).scrollBy({
      top: 100,
      behavior: 'smooth'
    });
  };

  // Scroll active tab into view
  useEffect(() => {
    if (!activeChapterId || !scrollAreaRef.current) return;

    const activeTab = scrollAreaRef.current.querySelector(`[data-chapter-id="${activeChapterId}"]`);
    if (activeTab && typeof HTMLElement !== 'undefined' && activeTab instanceof HTMLElement) {
      try {
        activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (err) {
        // Defensive only. `scrollIntoView` exists in every browser this ships to
        // and is stubbed in jest.setup.ts, so this is for an engine that throws
        // on the options object rather than for a missing method (#672).
        console.debug('Failed to scroll into view:', err);
      }
    }
  }, [activeChapterId]);

  // Check for overflow on mount and resize
  useEffect(() => {
    handleScroll();

    // Set up scroll event listener
    const viewport = scrollAreaRef.current?.querySelector('[data-radix-scroll-area-viewport]');
    if (viewport) {
      viewport.addEventListener('scroll', handleScroll);
      return () => viewport.removeEventListener('scroll', handleScroll);
    }
  }, []);

  const orderedChapters = tabOrder
    .map(id => chapters.find(ch => ch.id === id))
    .filter(Boolean) as ChapterTabMetadata[];

  return (
    <div
      data-testid={testId}
      className={orientation === 'vertical'
        ? "flex flex-col w-64 border-r border-border bg-background h-full"
        : "flex border-b border-border bg-background"
      }
    >
      {orientation === 'vertical' && <ChangeOrderLink bookId={bookId} className="px-3 py-2" />}
      {/* The arrows are laid over the list, not over the link above it. */}
      <div className={orientation === 'vertical' ? "relative flex min-h-0 flex-1 flex-col" : "contents"}>
      {orientation === 'vertical' && (
        <>
          <Button
            data-testid="scroll-up-button"
            aria-label="Scroll tabs up"
            className="absolute top-0 left-0 right-0 z-10 py-1 rounded-none border-b"
            disabled={!canScrollUp}
            onClick={scrollUp}
            size="sm"
            variant="ghost"
          >
            <HugeiconsIcon icon={ArrowUp01Icon} size={16} />
          </Button>

          <Button
            data-testid="scroll-down-button"
            aria-label="Scroll tabs down"
            className="absolute bottom-0 left-0 right-0 z-10 py-1 rounded-none border-t"
            disabled={!canScrollDown}
            onClick={scrollDown}
            size="sm"
            variant="ghost"
          >
            <HugeiconsIcon icon={ArrowDown01Icon} size={16} />
          </Button>
        </>
      )}
      <ScrollArea
        className={orientation === 'vertical' ? "flex-1 h-full" : "flex-1"}
        ref={scrollAreaRef}
        data-testid="tabs-scroll-container"
      >
        {/* py-10 keeps the first and last titles clear of the arrows laid over the list. */}
        <div className={orientation === 'vertical' ? "flex flex-col space-y-1 px-2 py-10" : "flex"}>
          {orderedChapters.map((chapter) => (
            <ChapterTab
              key={chapter.id}
              data-chapter-id={chapter.id}
              chapter={chapter}
              isActive={chapter.id === activeChapterId}
              onSelect={() => onTabSelect(chapter.id)}
              onClose={() => onTabClose(chapter.id)}
              orientation={orientation}
            />
          ))}
        </div>
      </ScrollArea>
      </div>

      <AllChaptersMenu
        chapters={chapters}
        tabOrder={tabOrder}
        activeChapterId={activeChapterId}
        onSelect={onTabSelect}
      />

      {orientation === 'horizontal' && (
        <TabOverflowMenu
          chapters={orderedChapters}
          activeChapterId={activeChapterId}
          onTabSelect={onTabSelect}
          visible={showOverflowMenu}
          onVisibilityChange={setShowOverflowMenu}
        />
      )}
    </div>
  );
}

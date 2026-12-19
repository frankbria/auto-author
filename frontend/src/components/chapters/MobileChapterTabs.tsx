
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { HugeiconsIcon } from '@hugeicons/react';
import { Menu01Icon } from '@hugeicons/core-free-icons';
import { ChangeOrderLink } from './ChangeOrderLink';
import { ChapterTabMetadata, ChapterStatus } from '@/types/chapter-tabs';
import { cn } from '@/lib/utils';

interface MobileChapterTabsProps {
  bookId: string;
  chapters: ChapterTabMetadata[];
  activeChapterId: string | null;
  onChapterSelect: (chapterId: string) => void;
}

export function MobileChapterTabs({
  bookId,
  chapters,
  activeChapterId,
  onChapterSelect
}: MobileChapterTabsProps) {
  const [isOpen, setIsOpen] = useState(false);

  const activeChapter = chapters.find(ch => ch.id === activeChapterId);

  return (
    <div className="md:hidden border-b bg-background p-2">
      {/* Chapter Selector */}
      <Select value={activeChapterId || ''} onValueChange={onChapterSelect}>
        <SelectTrigger className="w-full">
          <SelectValue placeholder="Select a chapter">
            {activeChapter && (
              <div className="flex min-w-0 items-center gap-2">
                <div className={cn("w-2 h-2 shrink-0 rounded-full", getStatusColor(activeChapter.status))} />
                <span className="truncate">{activeChapter.title}</span>
              </div>
            )}
          </SelectValue>
        </SelectTrigger>
        {/* popper: as wide as the button, where the default grows with the longest title (#1426). */}
        <SelectContent position="popper" className="w-(--radix-select-trigger-width)">
          {chapters.map((chapter) => (
            <SelectItem key={chapter.id} value={chapter.id} className="min-h-11 *:[span]:last:min-w-0 *:[span]:last:flex-1">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className={cn("w-2 h-2 shrink-0 rounded-full", getStatusColor(chapter.status))} />
                <span className="min-w-0 break-words">{chapter.title}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {chapter.word_count}w
                </span>
              </div>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* Chapter Navigation Sheet */}
      <Sheet open={isOpen} onOpenChange={setIsOpen}>
        <SheetTrigger asChild>
          <Button variant="outline" size="sm" className="mt-2 w-full">
            <HugeiconsIcon icon={Menu01Icon} size={16} className="mr-2" />
            Chapter Options
          </Button>
        </SheetTrigger>
        <SheetContent side="bottom" className="h-[50vh]">
          <div className="space-y-4">
            <div className="flex items-center gap-4">
              <h3 className="text-lg font-medium">Chapters</h3>
              <ChangeOrderLink bookId={bookId} />
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {chapters.map((chapter) => (
                <div
                  key={chapter.id}
                  className={cn(
                    "p-3 rounded-lg border cursor-pointer transition-colors",
                    chapter.id === activeChapterId
                      ? "bg-primary/10 border-primary"
                      : "hover:bg-muted"
                  )}
                  onClick={() => {
                    onChapterSelect(chapter.id);
                    setIsOpen(false);
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className={cn("w-2 h-2 rounded-full", getStatusColor(chapter.status))} />
                      <span className="font-medium">{chapter.title}</span>
                    </div>
                    <span className="text-sm text-muted-foreground">
                      {chapter.word_count} words
                    </span>
                  </div>
                  {chapter.last_modified && (
                    <p className="text-xs text-muted-foreground mt-1">
                      Modified {new Date(chapter.last_modified).toLocaleDateString()}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function getStatusColor(status: string): string {
  switch (status) {
    // #623: `bg-muted` was the dot's own surface, so DRAFT was invisible (1.06:1)
    // — the #618 defect, unfixed in the mobile variant. green-500 was 2.09:1.
    case ChapterStatus.DRAFT: return 'bg-muted-foreground';
    case ChapterStatus.IN_PROGRESS: return 'bg-blue-500';
    case ChapterStatus.COMPLETED: return 'bg-green-700 dark:bg-green-500';
    case ChapterStatus.PUBLISHED: return 'bg-purple-500';
    default: return 'bg-muted-foreground';
  }
}

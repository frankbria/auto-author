import { render, screen } from '@testing-library/react';
import { ChapterTab } from '../ChapterTab';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ChapterStatus, type ChapterTabMetadata } from '@/types/chapter-tabs';

const title = 'Running your first one-to-one meeting without an agenda full of status updates';
const chapter = { id: 'c', title, status: ChapterStatus.DRAFT, word_count: 0, estimated_reading_time: 0, order: 1, level: 1, has_content: false } as ChapterTabMetadata;

it('wraps a long title in the chapter list instead of cutting it off (#1409)', () => {
  render(<TooltipProvider><ChapterTab chapter={chapter} isActive={false} onSelect={jest.fn()} onClose={jest.fn()} /></TooltipProvider>);
  const shown = screen.getByText(title);
  expect(shown).not.toHaveClass('truncate');
  expect(shown).toHaveClass('break-words', 'min-w-0');
});

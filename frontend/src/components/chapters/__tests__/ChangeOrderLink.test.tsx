/** The way from the chapter list to the one place chapters are ordered (#1440). */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TabBar } from '../TabBar';
import { MobileChapterTabs } from '../MobileChapterTabs';
import { ChapterStatus, type ChapterTabMetadata } from '@/types/chapter-tabs';

const chapters = [{ id: 'c1', title: 'One', status: ChapterStatus.DRAFT, word_count: 0, estimated_reading_time: 0 }] as ChapterTabMetadata[];
const link = () => screen.getByRole('link', { name: 'Change order' });

it('is above the list beside the editor, whose titles cannot be selected', () => {
  render(<TabBar bookId="b" chapters={chapters} tabOrder={['c1']} activeChapterId="c1" onTabSelect={jest.fn()} onTabClose={jest.fn()} />);
  expect(link()).toHaveAttribute('href', '/dashboard/books/b/edit-toc');
  const tab = screen.getByTestId('chapter-tab');
  expect(link().compareDocumentPosition(tab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(tab).toHaveClass('select-none');
});

it('is in the phone’s Chapter Options', async () => {
  render(<MobileChapterTabs bookId="b" chapters={chapters} activeChapterId="c1" onChapterSelect={jest.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: /chapter options/i }));
  expect(link()).toHaveAttribute('href', '/dashboard/books/b/edit-toc');
});

import type { Book } from './api';

/** "3 chapters": the book's top-level table-of-contents entries. */
export function chapterCount(book: Pick<Book, 'toc_items'>): string {
  const n = book.toc_items.filter((item) => item.level === 1).length;
  if (n === 0) return 'No chapters yet';
  return n === 1 ? '1 chapter' : `${n} chapters`;
}

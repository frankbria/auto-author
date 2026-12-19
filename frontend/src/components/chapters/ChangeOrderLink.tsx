import Link from 'next/link';
import { cn } from '@/lib/utils';

/**
 * To the outline page, the one place chapters are put in order (#1440). Leaving
 * the editor this way saves what is still unsaved (useChapterContent).
 */
export function ChangeOrderLink({ bookId, className }: { bookId: string; className?: string }) {
  return (
    <Link
      href={`/dashboard/books/${bookId}/edit-toc`}
      className={cn('inline-flex items-center text-sm text-primary underline underline-offset-4 max-md:min-h-11', className)}
    >
      Change order
    </Link>
  );
}

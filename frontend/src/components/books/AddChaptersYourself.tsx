import Link from 'next/link';

const outlineOf = (bookId: string) => `/dashboard/books/${bookId}/edit-toc`;

/** The way on without AI, kept quieter than the AI outline beside it (#1428). */
export function AddChaptersYourself({ bookId }: { bookId: string }) {
  return (
    <p className="mt-2 text-sm text-muted-foreground">
      Already know your chapters?{' '}
      <Link
        href={outlineOf(bookId)}
        className="inline-flex min-h-11 items-center font-medium text-indigo-700 underline underline-offset-4 dark:text-indigo-400"
      >
        Add them yourself
      </Link>
    </p>
  );
}

/** The same, as the main button: for a screen where nothing else helps. */
export function AddChaptersYourselfButton({ bookId }: { bookId: string }) {
  return (
    <>
      <p className="mt-4 mb-6 text-muted-foreground max-w-md mx-auto">
        You can add your chapters yourself and start writing now.
      </p>
      <Link
        href={outlineOf(bookId)}
        className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md transition-colors inline-flex items-center"
      >
        Add chapters yourself
      </Link>
    </>
  );
}

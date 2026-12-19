import { render, screen } from '@testing-library/react';
import { BookWizardSteps } from '../BookWizardSteps';
import { NoChaptersPlaceholder } from '../NoChaptersPlaceholder';

const bookId = 'book-1388';
const base = '/dashboard/books/book-1388';
const ready = 'words '.repeat(29) + 'final';

function renderEmptyBook(summary?: string) {
  render(
    <>
      <BookWizardSteps bookId={bookId} summary={summary} chapterCount={0} />
      <NoChaptersPlaceholder bookId={bookId} summary={summary} />
    </>
  );
}

it.each([
  ['missing', undefined],
  ['blank', '   '],
  ['too few words', 'lengthy '.repeat(29)],
  ['too few characters', 'a '.repeat(30)],
  ['too long', ready + 'x'.repeat(2000)],
  ['unsupported script', ready + '漢'],
])('sends a book with a %s summary to its own summary editor', (_, summary) => {
  renderEmptyBook(summary);
  expect(screen.getByRole('link', { name: 'Complete Book Summary' }))
    .toHaveAttribute('href', `${base}/summary`);
  expect(screen.getByRole('link', { name: summary?.trim() ? 'Edit Book Summary' : 'Start with Book Summary' }))
    .toHaveAttribute('href', `${base}/summary`);
  expect(screen.queryByRole('link', { name: /generate/i })).not.toBeInTheDocument();
});

it('keeps the book ID in both generation links at the minimum valid length', () => {
  renderEmptyBook('word '.repeat(29) + 'final');
  for (const name of ['Generate TOC', 'Generate Table of Contents']) {
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', `${base}/generate-toc`);
  }
});

it.each([undefined, 'unfinished', ready])('keeps existing chapters editable with summary %s', summary => {
  render(<BookWizardSteps bookId={bookId} summary={summary} chapterCount={1} />);
  expect(screen.getByRole('link', { name: 'Edit TOC' })).toHaveAttribute('href', `${base}/edit-toc`);
  expect(screen.getByText(/Ready to write/)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /generate/i })).not.toBeInTheDocument();
});

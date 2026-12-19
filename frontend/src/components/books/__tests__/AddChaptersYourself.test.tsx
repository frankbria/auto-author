/** A way to add chapters by hand wherever the AI outline can stop someone (#1428). */
import { render, screen } from '@testing-library/react';
import { NoChaptersPlaceholder } from '../NoChaptersPlaceholder';
import ErrorDisplay from '@/components/toc/ErrorDisplay';
import NotReadyMessage from '@/components/toc/NotReadyMessage';

const outline = '/dashboard/books/book-1/edit-toc';
const retry = jest.fn();

it.each([
  ['no', undefined, 'Complete Book Summary'],
  ['a short', 'Too short.', 'Complete Book Summary'],
  ['a finished', 'words '.repeat(29) + 'final', 'Generate Table of Contents'],
])('offers it on a new book with %s summary, below the main button', (_, summary, main) => {
  render(<NoChaptersPlaceholder bookId="book-1" summary={summary} />);
  const [first, second] = screen.getAllByRole('link');
  expect(first).toHaveAccessibleName(main);
  expect(second).toHaveAccessibleName('Add them yourself');
  expect(second).toHaveAttribute('href', outline);
});

it('makes it the main button while AI is unavailable', () => {
  render(<ErrorDisplay bookId="book-1" error="The AI service is unavailable." onRetry={retry} statusCode={503} isOutage />);
  expect(screen.getByText('You can add your chapters yourself and start writing now.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Add chapters yourself' })).toHaveAttribute('href', outline);
});

it.each([
  ['AI usage limit reached', 429, 'AI usage limit reached: 50 requests per day. Resets at 00:00 UTC.'],
  ['Upgrade Required', 402, 'Your trial is used up.'],
  ['Something Went Wrong', 500, 'It failed.'],
])('offers it under "%s"', (heading, statusCode, error) => {
  render(<ErrorDisplay bookId="book-1" error={error} onRetry={retry} statusCode={statusCode} />);
  expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Add them yourself' })).toHaveAttribute('href', outline);
});

it('offers it when the summary needs more detail', () => {
  render(
    <NotReadyMessage
      bookId="book-1"
      onRetry={retry}
      readiness={{
        is_ready_for_toc: false, confidence_score: 0.2, analysis: '', suggestions: [],
        word_count: 5, character_count: 20, meets_minimum_requirements: false,
      }}
    />
  );
  expect(screen.getByRole('link', { name: 'Add them yourself' })).toHaveAttribute('href', outline);
});

/**
 * Chapters added by hand start empty, and need a title to be saved (#1428).
 *
 * "New Chapter" and "Description of the new chapter" used to be filled in as
 * text, so they were saved, given to the AI and printed in exports.
 */
import React, { Suspense } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '@/lib/auth-client';
import { bookClient } from '@/lib/api/bookClient';
import EditTOCPage from '../edit-toc/page';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/lib/auth-client');
jest.mock('@/lib/api/bookClient');
jest.mock('@/hooks/useTocSync', () => ({ triggerTocUpdateEvent: jest.fn() }));

const mockBookClient = bookClient as jest.Mocked<typeof bookClient>;

function fulfilledParams<T>(value: T): Promise<T> {
  const p = Promise.resolve(value) as Promise<T> & { status: string; value: T };
  p.status = 'fulfilled';
  p.value = value;
  return p;
}

const save = () => fireEvent.click(screen.getByRole('button', { name: /save & continue/i }));
const needsTitle = /needs a title/i;

beforeEach(async () => {
  jest.clearAllMocks();
  (useSession as jest.Mock).mockReturnValue({ data: { user: { id: 'u1' } } });
  mockBookClient.updateToc.mockResolvedValue(undefined as never);
  mockBookClient.getToc.mockResolvedValue({
    toc: { chapters: [], total_chapters: 0, estimated_pages: 0, structure_notes: '' }, version: 1,
  } as never);
  render(
    <Suspense fallback={null}>
      <EditTOCPage params={fulfilledParams({ bookId: 'book-1' })} />
    </Suspense>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Add First Chapter' }));
});

it('puts the cursor in an empty title, and saves no filler', async () => {
  const user = userEvent.setup();
  const title = screen.getByRole('textbox', { name: 'Chapter title' });
  expect(title).toHaveValue('');
  expect(title).toHaveFocus();
  await user.keyboard('One-to-ones');

  await user.click(screen.getByTitle('Add Subchapter'));
  expect(screen.getByRole('textbox', { name: 'Subchapter title' })).toHaveValue('');
  expect(screen.getByRole('textbox', { name: 'Subchapter title' })).toHaveFocus();
  await user.keyboard('Why they matter');
  save();

  await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalledTimes(1));
  const { chapters } = mockBookClient.updateToc.mock.calls[0][1] as {
    chapters: { title: string; description: string; subchapters: { title: string; description: string }[] }[];
  };
  expect(chapters).toHaveLength(1);
  expect(chapters[0]).toMatchObject({ title: 'One-to-ones', description: '' });
  expect(chapters[0].subchapters).toMatchObject([{ title: 'Why they matter', description: '' }]);
});

it('does not save a chapter without a title, and says which one', async () => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Chapter title' }), { target: { value: 'One-to-ones' } });
  fireEvent.click(screen.getByRole('button', { name: /add chapter/i }));
  fireEvent.click(screen.getAllByTitle('Add Subchapter')[0]);
  expect(screen.queryByText(needsTitle)).not.toBeInTheDocument();
  const [first, second] = screen.getAllByRole('textbox', { name: 'Chapter title' });
  const nested = screen.getByRole('textbox', { name: 'Subchapter title' });
  fireEvent.change(second, { target: { value: '   ' } });
  save();

  expect(mockBookClient.updateToc).not.toHaveBeenCalled();
  expect(first).toBeValid();
  expect(nested).toBeInvalid();
  expect(nested).toHaveAccessibleDescription(/this subchapter needs a title/i);
  expect(second).toHaveAccessibleDescription(/this chapter needs a title/i);
  expect(nested).toHaveFocus(); // the first one on the page

  // Each message goes as its title is typed, and then the save goes through.
  fireEvent.change(nested, { target: { value: 'Why they matter' } });
  expect(nested).toBeValid();
  expect(second).toBeInvalid();
  fireEvent.change(second, { target: { value: 'Delegating' } });
  expect(screen.queryByText(needsTitle)).not.toBeInTheDocument();
  save();
  await waitFor(() => expect(mockBookClient.updateToc).toHaveBeenCalledTimes(1));
});

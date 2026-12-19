/**
 * Once the free trial's draft chapter is used, another chapter says it needs Pro
 * before anyone answers its questions (#1418). The real editor, questions tab
 * and draft dialog; only bookClient is stubbed, at its method boundary.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChapterEditor } from '../ChapterEditor';
import bookClient from '@/lib/api/bookClient';

jest.unmock('@tiptap/react');
jest.unmock('@tiptap/starter-kit');
jest.unmock('@tiptap/extension-placeholder');
jest.unmock('@tiptap/extension-character-count');

jest.mock('@/lib/api/bookClient');
jest.mock('../StyleTransformer', () => ({ StyleTransformer: () => null }));

const client = bookClient as jest.Mocked<typeof bookClient>;
const QUESTION = {
  id: 'q1', chapter_id: 'c2', question_text: 'Who is this chapter for?', question_type: 'theme', difficulty: 'easy',
  category: 'c', order: 1, generated_at: '2026-12-19T00:00:00Z', metadata: { suggested_response_length: '100' },
};
const TITLE = "You've used your trial chapter";
const BILLING = '/dashboard/settings?tab=billing';
const pointer = () => screen.queryByRole('button', { name: 'Answer questions about this chapter' });
const generate = () => screen.queryByRole('button', { name: /generate.*questions/i });

async function open({ needsPro, questions = [] }: { needsPro: boolean; questions?: unknown[] }) {
  client.chapterNeedsPro.mockResolvedValue(needsPro);
  client.getChapterContent.mockResolvedValue({ content: '' } as never);
  client.getChapterQuestions.mockResolvedValue({ questions, total: questions.length, page: 1, pages: 1 } as never);
  client.getChapterQuestionProgress.mockResolvedValue({ total: 4, completed: 3, in_progress: 0, progress: 0.75, status: 'in-progress' } as never);
  client.getChapterQAResponses.mockResolvedValue({ responses: [] } as never);
  render(<ChapterEditor bookId="b" chapterId="c2" chapterTitle="Two" />);
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeInTheDocument());
  await act(async () => {});
  return userEvent.setup();
}
const openQuestions = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('tab', { name: 'Interview Questions' }));

describe('a chapter the trial does not cover', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
  });

  it('replaces the generate form with the message, and can send them to write it', async () => {
    const user = await open({ needsPro: true });
    await openQuestions(user);

    expect(await screen.findByRole('heading', { name: TITLE })).toBeInTheDocument();
    expect(generate()).toBeNull();
    expect(screen.getByRole('link', { name: 'Upgrade to Pro' })).toHaveAttribute('href', BILLING);

    await user.click(screen.getByRole('button', { name: 'Write it myself' }));
    const tab = screen.getByRole('tab', { name: 'Chapter Editor' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveFocus();
  });

  it('keeps questions and answers, and says the draft needs Pro', async () => {
    const user = await open({ needsPro: true, questions: [QUESTION] });
    await openQuestions(user);

    expect(await screen.findByText('Who is this chapter for?')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeEnabled();
    expect(await screen.findByText('Your answers are saved. Drafting this chapter needs Pro.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Upgrade to Pro' })).toHaveAttribute('href', BILLING);
    expect(screen.queryByText('Ready to generate draft')).toBeNull();
    expect(screen.queryByRole('button', { name: /generate draft from answers|regenerate all|generate a new question/i })).toBeNull();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('gives the same answer from the toolbar, and has no pointer to the questions', async () => {
    const user = await open({ needsPro: true });
    expect(pointer()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Generate AI Draft' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: TITLE })).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Upgrade to Pro' })).toHaveAttribute('href', BILLING);
    expect(within(dialog).queryByRole('button', { name: /add question/i })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Write it myself' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes back to normal when an outage gives the chapter back, or they upgrade in another tab', async () => {
    const user = await open({ needsPro: true });
    await openQuestions(user);
    await screen.findByRole('heading', { name: TITLE });

    client.chapterNeedsPro.mockResolvedValue(false);
    act(() => { window.dispatchEvent(new Event('focus')); });

    await waitFor(() => expect(generate()).toBeInTheDocument());
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('asks again after a refused request, for a page opened before the chapter was used', async () => {
    const user = await open({ needsPro: false });
    await openQuestions(user);
    await waitFor(() => expect(generate()).toBeEnabled());
    client.chapterNeedsPro.mockResolvedValue(true);
    client.generateChapterQuestions.mockRejectedValue(Object.assign(new Error('Pro'), { statusCode: 402 }));

    await user.click(generate()!);

    expect(await screen.findByRole('heading', { name: TITLE })).toBeInTheDocument();
  });

  it('asks again when a draft request ends, whichever way', async () => {
    client.generateChapterDraftWithErrorHandling.mockResolvedValue({ error: 'down' } as never);
    const user = await open({ needsPro: false });
    client.generateChapterDraftWithErrorHandling.mockResolvedValue({ error: 'down' } as never);
    const asked = client.chapterNeedsPro.mock.calls.length;

    await user.click(screen.getByRole('button', { name: 'Generate AI Draft' }));
    await user.type((await screen.findAllByPlaceholderText('Your answer...'))[0], 'An answer');
    await user.click(screen.getByRole('button', { name: /^generate draft$/i }));

    await waitFor(() => expect(client.chapterNeedsPro.mock.calls.length).toBeGreaterThan(asked));
  });
});

describe('every other chapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.clear();
  });

  it('is unchanged', async () => {
    const user = await open({ needsPro: false });
    expect(pointer()).toBeInTheDocument();
    await openQuestions(user);
    await waitFor(() => expect(generate()).toBeInTheDocument());
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('does not offer the form until it knows, and offers it if the answer never comes', async () => {
    let fail!: (error: Error) => void;
    client.chapterNeedsPro.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    client.getChapterContent.mockResolvedValue({ content: '' } as never);
    client.getChapterQuestions.mockResolvedValue({ questions: [], total: 0, page: 1, pages: 1 } as never);
    render(<ChapterEditor bookId="b" chapterId="c1" chapterTitle="One" />);
    await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeInTheDocument());
    await openQuestions(userEvent.setup());
    await act(async () => {});
    expect(generate()).toBeNull();

    await act(async () => fail(new Error('offline')));
    await waitFor(() => expect(generate()).toBeInTheDocument());
  });
});

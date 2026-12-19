/**
 * What the page reports of a writer's progress milestones (#1385): a draft that
 * was really on screen, a trial notice that was, and the save that holds a draft.
 * The real editor, questions tab and draft dialogs; bookClient and fetch are
 * stubbed, and jsdom has no IntersectionObserver, so these tests say what is seen.
 */
import * as Sentry from '@sentry/nextjs';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/react';
import { ChapterEditor } from '@/components/chapters/ChapterEditor';
import { resetNewDraftsForTests } from '@/components/chapters/chapterContentSave';
import bookClient from '@/lib/api/bookClient';
import { reportDraftSeen, resetMilestonesForTests } from '@/lib/api/milestones';

jest.unmock('@tiptap/react');
jest.unmock('@tiptap/starter-kit');
jest.unmock('@tiptap/extension-placeholder');
jest.unmock('@tiptap/extension-character-count');
jest.mock('@/lib/api/bookClient');
jest.mock('@/components/chapters/StyleTransformer', () => ({ StyleTransformer: () => null }));

const client = bookClient as jest.Mocked<typeof bookClient>;
const DRAFT = '<p>A drafted paragraph.</p>';
const QUESTION = {
  id: 'q1', chapter_id: 'c1', question_text: 'Who is this for?', question_type: 'theme', difficulty: 'easy',
  category: 'c', order: 1, generated_at: '2026-12-19T00:00:00Z', metadata: { suggested_response_length: '100' },
};

// Every element being watched, and the word that it came into view.
const watched = new Map<Element, () => void>();
class FakeObserver {
  private element?: Element;
  constructor(private callback: IntersectionObserverCallback) {}
  observe(element: Element) {
    this.element = element;
    const tell = (isIntersecting: boolean) =>
      this.callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    watched.set(element, () => tell(true));
    tell(false); // a real one always answers once, seen or not
  }
  unobserve() {}
  disconnect() {
    if (this.element) watched.delete(this.element);
  }
}
const comesIntoView = (text: string | RegExp) =>
  act(async () => {
    const shown = screen.getByText(text);
    for (const [element, see] of [...watched]) if (element.contains(shown)) see();
  });

const fetchMock = jest.fn();
const reports = () =>
  fetchMock.mock.calls.map(([url, init]) => [String(url).split('/api/v1')[1], init.body]);
const PREVIEW = ['/users/me/milestones', '{"step":"preview"}'];

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.clear();
  sessionStorage.clear();
  watched.clear();
  resetMilestonesForTests();
  resetNewDraftsForTests();
  global.fetch = fetchMock.mockResolvedValue({ ok: true, status: 204 });
  window.IntersectionObserver = FakeObserver as unknown as typeof IntersectionObserver;
  client.getChapterContent.mockResolvedValue({ content: '<p>Mine</p>' } as never);
  client.getChapterQuestionProgress.mockResolvedValue({ total: 4, completed: 3, in_progress: 0, progress: 0.75, status: 'in-progress' } as never);
  client.getChapterQAResponses.mockResolvedValue({
    responses: ['a', 'b', 'c'].map((id) => ({ question: id, answer: 'An answer', questionId: id, status: 'completed' })),
  } as never);
  client.saveChapterContent.mockResolvedValue({ last_modified: 'now' } as never);
});

async function open({ needsPro = false, questions = [QUESTION] as unknown[], draft = DRAFT } = {}) {
  client.chapterNeedsPro.mockResolvedValue(needsPro);
  client.getChapterQuestions.mockResolvedValue({ questions, total: questions.length, page: 1, pages: 1 } as never);
  client.generateChapterDraftWithErrorHandling.mockResolvedValue({
    data: { draft, metadata: { word_count: 3, estimated_reading_time: 1, writing_style: 'conversational' }, suggestions: [] },
  } as never);
  const view = render(<ChapterEditor bookId="b" chapterId="c1" chapterTitle="One" />);
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toHaveTextContent('Mine'));
  return { user: userEvent.setup(), view };
}
type User = ReturnType<typeof userEvent.setup>;

async function draftFromToolbar(user: User) {
  await user.click(screen.getByRole('button', { name: 'Generate AI Draft' }));
  await waitFor(() => expect(screen.getByRole('button', { name: /^generate draft$/i })).toBeEnabled());
  await user.click(screen.getByRole('button', { name: /^generate draft$/i }));
}
async function draftFromInterview(user: User) {
  await user.click(screen.getByRole('tab', { name: 'Interview Questions' }));
  await user.click(await screen.findByRole('button', { name: 'Generate Draft from Answers' }));
  await user.click(screen.getByRole('button', { name: /^generate draft$/i }));
}
const PLACES = [['toolbar', draftFromToolbar], ['interview', draftFromInterview]] as const;

describe.each(PLACES)('a draft from the %s', (_, generate) => {
  it('is reported once it is on screen, with nothing about the writing', async () => {
    const { user } = await open();
    await generate(user);
    await screen.findByText('A drafted paragraph.');
    expect(reports()).toEqual([]); // generated, not seen yet

    await comesIntoView('A drafted paragraph.');
    expect(reports()).toEqual([PREVIEW]);
  });

  it('is not reported while the writer is in another tab, only once they are back', async () => {
    const { user } = await open();
    await generate(user);
    await screen.findByText('A drafted paragraph.');
    const tab = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await comesIntoView('A drafted paragraph.');
    expect(reports()).toEqual([]);

    tab.mockRestore();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await comesIntoView('A drafted paragraph.');
    expect(reports()).toEqual([PREVIEW]);
  });

  it('is not reported when it has no text', async () => {
    const { user } = await open({ draft: '<p> </p>' });
    await generate(user);
    await screen.findByRole('button', { name: 'Use This Draft' });
    await act(async () => { for (const see of [...watched.values()]) see(); });
    expect(reports()).toEqual([]);
  });

  it('is marked on the save that holds it, and on no later one', async () => {
    const { user, view } = await open();
    await generate(user);
    await user.click(await screen.findByRole('button', { name: 'Use This Draft' }));
    view.unmount(); // leaving saves at once
    await waitFor(() => expect(client.saveChapterContent).toHaveBeenCalledTimes(1));
    const [, , html, , options] = client.saveChapterContent.mock.calls[0];
    expect(html).toContain('A drafted paragraph.');
    expect(options).toMatchObject({ hasNewDraft: true });
  });
});

describe('the save after using a draft', () => {
  const editor = () => (document.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor;
  const marks = () => client.saveChapterContent.mock.calls.map(([, , , , options]) => options?.hasNewDraft);
  const edit = (text: string) => act(async () => { editor().commands.insertContent(text); });
  const save = async (user: User) => {
    const before = client.saveChapterContent.mock.calls.length;
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(client.saveChapterContent.mock.calls.length).toBeGreaterThan(before));
    await act(async () => {});
  };

  it('is not marked for the writer’s own words', async () => {
    const { user } = await open();
    await edit(' typed');
    await save(user);
    expect(marks()).toEqual([undefined]);
  });

  const useDraft = async (user: User) => {
    await draftFromToolbar(user);
    await user.click(await screen.findByRole('button', { name: 'Use This Draft' }));
  };

  it('is not marked when the draft was undone and something else typed', async () => {
    const { user } = await open();
    await useDraft(user);
    await act(async () => { editor().commands.undo(); });
    expect(editor().getText()).not.toContain('drafted');
    await edit(' typed');
    await save(user);
    expect(marks()).toEqual([undefined]);
  });

  it('is marked when the draft was undone and redone', async () => {
    const { user } = await open();
    await useDraft(user);
    await act(async () => { editor().commands.undo(); });
    await act(async () => { editor().commands.redo(); });
    await save(user);
    expect(marks()).toEqual([true]);
  });

  it('is not marked when the draft was written over', async () => {
    const { user } = await open();
    await useDraft(user);
    await act(async () => { editor().commands.setContent('<p>All my own words</p>'); });
    await save(user);
    expect(marks()).toEqual([undefined]);
  });

  it('is marked when only part of the draft was kept', async () => {
    const sentence = 'One two three four five six seven eight nine ten eleven twelve thirteen.';
    const { user } = await open({ draft: `<p>${sentence}</p><p>Cut this part &amp; that.</p>` });
    await useDraft(user);
    await act(async () => { editor().commands.setContent(`<p>Mine</p><p>${sentence} And more.</p>`); });
    await save(user);
    expect(marks()).toEqual([true]);
  });

  it('is marked when it restores a draft that could not be saved before a reload', async () => {
    const first = await open();
    await useDraft(first.user);
    client.saveChapterContent.mockRejectedValueOnce(new Error('offline'));
    first.view.unmount();
    await waitFor(() => expect(localStorage.getItem('chapter-backup-b-c1')).toContain('"hasNewDraft":true'));

    resetNewDraftsForTests(); // what a reload forgets
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: /restore/i }));
    await save(user);
    expect(marks()).toEqual([true, true]);
  });

  it('is marked again after a failure, and not once one has worked', async () => {
    const { user } = await open();
    await draftFromToolbar(user);
    await user.click(await screen.findByRole('button', { name: 'Use This Draft' }));
    client.saveChapterContent.mockRejectedValueOnce(new Error('offline'));
    await save(user);
    await save(user);
    await edit(' typed');
    await save(user);
    expect(marks()).toEqual([true, true, undefined]);
  });
});

describe('the trial notice', () => {
  const NOTICE = ['/books/b/chapters/c1/trial/seen', undefined];

  it.each([
    ['in place of the questions', [], "You've used your trial chapter"],
    ['beside finished answers', [QUESTION], /Drafting this chapter needs Pro/],
  ])('is reported once on screen %s', async (_, questions, text) => {
    const { user } = await open({ needsPro: true, questions });
    expect(reports()).toEqual([]);
    await user.click(screen.getByRole('tab', { name: 'Interview Questions' }));
    await screen.findByText(text);
    expect(reports()).toEqual([]); // there, but not in view

    await comesIntoView(text);
    expect(reports()).toEqual([NOTICE]);
  });

  it('is reported from the toolbar’s dialog', async () => {
    const { user } = await open({ needsPro: true });
    await user.click(screen.getByRole('button', { name: 'Generate AI Draft' }));
    await comesIntoView("You've used your trial chapter");
    expect(reports()).toEqual([NOTICE]);
  });

  it('is not there to report while the page is still asking, or when the trial covers the chapter', async () => {
    const { user } = await open();
    client.chapterNeedsPro.mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole('tab', { name: 'Interview Questions' }));
    await act(async () => { for (const see of [...watched.values()]) see(); });
    expect(reports()).toEqual([]);
  });
});

describe('a report that fails', () => {
  it('goes to Sentry once and nowhere else', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: false, status: 500 });
    expect(reportDraftSeen()).toBeUndefined();
    reportDraftSeen();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('is not a fault when the session ended or the writer is too quick', async () => {
    for (const status of [401, 403, 429]) {
      fetchMock.mockResolvedValueOnce({ ok: false, status });
      reportDraftSeen();
    }
    await act(async () => {});
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('changes nothing in a browser that cannot tell what is on screen', async () => {
    delete (window as Partial<Window & typeof globalThis>).IntersectionObserver;
    const { user } = await open();
    await draftFromToolbar(user);
    expect(await screen.findByText('A drafted paragraph.')).toBeInTheDocument();
    expect(reports()).toEqual([]);
  });
});

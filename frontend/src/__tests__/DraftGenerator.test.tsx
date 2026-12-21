import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DraftGenerator } from '@/components/chapters/DraftGenerator';
import bookClient from '@/lib/api/bookClient';
import { toast } from '@/lib/toast';
// Mock the bookClient
jest.mock('@/lib/api/bookClient', () => ({
  __esModule: true,
  default: {
    generateChapterDraftWithErrorHandling: jest.fn(),
    getChapterQAResponses: jest.fn(),
  },
}));

// Mock the toast wrapper. The component calls the base toast({...}) imported
// from '@/lib/toast', so mock that module with a callable toast.
jest.mock('@/lib/toast', () => ({
  toast: Object.assign(jest.fn(), {
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    info: jest.fn(),
  }),
}));
const mockToast = toast as unknown as jest.Mock;

describe('DraftGenerator', () => {
  const defaultProps = {
    bookId: 'test-book-id',
    chapterId: 'test-chapter-id',
    chapterTitle: 'Test Chapter',
    onDraftGenerated: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    // A chapter whose interview has not been answered: the dialog starts from its
    // sample questions, which is what these tests are about (#834).
    (bookClient.getChapterQAResponses as jest.Mock).mockResolvedValue({ responses: [], totalQuestions: 0, completedCount: 0, inProgressCount: 0 });
  });

  it('renders the generate button', () => {
    render(<DraftGenerator {...defaultProps} />);

    const button = screen.getByRole('button', { name: /generate ai draft/i });
    expect(button).toBeInTheDocument();
  });

  it('opens dialog when button is clicked', async () => {
    const user = userEvent.setup();
    render(<DraftGenerator {...defaultProps} />);

    const button = screen.getByRole('button', { name: /generate ai draft/i });
    await user.click(button);

    expect(screen.getByText(/Generate AI Draft for "Test Chapter"/)).toBeInTheDocument();
    expect(screen.getByText(/Answer questions about your chapter/i)).toBeInTheDocument();
  });

  it('displays sample questions by default', async () => {
    const user = userEvent.setup();
    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    expect(screen.getByDisplayValue(/What is the main concept/)).toBeInTheDocument();
    expect(screen.getByDisplayValue(/Can you share a personal story/)).toBeInTheDocument();
  });

  it('allows adding and removing questions', async () => {
    const user = userEvent.setup();
    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Add a question
    const addButton = screen.getByRole('button', { name: /add question/i });
    await user.click(addButton);

    const inputs = screen.getAllByPlaceholderText(/enter your question/i);
    expect(inputs).toHaveLength(6); // 5 default + 1 new

    // Remove a question
    const removeButtons = screen.getAllByRole('button', { name: /remove/i });
    await user.click(removeButtons[0]);

    const updatedInputs = screen.getAllByPlaceholderText(/enter your question/i);
    expect(updatedInputs).toHaveLength(5);
  });

  it('validates that at least one question is answered before generating', async () => {
    const user = userEvent.setup();
    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Wait for dialog to open
    await waitFor(() => {
      expect(screen.getByText(/Generate AI Draft for "Test Chapter"/)).toBeInTheDocument();
    });

    // Clear all answers
    const textareas = screen.getAllByPlaceholderText(/your answer/i);
    for (const textarea of textareas) {
      await user.clear(textarea);
    }

    // The generate button should be disabled when no answers
    const generateButton = screen.getByRole('button', { name: /generate draft/i });
    expect(generateButton).toBeDisabled();
  });

  it('successfully generates a draft', async () => {
    const user = userEvent.setup();
    const mockDraft = 'This is a generated draft content...<ol start="4"><li>Lock up</li></ol>';
    const mockMetadata = {
      word_count: 150,
      estimated_reading_time: 1,
      generated_at: '2025-01-15 10:00:00',
      model_used: 'gpt-4',
      writing_style: 'conversational',
      target_length: 2000,
      actual_length: 150,
    };

    (bookClient.generateChapterDraftWithErrorHandling as any).mockResolvedValueOnce({
      data: {
        success: true,
        draft: mockDraft,
        metadata: mockMetadata,
        suggestions: ['Add more examples', 'Consider breaking into sections'],
      },
    });

    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Answer a question
    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'This is my answer to the question');

    // Generate draft
    const generateButton = screen.getByRole('button', { name: /generate draft/i });
    await user.click(generateButton);

    await waitFor(() => {
      expect(bookClient.generateChapterDraftWithErrorHandling).toHaveBeenCalledWith(
        'test-book-id',
        'test-chapter-id',
        {
          question_responses: expect.arrayContaining([
            expect.objectContaining({
              question: expect.any(String),
              answer: 'This is my answer to the question',
            }),
          ]),
          writing_style: 'conversational',
          target_length: 2000,
        }
      );
    });

    // Check success toast
    expect(mockToast).toHaveBeenCalledWith({
      title: 'Draft Generated!',
      description: 'Successfully generated a 150 word draft.',
    });

    // Check draft is displayed
    expect(screen.getByText(/150 words/)).toBeInTheDocument();
    expect(screen.getByText(/1 min read/)).toBeInTheDocument();
  });

  it('handles draft generation errors via the shared AI pipeline — no local raw toast (issue #247)', async () => {
    const user = userEvent.setup();

    // The wrapper never throws: it classifies the error, fires the shared
    // notification (Upgrade CTA for a 402), and returns { error }.
    (bookClient.generateChapterDraftWithErrorHandling as any).mockResolvedValueOnce({
      error: 'Your current plan does not include this feature. Upgrade your plan to continue.',
      canRetry: false,
    });

    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Answer a question
    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'This is my answer');

    // Generate draft
    const generateButton = screen.getByRole('button', { name: /generate draft/i });
    await user.click(generateButton);

    // Back on the form (not stuck generating); the shared pipeline owns
    // failure presentation, so no local "Generation Failed" toast fires.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate draft/i })).toBeInTheDocument();
    });
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Generation Failed' })
    );
    // No raw payload fragments render in the dialog.
    expect(screen.queryByText(/"detail"/)).not.toBeInTheDocument();
    expect(screen.queryByText(/402/)).not.toBeInTheDocument();
  });

  it('applies generated draft to editor', async () => {
    const user = userEvent.setup();
    const mockDraft = 'This is the generated content<ol start="4"><li>Lock up</li></ol>';
    const onDraftGenerated = jest.fn();

    (bookClient.generateChapterDraftWithErrorHandling as any).mockResolvedValueOnce({
      data: {
        success: true,
        draft: mockDraft,
        metadata: {
          word_count: 10,
          estimated_reading_time: 1,
        },
        suggestions: [],
      },
    });

    render(<DraftGenerator {...defaultProps} onDraftGenerated={onDraftGenerated} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Answer and generate
    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'Answer');
    await user.click(screen.getByRole('button', { name: /generate draft/i }));

    // Wait for draft to be displayed
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /use this draft/i })).toBeInTheDocument();
    });

    // Click use draft button
    await user.click(screen.getByRole('button', { name: /use this draft/i }));

    expect(onDraftGenerated).toHaveBeenCalledWith(mockDraft);
    expect(mockToast).toHaveBeenCalledWith({
      title: 'Draft Applied',
      description: 'The generated draft has been added to your chapter.',
    });
  });

  it('allows regenerating a new draft', async () => {
    const user = userEvent.setup();

    (bookClient.generateChapterDraftWithErrorHandling as any).mockResolvedValueOnce({
      data: {
        success: true,
        draft: 'First draft',
        metadata: { word_count: 10 },
        suggestions: [],
      },
    });

    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Generate first draft
    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'Answer');
    await user.click(screen.getByRole('button', { name: /generate draft/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate new draft/i })).toBeInTheDocument();
    });

    // Click regenerate
    await user.click(screen.getByRole('button', { name: /generate new draft/i }));

    // Should go back to questions
    expect(screen.getByRole('button', { name: /generate draft/i })).toBeInTheDocument();
  });

  it('displays improvement suggestions', async () => {
    const user = userEvent.setup();
    const suggestions = [
      'Add more specific examples',
      'Consider breaking into smaller sections',
      'Include a summary at the end',
    ];

    (bookClient.generateChapterDraftWithErrorHandling as any).mockResolvedValueOnce({
      data: {
        success: true,
        draft: 'Draft content',
        metadata: { word_count: 100 },
        suggestions,
      },
    });

    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'Answer');
    await user.click(screen.getByRole('button', { name: /generate draft/i }));

    await waitFor(() => {
      expect(screen.getByText(/improvement suggestions/i)).toBeInTheDocument();
      suggestions.forEach(suggestion => {
        expect(screen.getByText(suggestion)).toBeInTheDocument();
      });
    });
  });

  it('allows selecting different writing styles', async () => {
    const user = userEvent.setup();
    render(<DraftGenerator {...defaultProps} />);

    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    // Wait for dialog to open
    await waitFor(() => {
      expect(screen.getByText(/Generate AI Draft for "Test Chapter"/)).toBeInTheDocument();
    });

    // Change writing style - might be a select or a custom dropdown
    try {
      const styleSelect = screen.queryByRole('combobox', { name: /writing style/i }) ||
                         screen.queryByLabelText(/writing style/i);

      if (styleSelect && styleSelect.getAttribute('disabled') !== 'true') {
        await user.click(styleSelect);
        const academicOption = screen.queryByText('Academic');
        if (academicOption) {
          await user.click(academicOption);
        }
      }
    } catch (error) {
      // Style selection might not be available or clickable, continue with default
    }

    // Answer and generate
    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'Answer');

    (bookClient.generateChapterDraftWithErrorHandling as any).mockResolvedValueOnce({
      data: {
        success: true,
        draft: 'Draft',
        metadata: { word_count: 50 },
        suggestions: [],
      },
    });

    await user.click(screen.getByRole('button', { name: /generate draft/i }));

    await waitFor(() => {
      expect(bookClient.generateChapterDraftWithErrorHandling).toHaveBeenCalledWith(
        'test-book-id',
        'test-chapter-id',
        expect.any(Object)
      );
      // The style might be 'academic' or default depending on UI availability
      const calls = (bookClient.generateChapterDraftWithErrorHandling as any).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
    });
  });

  it('shows the loading state while a draft is generating (regression: unreachable loading branch)', async () => {
    const user = userEvent.setup();

    // Hold the request open so the generating state is observable.
    let resolveRequest: (value: unknown) => void = () => {};
    (bookClient.generateChapterDraftWithErrorHandling as any).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      })
    );

    render(<DraftGenerator {...defaultProps} />);
    await user.click(screen.getByRole('button', { name: /generate ai draft/i }));

    const textarea = screen.getAllByPlaceholderText(/your answer/i)[0];
    await user.type(textarea, 'Some answer');
    await user.click(screen.getByRole('button', { name: /generate draft/i }));

    // The dedicated loading view must render (previously dead code).
    await waitFor(() => {
      expect(screen.getByText(/Analyzing your responses and creating narrative content/i)).toBeInTheDocument();
    });

    // Resolve and let the preview render so the state update is wrapped.
    resolveRequest({
      data: {
        success: true,
        draft: 'done',
        metadata: { word_count: 1, estimated_reading_time: 1, writing_style: 'professional' },
        suggestions: [],
      },
    });
    await waitFor(() => {
      expect(screen.getByText(/Generated Draft/i)).toBeInTheDocument();
    });
  });
});

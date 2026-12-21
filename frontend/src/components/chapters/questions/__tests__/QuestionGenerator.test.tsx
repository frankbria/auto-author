/**
 * Tests for QuestionGenerator component.
 * Covers: rendering, handleGenerate, toggleQuestionType (add/remove),
 * setShowAdvancedOptions toggle, setQuestionCount (slider),
 * handleGenerate with focus types, error display, and button states.
 */

import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import QuestionGenerator from '../QuestionGenerator';
import { QuestionType } from '@/types/chapter-questions';

// ---------------------------------------------------------------------------
// Mocks for complex Radix UI components
// ---------------------------------------------------------------------------

// Mock Slider to use a native input so we can fireEvent.change on it
jest.mock('@/components/ui/slider', () => ({
  Slider: ({ onValueChange, value, min, max, step, id }: any) => (
    <input
      type="range"
      id={id}
      data-testid="question-count-slider"
      defaultValue={value?.[0]}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onValueChange?.([Number(e.target.value)])}
    />
  ),
}));

// Mock Tooltip to avoid portal rendering issues in jsdom
jest.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipProvider: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children, asChild }: any) =>
    asChild ? children : <span>{children}</span>,
  TooltipContent: ({ children }: any) => <div role="tooltip">{children}</div>,
}));

// Mock Checkbox to render a native checkbox for simpler interaction
jest.mock('@/components/ui/checkbox', () => {
  const React = require('react');
  const Checkbox = React.forwardRef(
    ({ onCheckedChange, checked, id, className, ...props }: any, ref: any) => (
      <input
        ref={ref}
        type="checkbox"
        id={id}
        checked={checked ?? false}
        onChange={(e) => onCheckedChange?.(e.target.checked)}
        {...props}
      />
    )
  );
  Checkbox.displayName = 'Checkbox';
  return { Checkbox };
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const defaultProps = {
  bookId: 'book-1',
  chapterId: 'ch-1',
  onGenerate: jest.fn().mockResolvedValue(undefined),
  isGenerating: false,
  error: null,
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

describe('QuestionGenerator - rendering', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders the card description', () => {
    render(<QuestionGenerator {...defaultProps} />);
    // CardDescription is unique; avoids ambiguity with the Generate button text
    expect(screen.getByText(/Generate tailored questions/i)).toBeInTheDocument();
  });

  it('renders the Generate Interview Questions button', () => {
    render(<QuestionGenerator {...defaultProps} />);
    expect(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    ).toBeInTheDocument();
  });

  it('renders the question count label', () => {
    render(<QuestionGenerator {...defaultProps} />);
    expect(screen.getByText(/Number of questions:/)).toBeInTheDocument();
  });

  it('renders the slider', () => {
    render(<QuestionGenerator {...defaultProps} />);
    const slider = screen.getByTestId('question-count-slider');
    expect([slider.getAttribute('min'), slider.getAttribute('max')]).toEqual(['3', '12']);
  });

  it('does not render advanced options by default', () => {
    render(<QuestionGenerator {...defaultProps} />);
    expect(screen.queryByText('Question Focus (optional)')).not.toBeInTheDocument();
  });

  it('renders error message when error prop is set', () => {
    render(<QuestionGenerator {...defaultProps} error="Failed to generate" />);
    expect(screen.getByText('Failed to generate')).toBeInTheDocument();
  });

  it('keeps the "Generate" label after an error that a retry cannot change (#855)', () => {
    render(<QuestionGenerator {...defaultProps} error="Your plan does not include this feature." canRetry={false} />);
    expect(screen.queryByRole('button', { name: /Retry/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Generate Interview Questions/i })).toBeInTheDocument();
  });

  it('renders "Retry" button text when error is present', () => {
    render(<QuestionGenerator {...defaultProps} error="An error occurred" />);
    expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
  });

  it('renders loading state when isGenerating is true', () => {
    render(<QuestionGenerator {...defaultProps} isGenerating={true} />);
    expect(screen.getByText('Generating Questions...')).toBeInTheDocument();
  });

  it('generate button is disabled when isGenerating', () => {
    render(<QuestionGenerator {...defaultProps} isGenerating={true} />);
    expect(
      screen.getByRole('button', { name: /Generating Questions/i })
    ).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// handleGenerate
// ---------------------------------------------------------------------------

describe('QuestionGenerator - handleGenerate', () => {
  beforeEach(() => jest.clearAllMocks());

  it('calls onGenerate with default count=10 when Generate button clicked', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    await waitFor(() => {
      expect(onGenerate).toHaveBeenCalledTimes(1);
    });
    // Six by default (#1453), no focus
    expect(onGenerate).toHaveBeenCalledWith(6, undefined);
  });

  it('passes selected focus types to onGenerate when some are checked', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    // Show advanced options to reveal checkboxes
    fireEvent.click(screen.getByText(/Show Advanced Options/i));

    // Check the CHARACTER checkbox
    const characterCheckbox = screen.getByRole('checkbox', { name: /People/i });
    fireEvent.click(characterCheckbox);

    // Generate
    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    await waitFor(() => {
      expect(onGenerate).toHaveBeenCalledWith(6, [QuestionType.CHARACTER]);
    });
  });

  it('passes no focus types to onGenerate when none are checked (undefined)', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    await waitFor(() => {
      expect(onGenerate).toHaveBeenCalledWith(6, undefined);
    });
  });
});

// ---------------------------------------------------------------------------
// toggleQuestionType
// ---------------------------------------------------------------------------

describe('QuestionGenerator - toggleQuestionType', () => {
  beforeEach(() => jest.clearAllMocks());

  it('adds a question type to focusTypes when checkbox is checked', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    // Reveal advanced options
    fireEvent.click(screen.getByText(/Show Advanced Options/i));

    const plotCheckbox = screen.getByRole('checkbox', { name: /How you do it/i });
    fireEvent.click(plotCheckbox);

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    await waitFor(() => {
      expect(onGenerate).toHaveBeenCalledWith(6, [QuestionType.PLOT]);
    });
  });

  it('removes a question type from focusTypes when checkbox is unchecked', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    fireEvent.click(screen.getByText(/Show Advanced Options/i));

    const plotCheckbox = screen.getByRole('checkbox', { name: /How you do it/i });

    // Check then uncheck
    fireEvent.click(plotCheckbox); // adds PLOT
    fireEvent.click(plotCheckbox); // removes PLOT

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    // focus types is empty → undefined is passed
    await waitFor(() => {
      expect(onGenerate).toHaveBeenCalledWith(6, undefined);
    });
  });

  it('can select multiple question types simultaneously', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    fireEvent.click(screen.getByText(/Show Advanced Options/i));

    fireEvent.click(screen.getByRole('checkbox', { name: /People/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Your opinion/i }));

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    await waitFor(() => {
      const [, focus] = onGenerate.mock.calls[0];
      expect(focus).toContain(QuestionType.CHARACTER);
      expect(focus).toContain(QuestionType.THEME);
    });
  });
});

// ---------------------------------------------------------------------------
// setShowAdvancedOptions
// ---------------------------------------------------------------------------

describe('QuestionGenerator - advanced options toggle', () => {
  beforeEach(() => jest.clearAllMocks());

  it('clicking "Show Advanced Options" reveals the focus choice, and no difficulty (#1453)', () => {
    render(<QuestionGenerator {...defaultProps} />);

    fireEvent.click(screen.getByText(/Show Advanced Options/i));

    expect(screen.queryByText(/difficulty/i)).not.toBeInTheDocument();
    expect(screen.getByText('Question Focus (optional)')).toBeInTheDocument();
  });

  it('clicking "Hide Advanced Options" hides the advanced section', () => {
    render(<QuestionGenerator {...defaultProps} />);

    fireEvent.click(screen.getByText(/Show Advanced Options/i));
    expect(screen.getByText('Question Focus (optional)')).toBeInTheDocument();

    fireEvent.click(screen.getByText(/Hide Advanced Options/i));
    expect(screen.queryByText('Question Focus (optional)')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// setQuestionCount via Slider
// ---------------------------------------------------------------------------

describe('QuestionGenerator - setQuestionCount', () => {
  beforeEach(() => jest.clearAllMocks());

  it('changing the slider updates the question count label', () => {
    render(<QuestionGenerator {...defaultProps} />);

    const slider = screen.getByTestId('question-count-slider');
    fireEvent.change(slider, { target: { value: '12' } });

    expect(screen.getByText('Number of questions: 12')).toBeInTheDocument();
  });

  it('passes updated count to onGenerate after slider change', async () => {
    const onGenerate = jest.fn().mockResolvedValue(undefined);
    render(<QuestionGenerator {...defaultProps} onGenerate={onGenerate} />);

    const slider = screen.getByTestId('question-count-slider');
    fireEvent.change(slider, { target: { value: '5' } });

    fireEvent.click(
      screen.getByRole('button', { name: /Generate Interview Questions/i })
    );

    await waitFor(() => {
      expect(onGenerate).toHaveBeenCalledWith(5, undefined);
    });
  });
});

/**
 * What the contents wizard shows when AI is down and only we can fix it (#1407):
 * the provider account has no credit, or the provider rejects our key.
 *
 * The wizard, its screens and the API client are real. Only the HTTP responses
 * are stubbed. next/navigation and @/lib/auth-client are mocked in jest.setup.ts.
 */

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import TocGenerationWizard from '../TocGenerationWizard';

type Stub = { status: number; body: unknown };

const OUTAGE_MESSAGE = 'The AI service is unavailable right now. Please try again later.';

const outage = (error_code: string): Stub => ({
  status: 503,
  body: { detail: { message: OUTAGE_MESSAGE, error_code, retry_after: null, retryable: false } },
});
const NO_CREDIT = outage('AI_PROVIDER_QUOTA_EXHAUSTED');
const REJECTED_KEY = outage('AI_PROVIDER_AUTH_FAILED');

/** A failure that may clear by itself, as `analyze-summary` reports it. */
const PASSING_FAILURE: Stub = {
  status: 503,
  body: {
    detail: {
      message: 'Summary analysis is temporarily unavailable. Please try again.',
      error_code: 'AI_ANALYSIS_FAILED',
      retryable: true,
    },
  },
};

const readiness = (passes: boolean): Stub => ({
  status: 200,
  body: {
    is_ready_for_toc: passes,
    confidence_score: passes ? 0.9 : 0.2,
    analysis: 'Stored verdict.',
    suggestions: [],
    word_count: 200,
    character_count: 1200,
    meets_minimum_requirements: passes,
  },
});

const ANALYZED: Stub = { status: 200, body: {} };
const QUESTIONS: Stub = { status: 200, body: { questions: ['Who is it for?'] } };

/** Answer each endpoint with its stub; a list is used up in order, then its last entry repeats. */
function stubApi(routes: Record<string, Stub | Stub[]>) {
  const calls: string[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const endpoint = String(input).split('?')[0].split('/').pop()!;
    const route = routes[endpoint];
    // Other requests the screens make (saved answers, for one) aren't under test.
    const used = calls.filter((c) => c === endpoint).length;
    calls.push(endpoint);
    const { status, body } = Array.isArray(route)
      ? route[Math.min(used, route.length - 1)]
      : route ?? { status: 404, body: { detail: 'Not stubbed' } };
    return {
      ok: status < 400,
      status,
      headers: new Headers(),
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

async function expectOutagePage() {
  expect(await screen.findByRole('heading', { name: 'AI Service Unavailable' })).toBeInTheDocument();
  expect(screen.getByText(OUTAGE_MESSAGE)).toBeInTheDocument();
  // Nothing that blames the summary, or suggests the user can fix it.
  expect(screen.queryByText(/needs more detail/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/something went wrong/i)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  expect(screen.queryByText(/internet connection/i)).not.toBeInTheDocument();
}

describe('TocGenerationWizard when AI is down until we fix it (#1407)', () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = realFetch;
  });

  describe.each([
    ['no credit', NO_CREDIT],
    ['a rejected key', REJECTED_KEY],
  ])('%s', (_name, refusal) => {
    it.each([
      ["doesn't pass", false],
      ['passes', true],
    ])('shows the outage when the summary %s the stored check', async (_case, passes) => {
      const calls = stubApi({
        'analyze-summary': refusal,
        'toc-readiness': readiness(passes),
        'generate-questions': refusal,
      });

      render(<TocGenerationWizard bookId="book-1" />);

      await expectOutagePage();
      // It stops there: another AI call would only fail too.
      expect(calls).not.toContain('generate-questions');
    });

    it('shows the outage when Re-analyze hits it', async () => {
      stubApi({
        'analyze-summary': [ANALYZED, refusal],
        'toc-readiness': readiness(false),
      });
      const user = userEvent.setup();
      render(<TocGenerationWizard bookId="book-1" />);

      await user.click(await screen.findByRole('button', { name: 'Re-analyze Summary' }));

      await expectOutagePage();
    });

    it('shows the outage when it starts at the clarifying questions', async () => {
      stubApi({
        'analyze-summary': ANALYZED,
        'toc-readiness': readiness(true),
        'generate-questions': refusal,
      });

      render(<TocGenerationWizard bookId="book-1" />);

      await expectOutagePage();
    });
  });

  it('still falls back to the basic check when the analysis may work next time', async () => {
    stubApi({ 'analyze-summary': PASSING_FAILURE, 'toc-readiness': readiness(false) });

    render(<TocGenerationWizard bookId="book-1" />);

    expect(await screen.findByText('Summary Needs More Detail')).toBeInTheDocument();
  });

  it('still carries on to the questions when that basic check passes', async () => {
    const calls = stubApi({
      'analyze-summary': PASSING_FAILURE,
      'toc-readiness': readiness(true),
      'generate-questions': QUESTIONS,
    });

    render(<TocGenerationWizard bookId="book-1" />);

    await waitFor(() => expect(calls).toContain('generate-questions'));
    expect(await screen.findByText('Who is it for?')).toBeInTheDocument();
  });

  it('still offers Try Again for a failure that may clear by itself', async () => {
    stubApi({
      'analyze-summary': ANALYZED,
      'toc-readiness': readiness(true),
      'generate-questions': {
        status: 503,
        body: { detail: { message: 'AI service temporarily unavailable', retryable: true } },
      },
    });

    render(<TocGenerationWizard bookId="book-1" />);

    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.getByText('Check your internet connection')).toBeInTheDocument();
  });
});

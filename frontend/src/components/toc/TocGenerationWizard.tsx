'use client';

import { logger } from '@/lib/logger';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/lib/auth-client';
import bookClient from '@/lib/api/bookClient';
import {
  WizardStep,
  WizardState,
  QuestionResponse
} from '@/types/toc';
import { usePerformanceTracking } from '@/hooks/usePerformanceTracking';
import ReadinessChecker from './ReadinessChecker';
import NotReadyMessage from './NotReadyMessage';
import ClarifyingQuestions from './ClarifyingQuestions';
import TocGenerating from './TocGenerating';
import TocReview from './TocReview';
import ErrorDisplay from './ErrorDisplay';
import { isAiOutage, isQuotaCapMessage } from '@/lib/api/aiErrorHandler';

interface TocGenerationWizardProps {
  bookId: string;
}

/** HTTP status attached by bookClient.aiError, when present (402 → entitlement, issue #247). */
function statusCodeOf(error: unknown): number | undefined {
  return error instanceof Error
    ? (error as Error & { statusCode?: number }).statusCode
    : undefined;
}

export default function TocGenerationWizard({ bookId }: TocGenerationWizardProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const { trackOperation } = usePerformanceTracking();
  const [wizardState, setWizardState] = useState<WizardState>({
    step: WizardStep.CHECKING_READINESS,
    questionResponses: [],
    isLoading: true
  });

  useEffect(() => {
    const getToken = async () => {
      return session?.session.token ?? null;
    };
  }, [session?.session.token]);

  const generateQuestions = useCallback(async () => {
    try {
      setWizardState(prev => ({ ...prev, isLoading: true }));
      const { data: response } = await trackOperation('toc-questions', async () => {
        return await bookClient.generateQuestions(bookId);
      }, { bookId });

      setWizardState(prev => ({
        ...prev,
        step: WizardStep.ASKING_QUESTIONS,
        questions: response.questions,
        isLoading: false
      }));
    } catch (error) {
      console.error('Error generating questions:', error);
      setWizardState(prev => ({
        ...prev,
        step: WizardStep.ERROR,
        error: error instanceof Error ? error.message : 'Failed to generate clarifying questions. Please try again.',
        errorStatusCode: statusCodeOf(error),
        errorIsOutage: isAiOutage(error),
        isLoading: false
      }));
    }
  }, [bookId]);
  const checkTocReadiness = useCallback(async () => {
    try {
      setWizardState(prev => ({ ...prev, isLoading: true }));

      // First, analyze the summary using AI to get readiness assessment
      try {
        logger.debug('Analyzing summary with AI...');
        await trackOperation('analyze-summary', async () => {
          return await bookClient.analyzeSummary(bookId);
        }, { bookId });
        logger.debug('Summary analysis completed');
      } catch (analysisError) {
        // An entitlement denial is a paywall, not a transient analysis
        // failure — surface the upgrade path instead of swallowing it (#247).
        if (statusCodeOf(analysisError) === 402) {
          throw analysisError;
        }
        // Same for a plan quota cap (#766): show the cap, don't carry on as if analysis ran.
        if (
          statusCodeOf(analysisError) === 429 &&
          analysisError instanceof Error &&
          isQuotaCapMessage(analysisError.message)
        ) {
          throw analysisError;
        }
        // And for an outage only we can fix (#1407): the basic check would blame
        // the summary, or lead to questions that fail the same way.
        if (isAiOutage(analysisError)) {
          throw analysisError;
        }
        console.warn('Summary analysis failed, proceeding with basic check:', analysisError);
        // Continue with readiness check even if analysis fails
      }

      // Then check readiness status (which will now include analysis results)
      const { data: readiness } = await trackOperation('toc-readiness', async () => {
        return await bookClient.checkTocReadiness(bookId);
      }, { bookId });

      if (readiness.meets_minimum_requirements) {
        // If ready, proceed to generate questions
        await generateQuestions();
      } else {
        setWizardState(prev => ({
          ...prev,
          step: WizardStep.NOT_READY,
          readiness,
          isLoading: false
        }));
      }
    } catch (error) {
      console.error('Error checking TOC readiness:', error);
      setWizardState(prev => ({
        ...prev,
        step: WizardStep.ERROR,
        error: error instanceof Error ? error.message : 'Failed to check if your summary is ready for TOC generation. Please try again.',
        errorStatusCode: statusCodeOf(error),
        errorIsOutage: isAiOutage(error),
        isLoading: false
      }));
    }
  }, [bookId, generateQuestions]);

  // Check if the book summary is ready for TOC generation
  useEffect(() => {
    checkTocReadiness();
  }, [checkTocReadiness, trackOperation]);

  const handleQuestionSubmit = async (responses: QuestionResponse[]) => {
    try {
      setWizardState(prev => ({
        ...prev,
        step: WizardStep.GENERATING,
        questionResponses: responses,
        isLoading: true
      }));

      const { data: result } = await trackOperation('toc-generation', async () => {
        return await bookClient.generateToc(bookId, responses);
      }, { bookId, responseCount: responses.length });

      // Ensure chapters have all required TocChapter fields
      const transformedResult = {
        ...result,
        toc: {
          ...result.toc,
          chapters: result.toc.chapters.map((chapter: any) => ({
            status: chapter.status ?? 'draft',
            word_count: chapter.word_count ?? 0,
            estimated_reading_time: chapter.estimated_reading_time ?? 0,
            ...chapter,
            subchapters: chapter.subchapters?.map((sub: any) => ({
              status: sub.status ?? 'draft',
              word_count: sub.word_count ?? 0,
              estimated_reading_time: sub.estimated_reading_time ?? 0,
              ...sub,
            })) ?? [],
          })),
        },
      };

      setWizardState(prev => ({
        ...prev,
        step: WizardStep.REVIEW,
        generatedToc: transformedResult,
        isLoading: false
      }));
    } catch (error) {
      console.error('Error generating TOC:', error);
      setWizardState(prev => ({
        ...prev,
        step: WizardStep.ERROR,
        error: error instanceof Error ? error.message : 'Failed to generate table of contents. Please try again.',
        errorStatusCode: statusCodeOf(error),
        errorIsOutage: isAiOutage(error),
        isLoading: false
      }));
    }
  };

  const handleAcceptToc = async () => {
    try {
      if (!wizardState.generatedToc?.toc) return;

      setWizardState(prev => ({ ...prev, isLoading: true, error: undefined }));

      // Save the TOC to the backend
      await bookClient.updateToc(bookId, {
        ...wizardState.generatedToc.toc,
        expected_version: wizardState.generatedToc.base_version,
      });

      // Navigate to the edit TOC page
      router.push(`/dashboard/books/${bookId}/edit-toc`);
    } catch (error) {
      // Stays on REVIEW (no step change), so only the message state is kept —
      // updateToc is a CRUD save, not an entitlement-gated AI call.
      console.error('Error saving TOC:', error);
      setWizardState(prev => ({
        ...prev,
        error: error instanceof Error ? error.message : 'Failed to save table of contents. Please try again.',
        isLoading: false
      }));
    }
  };

  const handleRegenerateToc = async () => {
    try {
      setWizardState(prev => ({
        ...prev,
        step: WizardStep.GENERATING,
        isLoading: true,
        error: undefined,
        errorStatusCode: undefined,
        errorIsOutage: undefined
      }));

      const { data: result } = await trackOperation('toc-generation', async () => {
        return await bookClient.generateToc(bookId, wizardState.questionResponses);
      }, { bookId, responseCount: wizardState.questionResponses.length });

      // Ensure chapters have all required TocChapter fields
      const transformedResult = {
        ...result,
        toc: {
          ...result.toc,
          chapters: result.toc.chapters.map((chapter: any) => ({
            status: chapter.status ?? 'draft',
            word_count: chapter.word_count ?? 0,
            estimated_reading_time: chapter.estimated_reading_time ?? 0,
            ...chapter,
            subchapters: chapter.subchapters?.map((sub: any) => ({
              status: sub.status ?? 'draft',
              word_count: sub.word_count ?? 0,
              estimated_reading_time: sub.estimated_reading_time ?? 0,
              ...sub,
            })) ?? [],
          })),
        },
      };

      setWizardState(prev => ({
        ...prev,
        step: WizardStep.REVIEW,
        generatedToc: transformedResult,
        isLoading: false
      }));
    } catch (error) {
      console.error('Error regenerating TOC:', error);
      setWizardState(prev => ({
        ...prev,
        step: WizardStep.ERROR,
        error: error instanceof Error ? error.message : 'Failed to regenerate table of contents. Please try again.',
        errorStatusCode: statusCodeOf(error),
        errorIsOutage: isAiOutage(error),
        isLoading: false
      }));
    }
  };
  const handleRetry = () => {
    setWizardState({
      step: WizardStep.CHECKING_READINESS,
      questionResponses: [],
      isLoading: true
    });
    checkTocReadiness();
  };

  const renderCurrentStep = () => {
    switch (wizardState.step) {      case WizardStep.CHECKING_READINESS:
        return <ReadinessChecker />;

      case WizardStep.NOT_READY:
        return (
          <NotReadyMessage
            readiness={wizardState.readiness!}
            onRetry={handleRetry}
            bookId={bookId}
          />
        );
        case WizardStep.ASKING_QUESTIONS:
        return (
          <ClarifyingQuestions
            questions={wizardState.questions!}
            onSubmit={handleQuestionSubmit}
            isLoading={wizardState.isLoading}
            bookId={bookId}
          />
        );

      case WizardStep.GENERATING:
        return <TocGenerating />;

      case WizardStep.REVIEW:
        return (
          <>
            {wizardState.error && (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-100"
              >
                {wizardState.error}
              </div>
            )}
            <TocReview
              tocResult={wizardState.generatedToc!}
              onAccept={handleAcceptToc}
              onRegenerate={handleRegenerateToc}
              isLoading={wizardState.isLoading}
            />
          </>
        );

      case WizardStep.ERROR:
        return (
          <ErrorDisplay
            bookId={bookId}
            error={wizardState.error!}
            onRetry={handleRetry}
            statusCode={wizardState.errorStatusCode}
            isOutage={wizardState.errorIsOutage}
          />
        );

      default:
        return null;
    }
  };

  return (
    <div className="container mx-auto px-4 py-8 max-w-4xl">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-foreground mb-3">Generate Table of Contents</h1>
        <p className="text-muted-foreground">
          Our AI will analyze your summary and guide you through creating a structured table of contents for your book.
        </p>
      </div>

      {/* Progress indicator */}
      <div className="mb-8">
        <div className="flex items-center justify-between text-sm text-muted-foreground mb-2">
          <span>Step {getStepNumber(wizardState.step)} of 4</span>
          <span>{getStepTitle(wizardState.step)}</span>
        </div>
        <div className="w-full bg-muted rounded-full h-2">
          <div
            className="bg-indigo-600 h-2 rounded-full transition-all duration-300"
            style={{ width: `${getProgressPercentage(wizardState.step)}%` }}
          ></div>
        </div>
      </div>

      {renderCurrentStep()}

      {/* Cancel affordance on the long-running (10-60s) AI steps so the user
          isn't stranded on a spinner (#215). Returns to the book overview; the
          in-flight request is abandoned, not aborted. */}
      {(wizardState.step === WizardStep.CHECKING_READINESS ||
        wizardState.step === WizardStep.GENERATING) && (
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => router.push(`/dashboard/books/${bookId}`)}
            className="px-4 py-2 text-muted-foreground hover:text-foreground border border-border hover:border-foreground/50 rounded-md transition-colors"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function getStepNumber(step: WizardStep): number {
  switch (step) {
    case WizardStep.CHECKING_READINESS:
    case WizardStep.NOT_READY:
      return 1;
    case WizardStep.ASKING_QUESTIONS:
      return 2;
    case WizardStep.GENERATING:
      return 3;
    case WizardStep.REVIEW:
      return 4;
    default:
      return 1;
  }
}

function getStepTitle(step: WizardStep): string {
  switch (step) {
    case WizardStep.CHECKING_READINESS:
      return 'Checking readiness';
    case WizardStep.NOT_READY:
      return 'Summary needs improvement';
    case WizardStep.ASKING_QUESTIONS:
      return 'Clarifying questions';
    case WizardStep.GENERATING:
      return 'Generating TOC';
    case WizardStep.REVIEW:
      return 'Review & approve';
    case WizardStep.ERROR:
      return 'Error occurred';
    default:
      return 'Processing';
  }
}

function getProgressPercentage(step: WizardStep): number {
  switch (step) {
    case WizardStep.CHECKING_READINESS:
    case WizardStep.NOT_READY:
      return 25;
    case WizardStep.ASKING_QUESTIONS:
      return 50;
    case WizardStep.GENERATING:
      return 75;
    case WizardStep.REVIEW:
      return 100;
    default:
      return 25;
  }
}

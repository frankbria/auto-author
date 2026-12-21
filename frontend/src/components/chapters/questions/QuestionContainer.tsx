'use client';

import { useState, useEffect, useRef } from 'react';
import { toast } from '@/lib/toast';
import { bookClient } from '@/lib/api/bookClient';
import { handleAIServiceError } from '@/lib/api/aiErrorHandler';
import {
  Question,
  QuestionProgressResponse,
  QuestionType,
  QuestionDifficulty,
} from '@/types/chapter-questions';
import QuestionGenerator from './QuestionGenerator';
import QuestionDisplay from './QuestionDisplay';
import QuestionProgress from './QuestionProgress';
import QuestionNavigation from './QuestionNavigation';
import RegenerateQuestionsDialog from './RegenerateQuestionsDialog';
import { DraftGenerationButton } from './DraftGenerationButton';
import { TrialChapterUsed } from '../TrialChapterUsed';
import { recheckTrialChapter } from '@/hooks/useChapterNeedsPro';
import { useMediaQuery } from '@/hooks/use-media-query';
import { Button } from '@/components/ui/button';
import { HugeiconsIcon } from '@hugeicons/react';
import { RefreshIcon, AlertCircleIcon } from '@hugeicons/core-free-icons';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorHandler, classifyError, ErrorType } from '@/lib/errors/errorHandler';

interface QuestionContainerProps {
  bookId: string;
  chapterId: string;
  chapterTitle: string;
  onResponseSaved?: () => void; // Optional callback when a response is saved
  onDraftGenerated?: (draft: string) => void; // Callback when a draft is generated
  onSwitchToEditor?: () => void; // Callback to switch to editor view
  /** The free trial was used on another chapter (#1418); null until that is known. */
  needsPro?: boolean | null;
}

export default function QuestionContainer({
  bookId,
  chapterId,
  chapterTitle,
  onResponseSaved: parentResponseSaved,
  onDraftGenerated,
  onSwitchToEditor,
  needsPro = false
}: QuestionContainerProps) {
  // State
  const [questions, setQuestions] = useState<Question[]>([]);
  const [cachedQuestions, setCachedQuestions] = useState<Question[]>([]);
  // Set by the retry path, which reloads from a handler. The per-chapter load is
  // tracked by `loadedFor` below and derived, not flagged from an effect (#584).
  const [manualLoading, setManualLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether trying again could help with `error`; a refusal says it cannot (#855).
  const [canRetry, setCanRetry] = useState(true);
  const [errorType, setErrorType] = useState<ErrorType | null>(null);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [progress, setProgress] = useState<QuestionProgressResponse | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [showRegenerateAll, setShowRegenerateAll] = useState(false);

  const isMobile = useMediaQuery('(max-width: 767px)');
  const isTablet = useMediaQuery('(min-width: 768px) and (max-width: 1023px)');
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const prefersHighContrast = useMediaQuery('(prefers-contrast: high)');
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  // Ref for screen reader announcements
  const announcementRef = useRef<HTMLDivElement>(null);

  // Error handler with retry logic
  const errorHandlerRef = useRef(new ErrorHandler({
    maxRetries: 3,
    baseDelay: 1000,
    maxDelay: 30000,
  }));

  // The container is reused across chapters, so every load is for a chapter key,
  // and a response that arrives after the chapter changed is dropped: answers are
  // saved against the question ids on screen (#584). `loadedFor` records which
  // chapter's initial load has settled; until the current one has, it is loading.
  const chapterKey = `${bookId}:${chapterId}`;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loading = manualLoading || loadedFor !== chapterKey;
  // A new chapter starts without the previous chapter's error, as each load did
  // when it began. Adjusted during render, not in an effect.
  const [errorFor, setErrorFor] = useState(chapterKey);
  if (errorFor !== chapterKey) {
    setErrorFor(chapterKey);
    setError(null);
  }

  // Declared before the loaders that call it (#584, react-hooks/immutability).
  const fetchProgress = async (isCurrent: () => boolean = () => true) => {
    try {
      const progressData = await bookClient.getChapterQuestionProgress(bookId, chapterId);
      if (isCurrent()) setProgress(progressData);
    } catch (err) {
      console.error('Error fetching progress:', err);
    }
  };

  const applyQuestions = async (questionsLoaded: Question[], isCurrent: () => boolean) => {
    if (questionsLoaded.length > 0) {
      setQuestions(questionsLoaded);
      setCachedQuestions(questionsLoaded);
      await fetchProgress(isCurrent);
    }
    if (!isCurrent()) return;
    setError(null);
    setErrorType(null);
  };

  const reportQuestionsError = (err: unknown) => {
    console.error('Error fetching questions:', err);
    const errType = classifyError(err);
    setErrorType(errType);

    // Provide actionable error messages
    let errorMessage = 'Failed to load questions.';
    if (errType === ErrorType.NETWORK) {
      errorMessage = 'Network error. Please check your connection.';
      // Use cached questions if available (stale-while-revalidate)
      if (cachedQuestions.length > 0) {
        setQuestions(cachedQuestions);
        errorMessage += ' Showing cached questions.';
      }
    } else if (errType === ErrorType.AUTH) {
      errorMessage = 'Authentication error. Please sign in again.';
    } else if (errType === ErrorType.SERVER) {
      errorMessage = 'Server error.';
    }

    setError(errorMessage);
    setCanRetry(true);

    toast({
      title: 'Error Loading Questions',
      description: errorMessage,
      variant: 'destructive',
    });
  };

  // Reload from a handler: a retry, or a refresh after generating or saving.
  const fetchQuestions = async (isRefresh = false) => {
    try {
      if (isRefresh) {
        setIsRefreshing(true);
      } else {
        setManualLoading(true);
      }
      setError(null);

      // Execute with retry logic
      const response = await errorHandlerRef.current.execute(() =>
        bookClient.getChapterQuestions(bookId, chapterId)
      );
      await applyQuestions(response.questions, () => true);
    } catch (err) {
      reportQuestionsError(err);
    } finally {
      setManualLoading(false);
      setIsRefreshing(false);
    }
  };

  // The chapter's initial load.
  useEffect(() => {
    let ignore = false;
    const isCurrent = () => !ignore;
    const loadChapterQuestions = async () => {
      try {
        const response = await errorHandlerRef.current.execute(() =>
          bookClient.getChapterQuestions(bookId, chapterId)
        );
        if (ignore) return;
        await applyQuestions(response.questions, isCurrent);
      } catch (err) {
        if (!ignore) reportQuestionsError(err);
      } finally {
        if (!ignore) setLoadedFor(`${bookId}:${chapterId}`);
      }
    };
    loadChapterQuestions();
    return () => {
      ignore = true;
    };
  }, [bookId, chapterId]);

  // Fetch progress data
  // Generate new questions
  const handleGenerateQuestions = async (
    count: number = 10,
    difficulty?: QuestionDifficulty,
    focus?: QuestionType[]
  ) => {
    try {
      setIsGenerating(true);
      setError(null);

      const response = await bookClient.generateChapterQuestions(
        bookId,
        chapterId,
        { count, difficulty, focus }
      );

      setQuestions(response.questions);
      setCurrentQuestionIndex(0);
      await fetchProgress();

      toast({
        title: 'Questions Generated',
        description: `${response.questions.length} questions have been created for this chapter.`,
        variant: 'default',
      });
    } catch (err) {
      console.error('Error generating questions:', err);
      // Classified and announced once by the shared handler: an Upgrade link
      // for a plan refusal, the allowance for a quota (#803).
      const { error: message, canRetry } = await handleAIServiceError(err);
      setError(message ?? 'Failed to generate questions. Please try again.');
      setCanRetry(canRetry ?? true);
      recheckTrialChapter();
    } finally {
      setIsGenerating(false);
    }
  };

  // Regenerate a single question in place
  const handleRegenerateQuestion = async (questionId: string) => {
    try {
      setIsGenerating(true);

      const questionToRegenerate = questions.find(q => q.id === questionId);
      if (!questionToRegenerate) {
        throw new Error('Question not found');
      }

      // Regenerate just this question — the backend replaces it with a fresh,
      // meaningfully different one (and returns a new id + regeneration_count).
      const newQuestion = await bookClient.regenerateSingleQuestion(
        bookId,
        chapterId,
        questionId,
        { focus: questionToRegenerate.question_type }
      );

      const updated = questions.map(q => (q.id === questionId ? newQuestion : q));
      setQuestions(updated);
      // Keep the stale-while-revalidate cache and progress in sync: the backend
      // cleared the old answer, so answered-state and the cached list would drift.
      setCachedQuestions(updated);
      await fetchProgress();

      toast({
        title: 'Question regenerated',
        description: 'A new question has been generated for you.',
        variant: 'success',
      });
    } catch (error) {
      console.error('Failed to regenerate question:', error);
      // The per-question cap is its own message; every other refusal (plan,
      // allowance, rate limit, outage) goes through the shared handler (#1093).
      if ((error as { errorCode?: string })?.errorCode === 'REGENERATION_LIMIT_REACHED') {
        toast({
          title: 'Regeneration limit reached',
          description: 'This question has been regenerated the maximum number of times.',
          variant: 'destructive',
        });
      } else {
        await handleAIServiceError(error, () => handleRegenerateQuestion(questionId));
        recheckTrialChapter();
      }
    } finally {
      setIsGenerating(false);
    }
  };

  // Regenerate the whole question set (optionally keeping answered questions)
  const handleRegenerateAll = async (
    options: { difficulty?: QuestionDifficulty; focus?: QuestionType[] },
    preserveResponses: boolean
  ) => {
    try {
      setIsGenerating(true);
      setError(null);

      const response = await bookClient.regenerateChapterQuestions(
        bookId,
        chapterId,
        { count: questions.length || 10, ...options },
        preserveResponses
      );

      setShowRegenerateAll(false);
      // Reload so preserved + newly generated questions render in order.
      await fetchQuestions(true);
      setCurrentQuestionIndex(0);

      toast({
        title: 'Questions regenerated',
        description: `${response.total} questions are ready for this chapter.`,
        variant: 'success',
      });
    } catch (err) {
      console.error('Error regenerating questions:', err);
      await handleAIServiceError(err);
      recheckTrialChapter();
    } finally {
      setIsGenerating(false);
    }
  };

  // Screen reader announcement helper
  const announceToScreenReader = (message: string) => {
    if (announcementRef.current) {
      announcementRef.current.textContent = message;
    }
  };

  // Navigation handlers
  const handleNextQuestion = () => {
    if (currentQuestionIndex < questions.length - 1) {
      const newIndex = currentQuestionIndex + 1;
      setCurrentQuestionIndex(newIndex);
      announceToScreenReader(`Question ${newIndex + 1} of ${questions.length}`);
    }
  };

  const handlePreviousQuestion = () => {
    if (currentQuestionIndex > 0) {
      const newIndex = currentQuestionIndex - 1;
      setCurrentQuestionIndex(newIndex);
      announceToScreenReader(`Question ${newIndex + 1} of ${questions.length}`);
    }
  };

  const handleGoToQuestion = (index: number) => {
    if (index >= 0 && index < questions.length) {
      setCurrentQuestionIndex(index);
    }
  };

  // Response saved handler
  const handleResponseSaved = async () => {
    // Refresh the questions array (not just aggregate progress) so per-question
    // response_status stays current in the navigation dropdown and progress dots.
    // fetchQuestions also refreshes progress internally.
    await fetchQuestions(true);
    // Call parent callback if provided
    if (parentResponseSaved) {
      parentResponseSaved();
    }
  };

  // If there are no questions, show the generator
  if (questions.length === 0 && !loading && needsPro !== null) {
    // Not over a failed load: this chapter may have questions to show after a retry.
    if (needsPro && !(error && errorType)) {
      return (
        <div className="p-4">
          <TrialChapterUsed bookId={bookId} chapterId={chapterId} onWriteMyself={onSwitchToEditor} />
        </div>
      );
    }

    // If there's an error from loading, we should retry loading instead of generating
    const handleRetryOrGenerate = async (
      count?: number,
      difficulty?: QuestionDifficulty,
      focus?: QuestionType[]
    ) => {
      if (error) {
        // If there's a load error, retry fetching existing questions
        await fetchQuestions();
      } else {
        // Otherwise, generate new questions
        await handleGenerateQuestions(count, difficulty, focus);
      }
    };

    return (
      <div className="space-y-4 p-4">
        <h2 className="text-2xl font-bold">Interview Questions</h2>
        <p className="text-muted-foreground">
          Generate interview-style questions to help develop content for &quot;{chapterTitle}&quot;.
          These questions will guide you through key aspects of your chapter.
        </p>

        <QuestionGenerator
          bookId={bookId}
          chapterId={chapterId}
          onGenerate={handleRetryOrGenerate}
          isGenerating={isGenerating || loading}
          error={error}
          canRetry={canRetry}
        />
      </div>
    );
  }

  // Loading skeleton (better UX than blank state)
  if (questions.length === 0) {
    return (
      <div className="space-y-6 p-4">
        {/* Progress skeleton */}
        <div className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-2 w-full" />
        </div>

        {/* Question card skeleton */}
        <div className="border rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-6 w-20" />
          </div>

          <Skeleton className="h-8 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />

          <Skeleton className="h-32 w-full" />

          <div className="flex items-center justify-between">
            <div className="flex gap-2">
              <Skeleton className="h-10 w-24" />
              <Skeleton className="h-10 w-32" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-10 w-10" />
              <Skeleton className="h-10 w-10" />
              <Skeleton className="h-10 w-10" />
            </div>
          </div>
        </div>

        {/* Navigation skeleton */}
        <div className="flex items-center justify-between">
          <Skeleton className="h-10 w-24" />
          <Skeleton className="h-10 w-32" />
          <Skeleton className="h-10 w-24" />
        </div>
      </div>
    );
  }

  // Show the current question
  const currentQuestion = questions[currentQuestionIndex];

  // Build container classes
  const containerClasses = [
    'space-y-6 p-4',
    isMobile && 'mobile-layout',
    isTablet && 'tablet-layout',
    isDesktop && 'desktop-layout',
    prefersHighContrast && 'high-contrast',
    prefersReducedMotion && 'reduce-motion'
  ].filter(Boolean).join(' ');

  return (
    <>
      {/* Screen reader live region for announcements */}
      <div
        ref={announcementRef}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />

      {/* Labeled region (not <main>) — the page layout already provides the single
          <main id="main-content"> landmark; a nested main would be invalid. */}
      <section
        className={containerClasses}
        aria-label="Chapter questions interface"
        data-testid="question-container"
        style={{
          ...(prefersReducedMotion && {
            animationDuration: '0s',
            transitionDuration: '0s'
          })
        }}
      >
      {/* Error banner with retry button */}
      {error && (
        <div className="bg-destructive/10 border border-destructive/20 p-4 rounded-md mb-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3 flex-1">
              <HugeiconsIcon icon={AlertCircleIcon} size={20} className="text-destructive mt-0.5" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-destructive mb-1">
                  {errorType === ErrorType.NETWORK && 'Network Error'}
                  {errorType === ErrorType.AUTH && 'Authentication Error'}
                  {errorType === ErrorType.SERVER && 'Server Error'}
                  {!errorType && 'Error'}
                </h4>
                <p className="text-sm text-destructive/90">{error}</p>
                {cachedQuestions.length > 0 && errorType === ErrorType.NETWORK && (
                  <p className="text-xs text-muted-foreground mt-2">
                    Showing cached questions. Click retry when connection is restored.
                  </p>
                )}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => fetchQuestions(true)}
              disabled={isRefreshing}
              busy={isRefreshing}
              className="shrink-0 min-h-[44px] min-w-[44px]"
            >
              {isRefreshing ? (
                <>
                  <HugeiconsIcon icon={RefreshIcon} size={16} className="mr-2 animate-spin" />
                  Retrying...
                </>
              ) : (
                <>
                  <HugeiconsIcon icon={RefreshIcon} size={16} className="mr-2" />
                  Retry
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      {/* Toolbar: regenerate the whole set */}
      {questions.length > 0 && !needsPro && (
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowRegenerateAll(true)}
            disabled={isGenerating}
            className="min-h-[44px]"
          >
            <HugeiconsIcon icon={RefreshIcon} size={16} className="mr-2" />
            Regenerate All
          </Button>
        </div>
      )}

      <RegenerateQuestionsDialog
        isOpen={showRegenerateAll}
        onOpenChange={setShowRegenerateAll}
        onConfirm={handleRegenerateAll}
        isRegenerating={isGenerating}
      />

      {/* Progress bar */}
      {progress && (
        <QuestionProgress
          progress={progress}
          currentIndex={currentQuestionIndex}
          totalQuestions={questions.length}
          questions={questions}
        />
      )}

      {/* Draft generation button - shows when there are enough completed responses */}
      {progress && questions.length > 0 && (
        <DraftGenerationButton
          bookId={bookId}
          chapterId={chapterId}
          chapterTitle={chapterTitle}
          completedCount={progress.completed}
          totalQuestions={progress.total}
          onDraftGenerated={onDraftGenerated}
          onSwitchToEditor={onSwitchToEditor}
          minimumResponses={3}
          needsPro={!!needsPro}
        />
      )}

      {/* Question display */}
      {currentQuestion && (
        <QuestionDisplay
          key={currentQuestion.id}
          bookId={bookId}
          chapterId={chapterId}
          question={currentQuestion}
          onResponseSaved={handleResponseSaved}
          onRegenerateQuestion={needsPro ? undefined : () => handleRegenerateQuestion(currentQuestion.id)}
          isRegenerating={isGenerating}
        />
      )}

      {/* Navigation */}
      <QuestionNavigation
        currentIndex={currentQuestionIndex}
        totalQuestions={questions.length}
        onNext={handleNextQuestion}
        onPrevious={handlePreviousQuestion}
        onGoToQuestion={handleGoToQuestion}
        questions={questions}
      />
    </section>
    </>
  );
}

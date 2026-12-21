'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { HugeiconsIcon } from '@hugeicons/react';
import { SparklesIcon, AlertCircleIcon, File01Icon } from '@hugeicons/core-free-icons';
import { toast } from '@/lib/toast';
import { usePerformanceTracking } from '@/hooks/usePerformanceTracking';
import bookClient from '@/lib/api/bookClient';
import { cn } from '@/lib/utils';
import DOMPurify from 'dompurify';
import { LoadingStateManager } from '@/components/loading';
import { createProgressTracker } from '@/lib/loading';
import { useUserPreferences } from '@/hooks/useUserPreferences';
import { recheckTrialChapter } from '@/hooks/useChapterNeedsPro';
import { DraftCheckNotice, DraftLengthHint, DraftText } from './DraftText';
import { TrialChapterUsed } from './TrialChapterUsed';
import { WRITING_STYLES, isWritingStyle } from '@/lib/constants/writing-styles';

interface DraftGeneratorProps {
  bookId: string;
  chapterId: string;
  chapterTitle: string;
  onDraftGenerated?: (draft: string) => void;
  /** The free trial was used on another chapter (#1418). */
  needsPro?: boolean;
  className?: string;
}

interface QuestionResponse {
  question: string;
  answer: string;
}

// What the dialog starts from for a chapter with no interview answers yet.
const SAMPLE_QUESTIONS = [
  "What is the main concept or idea you want to convey in this chapter?",
  "Can you share a personal story or example that illustrates this concept?",
  "What are the key takeaways you want readers to remember?",
  "How does this chapter connect to the overall theme of your book?",
  "What challenges might readers face, and how can they overcome them?",
];

export function DraftGenerator({
  bookId,
  chapterId,
  chapterTitle,
  onDraftGenerated,
  needsPro = false,
  className
}: DraftGeneratorProps) {
  const { trackOperation } = usePerformanceTracking();
  const [isOpen, setIsOpen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const sampleQuestions = () => SAMPLE_QUESTIONS.map(q => ({ question: q, answer: '' }));
  const [questionResponses, setQuestionResponses] = useState<QuestionResponse[]>(sampleQuestions);
  // The questions and answers belong to a chapter: the editor can hand this
  // component another one, and the first chapter's must not be shown under it.
  const chapterKey = `${bookId}/${chapterId}`;
  const [responsesFor, setResponsesFor] = useState(chapterKey);
  if (responsesFor !== chapterKey) {
    setResponsesFor(chapterKey);
    setQuestionResponses(sampleQuestions());
  }
  // The chapter whose questions the writer has changed in this dialog. Their
  // text is not written over by the saved answers arriving, or on reopening.
  const editedFor = useRef<string | null>(null);
  const noteEdit = () => {
    editedFor.current = chapterKey;
  };
  const [writingStyle, setWritingStyle] = useState('conversational');
  const [targetLength, setTargetLength] = useState(2000);
  // Pre-select the user's default writing style (#64) unless they've already
  // picked one in this dialog.
  const userPreferences = useUserPreferences();
  const styleTouchedRef = useRef(false);
  useEffect(() => {
    const preferred = userPreferences?.default_writing_style;
    if (preferred && isWritingStyle(preferred) && !styleTouchedRef.current) {
      setWritingStyle(preferred);
    }
  }, [userPreferences]);
  // The chapter whose saved answers have been read for this opening of the dialog.
  const [readFor, setReadFor] = useState<string | null>(null);
  const isReadingAnswers = isOpen && readFor !== chapterKey;
  // On opening, start from what the writer has already answered in this
  // chapter's interview (#834). It opened with five sample questions and empty
  // answers whatever had been answered, to be typed again. Answers still in
  // draft are included: the writer sees them here and can change them.
  useEffect(() => {
    if (!isOpen) return;
    let ignore = false;
    const key = `${bookId}/${chapterId}`;
    bookClient
      .getChapterQAResponses(bookId, chapterId)
      .then((saved) => {
        if (ignore || editedFor.current === key) return;
        const answered = saved.responses.map(({ question, answer }) => ({ question, answer }));
        // None now: back to the sample questions, and not whatever was read the
        // last time the dialog was open.
        setQuestionResponses(answered.length > 0 ? answered : sampleQuestions());
      })
      .catch(() => {
        // Whatever is shown stays, the sample questions or the answers read the
        // last time: the dialog works without a fresh read.
      })
      .finally(() => {
        if (!ignore) setReadFor(key);
      });
    return () => {
      ignore = true;
      setReadFor(null);
    };
  }, [isOpen, bookId, chapterId]);
  const [generatedDraft, setGeneratedDraft] = useState<string | null>(null);
  const [draftMetadata, setDraftMetadata] = useState<{
    word_count: number;
    estimated_reading_time: number;
    generated_at: string;
    model_used: string;
    writing_style: string;
    target_length: number;
    actual_length: number;
  } | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  // Progress tracking for draft generation
  const getProgress = useMemo(() => {
    if (!isGenerating) return null;
    const validResponseCount = questionResponses.filter(qr => qr.question.trim() && qr.answer.trim()).length;
    return createProgressTracker('chapter.draft', {
      questionCount: validResponseCount,
      wordCount: targetLength,
    });
  }, [isGenerating, questionResponses, targetLength]);

  const draftProgress = getProgress ? getProgress() : { progress: 0, estimatedTimeRemaining: 0 };

  // Sanitize the generated draft to prevent XSS attacks
  const sanitizedDraft = useMemo(() => {
    if (!generatedDraft) return null;
    return DOMPurify.sanitize(generatedDraft, {
      ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'u', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote'],
      ALLOWED_ATTR: ['class', 'start']
    });
  }, [generatedDraft]);

  const handleResponseChange = (index: number, value: string) => {
    noteEdit();
    const newResponses = [...questionResponses];
    newResponses[index].answer = value;
    setQuestionResponses(newResponses);
  };

  const addQuestion = () => {
    noteEdit();
    setQuestionResponses([...questionResponses, { question: '', answer: '' }]);
  };

  const removeQuestion = (index: number) => {
    noteEdit();
    setQuestionResponses(questionResponses.filter((_, i) => i !== index));
  };

  const isReadyToGenerate = () => {
    return questionResponses.some(qr => qr.question.trim() && qr.answer.trim());
  };

  const handleGenerateDraft = async () => {
    if (!isReadyToGenerate()) {
      toast({
        title: 'Missing Information',
        description: 'Please answer at least one question before generating a draft.',
        variant: 'destructive',
      });
      return;
    }

    setIsGenerating(true);
    setGeneratedDraft(null);
    setDraftMetadata(null);
    setSuggestions([]);

    try {
      // Filter out empty responses
      const validResponses = questionResponses.filter(
        qr => qr.question.trim() && qr.answer.trim()
      );

      // The error-handling wrapper never throws: it classifies failures and
      // fires the shared notification (Upgrade CTA for a 402 entitlement
      // denial, issue #247) — so no local error toast here, and raw error
      // payloads can never surface in the UI.
      const { data: result } = await trackOperation('generate-draft', async () => {
        return await bookClient.generateChapterDraftWithErrorHandling(bookId, chapterId, {
          question_responses: validResponses,
          writing_style: writingStyle,
          target_length: targetLength,
        });
      }, { bookId, chapterId, writingStyle, targetLength, responseCount: validResponses.length });

      if (!result.data) {
        return;
      }

      setGeneratedDraft(result.data.draft);
      setDraftMetadata(result.data.metadata);
      setSuggestions(result.data.suggestions || []);

      toast({
        title: 'Draft Generated!',
        description: `Successfully generated a ${result.data.metadata.word_count} word draft.`,
      });
    } finally {
      setIsGenerating(false);
      recheckTrialChapter();
    }
  };

  const handleUseDraft = () => {
    if (sanitizedDraft && onDraftGenerated) {
      onDraftGenerated(sanitizedDraft);
      setIsOpen(false);
      toast({
        title: 'Draft Applied',
        description: 'The generated draft has been added to your chapter.',
      });
    }
  };

  return (
    <>
      <Button
        onClick={() => setIsOpen(true)}
        variant="outline"
        size="sm"
        className={cn("gap-2", className)}
      >
        <HugeiconsIcon icon={SparklesIcon} size={16} />
        Generate AI Draft
      </Button>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Generate AI Draft for &quot;{chapterTitle}&quot;</DialogTitle>
            <DialogDescription>
              {needsPro
                ? 'Drafting this chapter needs Pro.'
                : 'Answer questions about your chapter to generate a personalized draft.'}
            </DialogDescription>
          </DialogHeader>

          {isGenerating ? (
            <div className="py-8">
              <LoadingStateManager
                isLoading={true}
                operation="Generating Chapter Draft"
                progress={draftProgress.progress}
                estimatedTime={draftProgress.estimatedTimeRemaining}
                message="Analyzing your responses and creating narrative content..."
                inline
              />
            </div>
          ) : needsPro ? (
            <TrialChapterUsed bookId={bookId} chapterId={chapterId} onWriteMyself={() => setIsOpen(false)} />
          ) : !generatedDraft ? (
            <div className="space-y-6">
              {/* Writing Style Selection */}
              <div className="space-y-2">
                <Label htmlFor="draft-writing-style">Writing Style</Label>
                <Select
                  value={writingStyle}
                  onValueChange={(value) => {
                    styleTouchedRef.current = true;
                    setWritingStyle(value);
                  }}
                >
                  <SelectTrigger id="draft-writing-style">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WRITING_STYLES.map(style => (
                      <SelectItem key={style.value} value={style.value}>
                        {style.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Target Length */}
              <div className="space-y-2">
                <Label htmlFor="draft-target-length">Maximum Length</Label>
                <Select value={targetLength.toString()} onValueChange={(v) => setTargetLength(parseInt(v))}>
                  <SelectTrigger id="draft-target-length" aria-describedby="draft-target-length-hint">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="500">500 words (Short)</SelectItem>
                    <SelectItem value="1000">1,000 words (Medium)</SelectItem>
                    <SelectItem value="2000">2,000 words (Standard)</SelectItem>
                    <SelectItem value="3000">3,000 words (Long)</SelectItem>
                    <SelectItem value="5000">5,000 words (Extended)</SelectItem>
                  </SelectContent>
                </Select>
                <DraftLengthHint id="draft-target-length-hint" />
              </div>

              {/* Question/Answer Pairs */}
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <Label>Interview Questions</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addQuestion}
                  >
                    Add Question
                  </Button>
                </div>

                {isReadingAnswers ? (
                  <p role="status" className="text-sm text-muted-foreground">Reading your answers…</p>
                ) : questionResponses.map((qr, index) => (
                  <div key={index} className="space-y-2 p-4 border rounded-lg">
                    <div className="flex justify-between items-start">
                      <div className="flex-1 space-y-2">
                        <input
                          type="text"
                          aria-label={`Question ${index + 1}`}
                          placeholder="Enter your question..."
                          value={qr.question}
                          onChange={(e) => {
                            noteEdit();
                            const newResponses = [...questionResponses];
                            newResponses[index].question = e.target.value;
                            setQuestionResponses(newResponses);
                          }}
                          className="w-full px-3 py-2 border rounded-md"
                        />
                        <Textarea
                          aria-label={`Answer to question ${index + 1}`}
                          placeholder="Your answer..."
                          value={qr.answer}
                          onChange={(e) => handleResponseChange(index, e.target.value)}
                          rows={3}
                        />
                      </div>
                      {questionResponses.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeQuestion(index)}
                          className="ml-2"
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Generate Button */}
              <div className="flex justify-end gap-3">
                <Button
                  variant="outline"
                  onClick={() => setIsOpen(false)}
                  disabled={isGenerating}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleGenerateDraft}
                  disabled={isGenerating || !isReadyToGenerate()}
                >
                  {/* This branch only renders when !isGenerating; LoadingStateManager
                      (above) handles the generating state. */}
                  <HugeiconsIcon icon={SparklesIcon} size={16} className="mr-2" />
                  Generate Draft
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Generated Draft Display */}
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <Label>Generated Draft</Label>
                  <div className="text-sm text-muted-foreground">
                    {draftMetadata?.word_count || 0} words •
                    {' '}{draftMetadata?.estimated_reading_time || 0} min read
                  </div>
                </div>
                <DraftCheckNotice />
                <div className="border rounded-lg p-4 max-h-96 overflow-y-auto bg-muted/30">
                  <DraftText
                    className="prose prose-sm max-w-none dark:prose-invert"
                    html={sanitizedDraft || ''}
                  />
                </div>
              </div>

              {/* Suggestions */}
              {suggestions.length > 0 && (
                <div className="space-y-2">
                  <Label className="flex items-center gap-2">
                    <HugeiconsIcon icon={AlertCircleIcon} size={16} />
                    Improvement Suggestions
                  </Label>
                  <ul className="list-disc list-inside space-y-1 text-sm text-muted-foreground">
                    {suggestions.map((suggestion, index) => (
                      <li key={index}>{suggestion}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap justify-between gap-3">
                <Button
                  variant="outline"
                  onClick={() => {
                    setGeneratedDraft(null);
                    setDraftMetadata(null);
                    setSuggestions([]);
                  }}
                >
                  Generate New Draft
                </Button>
                <div className="flex gap-3">
                  <Button
                    variant="outline"
                    onClick={() => setIsOpen(false)}
                  >
                    Close
                  </Button>
                  <Button onClick={handleUseDraft}>
                    <HugeiconsIcon icon={File01Icon} size={16} className="mr-2" />
                    Use This Draft
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

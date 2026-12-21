import { ChapterStatus } from './chapter-tabs';

// Types for TOC generation wizard and components

export interface TocChapter {
  id: string;
  title: string;
  description: string;
  level: number;
  order: number;
  subchapters: TocSubchapter[];

  // NEW: Tab functionality fields
  status: ChapterStatus;
  word_count: number;
  last_modified?: string;
  estimated_reading_time: number;
  content_id?: string;
}

export interface TocSubchapter {
  id: string;
  title: string;
  description: string;
  level: number;
  order: number;
}

export interface TocData {
  chapters: TocChapter[];
  total_chapters: number;
  estimated_pages: number;
  structure_notes: string;
}

export interface TocReadiness {
  is_ready_for_toc: boolean;
  confidence_score: number;
  analysis: string;
  suggestions: string[];
  word_count: number;
  character_count: number;
  meets_minimum_requirements: boolean;
}

export interface QuestionResponse {
  question: string;
  answer: string;
}

export interface TocGenerationResult {
  toc: TocData;
  success: boolean;
  chapters_count: number;
  has_subchapters: boolean;
  /** TOC version read before generation; sent back as expected_version on accept (#753). */
  base_version?: number;
  /** Stored chapters with written content that accepting this proposal replaces (#753). */
  replaces_drafts?: number;
  /** Every stored chapter and subchapter, written or not (#1430). */
  replaces_chapters?: number;
  /** Interview answers deleted with them; null when they could not be counted (#1430). */
  replaces_answers?: number | null;
}

export enum WizardStep {
  CHECKING_READINESS = 'checking_readiness',
  NOT_READY = 'not_ready',
  ASKING_QUESTIONS = 'asking_questions',
  GENERATING = 'generating',
  REVIEW = 'review',
  ERROR = 'error'
}

export interface WizardState {
  step: WizardStep;
  readiness?: TocReadiness;
  questions?: string[];
  questionResponses: QuestionResponse[];
  generatedToc?: TocGenerationResult;
  error?: string;
  /** HTTP status of the failure, when known — 402 marks an entitlement denial (issue #247). */
  errorStatusCode?: number;
  /** True when AI is down until we fix it, so trying again cannot help (#1407). */
  errorIsOutage?: boolean;
  isLoading: boolean;
}

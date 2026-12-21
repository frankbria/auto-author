import { QuestionType } from '@/types/chapter-questions';

// #1051: the stored QuestionType values (persisted on questions, used by the backend templates)
// stay as they are; only these displayed labels are non-fiction. FOCUS_HINTS in
// question_templates.py says the same things to the model (#1453).
export const FOCUS_OPTIONS: { type: QuestionType; label: string; description: string }[] = [
  { type: QuestionType.CHARACTER, label: 'People', description: 'Clients, colleagues and others, and what happened with them' },
  { type: QuestionType.PLOT, label: 'How you do it', description: 'What you do, and in what order' },
  { type: QuestionType.SETTING, label: 'When it applies', description: 'When this works, and when it doesn\'t' },
  { type: QuestionType.THEME, label: 'Your opinion', description: 'What you think, and where you disagree with the usual advice' },
  { type: QuestionType.RESEARCH, label: 'Results', description: 'What changed, and how you know' },
];

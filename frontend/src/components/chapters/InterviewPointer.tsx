import { useState } from 'react';

/**
 * One line pointing an empty chapter at Interview Questions, the guided step
 * that leads to a first draft (#1409).
 *
 * Decided once, when the editor view opens: going on the first keystroke would
 * move the text under the cursor. Not rendered where the questions need Pro (#1418).
 */
export function InterviewPointer({ empty, onOpen }: { empty: boolean; onOpen: () => void }) {
  const [shown] = useState(empty);
  if (!shown) return null;
  return (
    <p className="border-b border-border bg-muted/30 px-4 text-sm text-muted-foreground">
      Not sure where to start?{' '}
      <button
        type="button"
        onClick={onOpen}
        className="inline-flex min-h-11 items-center text-left font-semibold text-foreground underline underline-offset-4"
      >
        Answer questions about this chapter
      </button>
    </p>
  );
}

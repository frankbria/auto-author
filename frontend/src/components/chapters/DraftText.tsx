import { useSeen } from '@/hooks/useSeen';
import { reportDraftSeen } from '@/lib/api/milestones';

/** A generated draft's preview. `html` must already be sanitized. */
export function DraftText({ html, className }: { html: string; className: string }) {
  const ref = useSeen<HTMLDivElement>((element) => {
    if (element.textContent?.trim()) reportDraftSeen();
  });
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Shown with every draft: the author answers for what it says (#1451). */
export function DraftCheckNotice() {
  return (
    <p className="text-sm font-medium text-foreground">
      Read this before you use it. AI can get names and numbers wrong, or add things you didn&apos;t say.
    </p>
  );
}

/** Under each dialog's length setting. */
export function DraftLengthHint({ id }: { id: string }) {
  return (
    <p id={id} className="text-xs text-muted-foreground">
      The draft works from what you told it, so short answers make a shorter draft.
    </p>
  );
}

import { useSeen } from '@/hooks/useSeen';
import { reportDraftSeen } from '@/lib/api/milestones';

/** A generated draft's preview. `html` must already be sanitized. */
export function DraftText({ html, className }: { html: string; className: string }) {
  const ref = useSeen<HTMLDivElement>((element) => {
    if (element.textContent?.trim()) reportDraftSeen();
  });
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

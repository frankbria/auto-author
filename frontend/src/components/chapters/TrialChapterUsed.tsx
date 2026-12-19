import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { useSeen } from '@/hooks/useSeen';
import { reportTrialNoticeSeen } from '@/lib/api/milestones';

export function UpgradeToProLink() {
  return (
    <Button asChild className="min-h-[44px]">
      <Link href="/dashboard/settings?tab=billing">Upgrade to Pro</Link>
    </Button>
  );
}

/** A ref for a notice that the trial doesn't cover a chapter: seeing it is meeting the limit (#1385). */
export function useTrialNotice(bookId: string, chapterId: string) {
  return useSeen<HTMLDivElement>(() => reportTrialNoticeSeen(bookId, chapterId));
}

interface TrialChapterUsedProps {
  bookId: string;
  chapterId: string;
  onWriteMyself?: () => void;
}

/** In place of the interview or the draft form on a chapter the trial doesn't cover (#1418). */
export function TrialChapterUsed({ bookId, chapterId, onWriteMyself }: TrialChapterUsedProps) {
  const ref = useTrialNotice(bookId, chapterId);
  return (
    <div ref={ref} className="rounded-lg border border-border bg-card p-6 space-y-4">
      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-foreground">You&apos;ve used your trial chapter</h2>
        <p className="text-sm text-muted-foreground">
          The free trial covers the interview and AI draft for one chapter. With Pro, you can do both for
          every chapter. You can still write this chapter yourself.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <UpgradeToProLink />
        <Button variant="outline" className="min-h-[44px]" onClick={onWriteMyself}>
          Write it myself
        </Button>
      </div>
    </div>
  );
}

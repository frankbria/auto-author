import { useEffect, useState } from 'react';
import bookClient from '@/lib/api/bookClient';

const EVENT = 'trialChapterChanged';

/**
 * Asks the server again which chapter the trial covers (#1418). Call it when a
 * draft request ends, since a draft uses the chapter and an outage gives it
 * back, and when a request for questions is refused.
 */
export function recheckTrialChapter() {
  window.dispatchEvent(new Event(EVENT));
}

/**
 * Whether this chapter's interview and AI draft need Pro, because the free trial
 * was used on another one. Null until the server has answered. If it can't, the
 * chapter is offered as usual: the server refuses what the plan doesn't cover.
 *
 * Asked again when the window regains focus: they may have upgraded in another tab.
 */
export function useChapterNeedsPro(bookId: string, chapterId: string): boolean | null {
  const key = `${bookId}/${chapterId}`;
  const [answer, setAnswer] = useState<{ key: string; needsPro: boolean } | null>(null);

  useEffect(() => {
    let latest = 0;
    const ask = async () => {
      const asked = ++latest;
      try {
        const needsPro = await bookClient.chapterNeedsPro(bookId, chapterId);
        if (asked === latest) setAnswer({ key, needsPro: !!needsPro });
      } catch {
        // A failed recheck leaves the last answer standing.
        if (asked === latest) setAnswer((last) => (last?.key === key ? last : { key, needsPro: false }));
      }
    };
    void ask();
    window.addEventListener(EVENT, ask);
    window.addEventListener('focus', ask);
    return () => {
      latest = -1; // no answer still on its way is for this chapter now
      window.removeEventListener(EVENT, ask);
      window.removeEventListener('focus', ask);
    };
  }, [bookId, chapterId, key]);

  return answer?.key === key ? answer.needsPro : null;
}

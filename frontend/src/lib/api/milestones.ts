import * as Sentry from '@sentry/nextjs';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1';

let failureReported = false;

async function send(path: string, body?: object): Promise<void> {
  try {
    // Plain fetch, not apiFetch: an ended session must not move the writer off the page for this.
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: body && JSON.stringify(body),
      keepalive: true,
    });
    if (response.ok || [401, 403, 429].includes(response.status)) return;
    throw new Error(`Progress milestone refused: ${response.status}`);
  } catch (error) {
    if (failureReported) return;
    failureReported = true;
    Sentry.captureException(error, { tags: { feature: 'milestones' } });
  }
}

// The steps only the page can see (#1385); the server records the others itself.
// Nothing waits for these, and a failure is reported to us, once per page load,
// never to the writer. The server keeps the first date only, so repeats are harmless.

/** An AI draft with text in it is on the screen. */
export function reportDraftSeen(): void {
  void send('/users/me/milestones', { step: 'preview' });
}

/** The page is showing that the trial doesn't cover this chapter. */
export function reportTrialNoticeSeen(bookId: string, chapterId: string): void {
  void send(`/books/${bookId}/chapters/${chapterId}/trial/seen`);
}

export function resetMilestonesForTests(): void {
  failureReported = false;
}

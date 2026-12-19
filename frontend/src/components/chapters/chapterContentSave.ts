import * as Sentry from '@sentry/nextjs';
import bookClient, { type ChapterSaveConflict } from '@/lib/api/bookClient';
import { announceChapterSaved } from '@/hooks/useChapterSaved';
import { signOutCount, signOutUnderway } from '@/lib/sign-out';
import {
  ChapterBackup,
  getValidatedItem,
  setValidatedItem,
  validateChapterBackup,
} from '@/lib/storage/dataValidator';

export const chapterBackupKey = (bookId: string, chapterId: string) =>
  `chapter-backup-${bookId}-${chapterId}`;

/** An edit not yet confirmed saved, tagged with the chapter it was typed into. */
export interface PendingChapterEdit {
  bookId: string;
  chapterId: string;
  content: string;
}

/**
 * The server copy of each chapter this editor last saw (#760): its save token,
 * echoed verbatim as expected_last_modified, and its text. Keyed by
 * chapterBackupKey. A chapter with no entry saves unconditionally.
 */
export type SeenChapters = Map<string, { lastModified?: string | null; content: string }>;

// The AI drafts put in each chapter since its last save that held one (#1385).
const newDrafts = new Map<string, string[]>();

/** An AI draft was put in the chapter: the next save that works and still holds it says so. */
export function noteDraftUsed(bookId: string, chapterId: string, html: string): void {
  const key = chapterBackupKey(bookId, chapterId);
  newDrafts.set(key, [...(newDrafts.get(key) ?? []), html]);
}

export function resetNewDraftsForTests(): void {
  newDrafts.clear();
}

/** The text's words. Parsed first, so a draft and the editor's copy of it read the same. */
const wordsOf = (html: string) =>
  new DOMParser()
    .parseFromString(html, 'text/html')
    .body.innerHTML.replace(/<[^>]*>|&nbsp;/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

// Long enough that the writer's own words don't match a draft by chance.
const RUN_OF_WORDS = 12;

/**
 * Whether an edit holds a draft put in since the last save: any 12 words of it in
 * a row, or all of a shorter one. Read from the text, not from what was pressed,
 * because a draft can be undone, redone or written over before the save, and the
 * date this records can never be corrected.
 */
function holdsNewDraft({ bookId, chapterId, content }: PendingChapterEdit): boolean {
  const drafts = newDrafts.get(chapterBackupKey(bookId, chapterId));
  if (!drafts) return false;
  const text = ` ${wordsOf(content).join(' ')} `;
  return drafts.some((draft) => {
    const words = wordsOf(draft);
    const run = Math.min(RUN_OF_WORDS, words.length);
    return run > 0 && words.some((_, i) => i + run <= words.length && text.includes(` ${words.slice(i, i + run).join(' ')} `));
  });
}

export const isChapterConflict = (err: unknown): err is ChapterSaveConflict =>
  (err as { statusCode?: unknown } | null)?.statusCode === 409;

export const isChapterTooLarge = (err: unknown) =>
  (err as { statusCode?: unknown } | null)?.statusCode === 413;

// Saves still on their way, by book.
const underway = new Map<string, Set<Promise<unknown>>>();
function track<T>(bookId: string, save: Promise<T>): Promise<T> {
  const saves = underway.get(bookId) ?? new Set();
  underway.set(bookId, saves.add(save));
  const done = () => void saves.delete(save);
  save.then(done, done);
  return save;
}

/**
 * Settles once the book's chapter saves have, or after 10 seconds. Saving a
 * chapter also changes the outline's version (its word counts), so an outline
 * read during the save made on leaving the editor would already be out of date,
 * and the writer's own save of it refused (#1440).
 */
export async function chapterSavesSettled(bookId: string): Promise<void> {
  const saves = underway.get(bookId);
  if (!saves?.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const longEnough = new Promise((resolve) => { timer = setTimeout(resolve, 10_000); });
  await Promise.race([Promise.allSettled(saves), longEnough]);
  clearTimeout(timer);
}

/**
 * Saves an edit on the token last seen for its chapter, and records the token
 * the save returns before resolving, so a save queued behind this one sends it.
 */
export function saveChapterEdit(
  edit: PendingChapterEdit,
  seen: SeenChapters,
  options: { keepalive?: boolean } = {}
) {
  return track(edit.bookId, sendChapterEdit(edit, seen, options));
}

async function sendChapterEdit(edit: PendingChapterEdit, seen: SeenChapters, options: { keepalive?: boolean }) {
  const key = chapterBackupKey(edit.bookId, edit.chapterId);
  const known = seen.get(key);
  // Read now: a draft used while this save is on its way isn't in it.
  const hasNewDraft = holdsNewDraft(edit);
  const send = (expectedLastModified: string | null | undefined) =>
    bookClient.saveChapterContent(edit.bookId, edit.chapterId, edit.content, true, {
      ...options,
      ...(hasNewDraft && { hasNewDraft }),
      expectedLastModified,
    });
  let result;
  try {
    result = await send(known?.lastModified);
  } catch (err) {
    // A status change moves the token without touching the text. If the text is
    // still the copy this editor last saw, no one's words are at stake: resend
    // once on the new token. Any other conflict is the writer's call.
    if (!known || !isChapterConflict(err) || err.currentContent !== known.content) throw err;
    result = await send(err.currentLastModified);
  }
  if (hasNewDraft) newDrafts.delete(key);
  seen.set(key, { lastModified: result.last_modified, content: edit.content });
  const { word_count, estimated_reading_time, status, last_modified } = result;
  if (word_count !== undefined) {
    announceChapterSaved(edit.bookId, edit.chapterId, {
      word_count,
      last_modified,
      ...(estimated_reading_time !== undefined && { estimated_reading_time }),
      ...(status && { status }),
    });
  }
  return result;
}

/**
 * Flushes an edit the page is leaving (pagehide, #875). The page may be gone
 * before the keepalive request is sent, notably behind a save in flight, so the
 * edit is backed up synchronously first; a save that lands clears the backup.
 */
export function flushChapterContentOnPageHide(
  edit: PendingChapterEdit,
  seen: SeenChapters,
  inFlightSave: Promise<unknown> | null,
  startedIn: number = signOutCount()
): Promise<FlushOutcome> {
  backupChapterContent(edit, new Error('Not saved yet: the page was closed'), startedIn);
  return flushChapterContent(edit, seen, inFlightSave, startedIn);
}

export const chapterDroppedKey = (bookId: string, chapterId: string) =>
  `chapter-dropped-${bookId}-${chapterId}`;

/**
 * Keeps text the writer dropped by reloading the server copy (#760). It is a
 * different version from anything saved later, so it has its own key: a later
 * save neither clears it nor, when it fails, overwrites it. Returns whether it
 * was stored.
 */
export function keepDroppedChapterText({ bookId, chapterId, content }: PendingChapterEdit): boolean {
  const kept: ChapterBackup = {
    content,
    timestamp: Date.now(),
    error: 'Replaced by the newer version on Reload',
  };
  return setValidatedItem(chapterDroppedKey(bookId, chapterId), kept, validateChapterBackup);
}

// When each kind of failure was last reported. Autosave retries every few
// seconds while the server is away, and its backup with it, so a kind is
// reported once and then again only after this long or after a save has worked.
const REPORT_AGAIN_MS = 5 * 60 * 1000;
const lastReported = new Map<string, number>();

/**
 * Report a chapter that could not be saved, backed up or restored (#813).
 * These went to the console and nowhere else. The error and two tags are
 * sent, never the chapter's text: a failed save's error is about the response.
 */
export function reportSaveFailure(
  operation: 'auto-save' | 'manual-save' | 'leave-save' | 'backup' | 'restore' | 'load',
  error: unknown
): void {
  const last = lastReported.get(operation);
  if (last !== undefined && Date.now() - last < REPORT_AGAIN_MS) return;
  lastReported.set(operation, Date.now());
  Sentry.captureException(error, { tags: { feature: 'autosave', operation } });
}

/** A save worked, so the next failure is a new one and is reported. */
export function saveSucceeded(): void {
  lastReported.clear();
}

/**
 * Keeps content that failed to save in localStorage. Returns whether it was stored.
 *
 * Not once the user has chosen to sign out (#1091): sign-out removes their writing
 * from this browser, and a save that fails after it, however late, would write
 * the text back. Edits waiting to save were saved, or backed up and warned
 * about, before the sign-out began. `startedIn` is signOutCount() when the save,
 * or the editor it belongs to, started.
 */
export function backupChapterContent(
  edit: PendingChapterEdit,
  err: unknown,
  startedIn: number = signOutCount()
): boolean {
  if (signOutUnderway() || signOutCount() !== startedIn) return false;
  const backup: ChapterBackup = {
    content: edit.content,
    timestamp: Date.now(),
    error: err instanceof Error ? err.message : 'Unknown error',
    ...(holdsNewDraft(edit) && { hasNewDraft: true }),
  };
  const stored = setValidatedItem(chapterBackupKey(edit.bookId, edit.chapterId), backup, validateChapterBackup);
  // The save failed and so did this: the text is now only in the editor.
  if (!stored) reportSaveFailure('backup', new Error('Chapter backup could not be written'));
  return stored;
}

/**
 * Saves an edit the editor is leaving behind (unmount or chapter change, #757).
 * Nothing is left on screen to report a failure to, so a failed save becomes the
 * backup the editor offers to restore next time that chapter opens.
 *
 * A save still in flight goes first. Otherwise its older content could land
 * after this edit, and its success handler could clear this edit's backup. It
 * also moves the chapter's token, which this save then sends.
 *
 * An editor that outlived a sign-out (#1091) has nothing to save: the user
 * already chose what happens to its text, and there is no session to save with.
 */
/** Saved; not saved but backed up in this browser; or not saved and not kept anywhere. */
export type FlushOutcome = 'saved' | 'kept' | 'lost';

export function flushChapterContent(
  edit: PendingChapterEdit,
  seen: SeenChapters,
  inFlightSave: Promise<unknown> | null = null,
  startedIn: number = signOutCount()
): Promise<FlushOutcome> {
  return track(edit.bookId, saveOnLeaving(edit, seen, inFlightSave, startedIn));
}

async function saveOnLeaving(
  edit: PendingChapterEdit,
  seen: SeenChapters,
  inFlightSave: Promise<unknown> | null,
  startedIn: number
): Promise<FlushOutcome> {
  if (signOutCount() !== startedIn) return 'lost';
  await inFlightSave?.catch(() => {});
  try {
    // A conflict lands in the backup too: leaving never overwrites the other copy.
    await saveChapterEdit(edit, seen, { keepalive: true });
    saveSucceeded();
    localStorage.removeItem(chapterBackupKey(edit.bookId, edit.chapterId));
    return 'saved';
  } catch (err) {
    console.error('Failed to save chapter content on leaving it:', err);
    // A conflict is an answer, not a failure: the other copy stands and this one is kept.
    if (!isChapterConflict(err)) reportSaveFailure('leave-save', err);
    return backupChapterContent(edit, err, startedIn) ? 'kept' : 'lost';
  }
}

// Whether a restorable backup exists for a chapter. Read on every render through
// useSyncExternalStore, so it is keyed to the chapter on screen and always agrees
// with storage (#584). Validation parses a whole chapter, so it only runs when the
// stored string changes; an unchanged string reuses the last answer.
const backupCache = new Map<string, { raw: string; valid: boolean }>();
export function readHasBackup(key: string): boolean {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return false;
  }
  if (raw === null) return false;
  const cached = backupCache.get(key);
  if (cached?.raw === raw) return cached.valid;
  const valid = getValidatedItem<ChapterBackup>(key, validateChapterBackup) !== null;
  backupCache.set(key, { raw, valid });
  return valid;
}

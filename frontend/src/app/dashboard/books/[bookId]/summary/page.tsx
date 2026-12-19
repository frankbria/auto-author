/* eslint-disable react/no-unescaped-entities */
'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter, useParams } from 'next/navigation';
import bookClient from '@/lib/api/bookClient';
import {
  SUMMARY_MIN_WORDS,
  SUMMARY_MIN_CHARACTERS,
  countSummaryWords,
  countSummaryCharacters,
  getSummaryReadinessError,
} from '@/lib/constants/summary-readiness';
import {
  describeSpeechError,
  SPEECH_UNSUPPORTED_MESSAGE,
} from '@/lib/voice/speechRecognitionErrors';
import { useSpeechRecognitionSupported } from '@/lib/voice/useSpeechRecognitionSupported';
import { SummarySaveNotices } from '@/components/books/SummarySaveNotices';
import { readStored, removeStored, writeStored } from '@/lib/storage/safeLocalStorage';
import { beforeSignOut, savedNow, signOutCount, trackSave } from '@/lib/sign-out';

// Where a summary whose save failed is kept (#832): apart from the working copy,
// which every load and every keystroke writes over.
const unsavedKey = (bookId: string) => `book-summary-unsaved-${bookId}`;

// The latest summary save of each book, across visits (#1091). The server keeps
// whichever save lands last, with no version check, so every save of a book
// goes out after the one before it: a page's leaving save cannot land after a
// newer save from the next visit to the same book.
const summarySaves = new Map<string, Promise<boolean>>();

export default function BookSummaryPage() {
  const router = useRouter();
  const params = useParams();
  const bookId = typeof params?.bookId === 'string' ? params.bookId : Array.isArray(params?.bookId) ? params.bookId[0] : '';
  const [summary, setSummary] = useState('');
  // Two flags, because these were one and that one meant two things (#584). The
  // fetch and the save both wrote the single flag, and its only reader was the
  // submit button — so while the page was *loading* the summary, its button
  // already read "Saving...", before anything had been saved.
  //
  // `loadedFor` is the raw fact the effect learns: which visit's load settled.
  // "Still loading" is derived from it, which also covers the no-bookId case
  // (nothing to load, so nothing to wait for) without an effect having to
  // announce it. Keyed by book rather than a boolean, so the render that switches
  // books already reads as not loaded; a boolean reset in the effect cleanup
  // arrived one render late and let auto-save erase the next book's draft (#718).
  // Keyed by visit, not only book: going A → B → A before B settles would
  // otherwise find A's first load still recorded and treat the return as loaded.
  const [visit, setVisit] = useState(0);
  const loadKey = `${bookId}:${visit}`;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const summaryLoaded = loadedFor === loadKey;
  const [isSaving, setIsSaving] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [error, setError] = useState('');
  // Advertised capability must match reality: this button used to render enabled
  // in Firefox/Safari and over plain HTTP, and only failed on click (#348).
  const voiceSupported = useSpeechRecognitionSupported();
  // Interim results were thrown away, so nothing showed until a phrase
  // finalised and the surface looked frozen while listening.
  const [interimTranscript, setInterimTranscript] = useState('');
  const saveTimeout = useRef<NodeJS.Timeout | null>(null);
  const lastSaved = useRef('');
  // A save that failed (#832). `kept` is whether the text is at least in this
  // browser: storage can refuse too, and then it is nowhere but the field.
  const [saveFailure, setSaveFailure] = useState<{ kept: boolean } | null>(null);
  // Text from an earlier visit whose save failed, which the server never got.
  const [unsavedDraft, setUnsavedDraft] = useState<string | null>(null);
  // While that text is on offer its stored copy is not this visit's to remove:
  // a later save that works is of something else.
  const draftOnOffer = useRef(false);
  // The book on screen, for a save that comes back after the page has moved on:
  // this page stays mounted from one book to the next.
  const shownBookRef = useRef(bookId);
  useEffect(() => {
    shownBookRef.current = bookId;
  }, [bookId]);
  const saveInFlight = useRef(false);
  const savingRef = useRef<Promise<boolean> | null>(null);
  // The sign-out count this page opened in (#1091). Once the user has signed
  // out, the page may stay up until the next one replaces it; nothing it does
  // meanwhile (a keystroke, a dictation result, a retry, a late failure) writes
  // their text back to the browser the sign-out cleared.
  const openedIn = useRef(signOutCount());
  // The text in the field now, for a sign-out that waits on a save (#1091).
  const latestSummary = useRef(summary);
  useEffect(() => {
    latestSummary.current = summary;
  }, [summary]);
  const loadedRef = useRef(summaryLoaded);
  useEffect(() => {
    loadedRef.current = summaryLoaded;
  }, [summaryLoaded]);
  const persist = useCallback((text: string) => {
    saveInFlight.current = true;
    // Resolves whether the text is safe: on the server, or kept in this browser.
    const send = () => bookClient.saveBookSummary(bookId, text);
    const earlier = summarySaves.get(bookId);
    const saving = (earlier ? earlier.then(send) : send())
      .then((data) => {
        savedNow(`summary:${bookId}`);
        // A save of another book says nothing about the one on screen, but a
        // stored copy of this very text is redundant now: left, a sign-out
        // would ask about writing that is saved.
        if (shownBookRef.current !== bookId) {
          if (readStored(unsavedKey(bookId)) === text) removeStored(unsavedKey(bookId));
          return true;
        }
        lastSaved.current = data.summary;
        if (!draftOnOffer.current) removeStored(unsavedKey(bookId));
        setSaveFailure(null);
        return true;
      })
      .catch(() => {
        if (signOutCount() !== openedIn.current) return false;
        // The text exists only here now. It is kept under its own key, which the
        // next load does not write over, and the writer is told (#832). Kept for
        // its own book whichever book is on screen; told only if it is this one.
        const kept = writeStored(unsavedKey(bookId), text);
        if (shownBookRef.current === bookId) setSaveFailure({ kept });
        return kept;
      })
      .finally(() => {
        saveInFlight.current = false;
        if (summarySaves.get(bookId) === saving) summarySaves.delete(bookId);
      });
    summarySaves.set(bookId, saving);
    savingRef.current = saving;
    return saving;
  }, [bookId]);
  const [summaryHistory, setSummaryHistory] = useState<unknown[]>([]);
  // Derived during render, not mirrored into state via an effect (#584,
  // react-hooks/set-state-in-effect). `getSummaryReadinessError` is a pure
  // function of `summary`, so storing it cost an extra render pass on every
  // keystroke and could show a stale error for one frame.

  // Which copy of the summary wins (#718). The server copy is the source of
  // truth and replaces the field when it loads, except over anything the user
  // typed while it was loading. The localStorage draft is the fallback when the
  // load fails. A book change starts from that book's state: the app router keeps
  // this page mounted across `[bookId]`, so the previous book's text is cleared
  // during render rather than shown, or saved, under the next book.
  const userEditedRef = useRef(false);
  // The same fact for the render, which can't read a ref: an empty field is only
  // an error once the writer has been in it (#1420).
  const [edited, setEdited] = useState(false);
  const editSummary = (next: string | ((prev: string) => string)) => {
    userEditedRef.current = true;
    setEdited(true);
    setSummary(next);
  };
  const [summaryFor, setSummaryFor] = useState(bookId);
  if (summaryFor !== bookId) {
    setSummaryFor(bookId);
    setVisit(visit + 1);
    setSummary('');
    setEdited(false);
    setSummaryHistory([]);
    setSaveFailure(null);
    setUnsavedDraft(null);
  }

  // Load summary and history from remote on mount
  useEffect(() => {
    if (!bookId) return;
    let ignore = false;
    userEditedRef.current = false;
    lastSaved.current = '';
    draftOnOffer.current = false;
    bookClient.getBookSummary(bookId)
      .then((data) => {
        if (ignore) return;
        setSummaryHistory(data.summary_history || []);
        lastSaved.current = data.summary || '';
        if (!userEditedRef.current) setSummary(data.summary || '');
        // What a failed save left behind last time. The server's copy is shown;
        // the other is kept and offered, not written over (#832).
        const unsaved = readStored(unsavedKey(bookId));
        if (unsaved !== null && unsaved !== (data.summary || '')) {
          draftOnOffer.current = true;
          setUnsavedDraft(unsaved);
        } else {
          removeStored(unsavedKey(bookId));
        }
      })
      .catch(() => {
        if (ignore || userEditedRef.current) return;
        const local = readStored(`book-summary-${bookId}`);
        if (local) {
          // Shown, not saved: the server may hold a newer copy and only failed to
          // load. Baselining it means auto-save waits for a real edit (#718).
          lastSaved.current = local;
          setSummary(local);
        }
      })
      .finally(() => {
        if (!ignore) setLoadedFor(loadKey);
      });
    return () => {
      ignore = true;
    };
  }, [bookId, loadKey]);

  // Auto-save to localStorage and remote (debounced). Not the untouched field
  // before the load settles: on mount `summary` is still empty, and writing it
  // would erase the stored draft before a failed load could fall back to it. An
  // edit made during the load is saved at once, or a refresh mid-load loses it
  // (#718).
  useEffect(() => {
    if (!bookId || (!summaryLoaded && !userEditedRef.current) || signOutCount() !== openedIn.current) return;
    // Save to localStorage. A browser that is full, or set to keep nothing,
    // throws here; the save to the server below still has to happen.
    writeStored(`book-summary-${bookId}`, summary);
    // Debounce remote save
    if (saveTimeout.current) clearTimeout(saveTimeout.current);
    if (summary !== lastSaved.current) {
      saveTimeout.current = setTimeout(() => {
        persist(summary);
      }, 1000);
    }
    return () => {
      if (saveTimeout.current) clearTimeout(saveTimeout.current);
    };
  }, [summary, bookId, summaryLoaded, persist]);

  // An explicit sign-out saves the text still inside the delay above, while the
  // session can, and waits for a save in flight (#1091). The working copy is
  // removed by the sign-out, so a save that fails leaves the unsaved copy, which
  // sign-out asks about before removing it.
  useEffect(() => {
    // Once this registration ends (another book, or the page closed), the refs
    // below belong to whatever replaced it: a handler still awaiting stops,
    // rather than save that text under this book. Leaving saves its own text.
    let current = true;
    const unregister = beforeSignOut(async () => {
        await savingRef.current;
        if (!current) return false;
        if (!bookId || (!loadedRef.current && !userEditedRef.current)) return false;
        if (saveTimeout.current) clearTimeout(saveTimeout.current);
        // Text typed while a save runs is saved too; text whose save failed is
        // not tried again here, but reported, so the user is asked about it even
        // if the browser could not keep a copy.
        let tried: string | null = null;
        for (let round = 0; round < 3; round++) {
          const text = latestSummary.current;
          if (text === lastSaved.current || text === tried) break;
          tried = text;
          await persist(text);
          if (!current) return false;
        }
        return latestSummary.current !== lastSaved.current;
    });
    return () => {
      current = false;
      unregister();
    };
  }, [bookId, persist]);

  // Leaving the page (or the book) inside the save delay saves the text rather
  // than dropping it (#1091): its only other copy is the working copy, which a
  // sign-out removes. The sign-out waits for this save; a failure keeps the
  // unsaved copy, which it asks about.
  useEffect(
    () => () => {
      const text = latestSummary.current;
      // Only what the writer typed on this visit; the loaded text is not theirs to resend.
      if (!bookId || !userEditedRef.current || text === lastSaved.current) return;
      if (signOutCount() !== openedIn.current) return;
      // persist() sends it after any save of this book still running.
      void trackSave(`summary:${bookId}`, persist(text), openedIn.current);
    },
    [bookId, persist]
  );

  // A failed save is tried again by Try again and by the browser coming back
  // online, not only by a change to the text (#1047). Never over a save in flight.
  const retrySave = () => {
    if (!saveInFlight.current && signOutCount() === openedIn.current) persist(summary);
  };
  useEffect(() => {
    if (!saveFailure) return;
    window.addEventListener('online', retrySave);
    return () => window.removeEventListener('online', retrySave);
  });

  // Derived, not stored: with no book there is nothing to load, so nothing to
  // wait for, and the effect never has to say so.
  const isLoadingSummary = Boolean(bookId) && !summaryLoaded;
  const inputError = getSummaryReadinessError(summary);
  const shownError = summary || edited ? inputError : '';

  // Speech recognition setup
  const recognitionRef = useRef<SpeechRecognition | null>(null);


  // Release the microphone if this page unmounts mid-dictation (#348).
  // Handlers are detached first so stop()'s onend cannot setState after unmount.
  useEffect(() => {
    return () => {
      const recognition = recognitionRef.current;
      if (!recognition) {
        return;
      }
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.stop();
      } catch {
        // Already stopped — nothing to release.
      }
      recognitionRef.current = null;
    };
  }, []);

  const startListening = () => {
    const SpeechRecognitionCtor =
      (window.SpeechRecognition || window.webkitSpeechRecognition) as typeof SpeechRecognition | undefined;
    if (!voiceSupported || !SpeechRecognitionCtor) {
      setError(SPEECH_UNSUPPORTED_MESSAGE);
      return;
    }
    setError('');
    setIsListening(true);
    const recognition = new SpeechRecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      let transcript = '';
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          transcript += event.results[i][0].transcript;
        } else {
          // Surface in-progress speech so the page shows something while
          // listening instead of appearing frozen until a phrase finalises.
          interim += event.results[i][0].transcript;
        }
      }
      setInterimTranscript(interim);
      if (transcript) {
        editSummary(prev => (prev ? prev + ' ' : '') + transcript.trim());
      }
    };
    recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
      // Benign codes (no-speech/aborted) end the session silently; the rest get
      // actionable copy rather than the raw code (#348).
      const message = describeSpeechError(event.error);
      if (message) {
        setError(message);
      }
      setIsListening(false);
      setInterimTranscript('');
    };
    recognition.onend = () => {
      setIsListening(false);
      setInterimTranscript('');
    };
    recognitionRef.current = recognition;
    recognition.start();
  };

  const stopListening = () => {
    if (recognitionRef.current) {
      recognitionRef.current.onresult = null;
      recognitionRef.current.onerror = null;
      recognitionRef.current.onend = null;
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }
    setInterimTranscript('');
    setIsListening(false);
  };

  // Add revert handler (type-safe)
  type Revision = { summary: string; timestamp?: string };
  const handleRevert = (revIdx: number) => {
    const rev = summaryHistory[revIdx] as Revision;
    if (rev && typeof rev.summary === 'string') {
      editSummary(rev.summary);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = getSummaryReadinessError(summary);
    if (validation) {
      setError(validation);
      return;
    }
    setIsSaving(true);
    setError('');
    try {
      await bookClient.saveBookSummary(bookId, summary);
      router.push(`/dashboard/books/${bookId}/generate-toc`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setIsListening(false);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="container mx-auto px-4 py-8 max-w-3xl">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-foreground mb-3">Provide a Summary</h1>
        <p className="text-muted-foreground">
          Describe your book's main concepts and structure. This summary will be used to generate a Table of Contents.
        </p>
      </div>
      {/* role="alert" so a screen reader announces a dictation failure instead of
          leaving it silently on screen (#348). */}
      {error && (
        <div
          role="alert"
          className="p-4 mb-6 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 text-red-700 dark:text-red-400"
        >
          {error}
        </div>
      )}
      <SummarySaveNotices
        saveFailure={saveFailure}
        unsavedDraft={unsavedDraft}
        onRetry={retrySave}
        onRestore={() => {
          if (unsavedDraft === null) return;
          // Restored, it is the working copy, and saving it is what clears the stored one.
          draftOnOffer.current = false;
          editSummary(unsavedDraft);
          setUnsavedDraft(null);
        }}
        onDiscard={() => {
          draftOnOffer.current = false;
          removeStored(unsavedKey(bookId));
          setUnsavedDraft(null);
        }}
      />
      <div className="bg-card border border-border rounded-lg p-6">
        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <div className="flex justify-between items-center mb-2">
              <label className="text-muted-foreground" htmlFor="summary">Book Summary</label>
              <div className="flex gap-2">
                {/* Only offered where it can actually work — previously this
                    rendered enabled in Firefox/Safari and over plain HTTP, and
                    failed only once clicked (#348). */}
                {voiceSupported && (
                  <>
                    <button
                      type="button"
                      onClick={startListening}
                      disabled={isListening}
                      aria-pressed={isListening}
                      className={`px-3 py-1 rounded-md text-sm ${
                        isListening
                          ? 'bg-red-600 text-white'
                          : 'bg-secondary hover:bg-secondary/80 text-secondary-foreground'
                      }`}
                    >
                      {isListening ? 'Listening...' : '🎤 Voice Input'}
                    </button>
                    {isListening && (
                      <button
                        type="button"
                        onClick={stopListening}
                        className="px-3 py-1 rounded-md text-sm bg-secondary hover:bg-secondary/80 text-secondary-foreground border border-border"
                      >
                        Stop
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            {/* aria-invalid tells assistive tech the field is in an error
                state, and aria-describedby points at the message explaining why
                — previously the readiness error was visible text with nothing
                associating it to the field (#349). */}
            <textarea
              id="summary"
              value={summary}
              onChange={(e) => editSummary(e.target.value)}
              rows={10}
              className="w-full bg-background border border-border rounded-md py-2 px-3 text-foreground"
              placeholder="Describe your book's main concepts, structure, and key points that should be organized into chapters..."
              required
              aria-invalid={Boolean(shownError)}
              aria-describedby={shownError ? 'summary-input-error summary-help' : 'summary-help'}
            ></textarea>

            {/* Dictation status, announced politely. A voice-only affordance with
                no live region gives a screen-reader user no way to know whether
                the mic is live (#348) — mirrors VoiceTextInput. */}
            <div role="status" aria-live="polite" className="sr-only">
              {isListening ? 'Recording started - speak now' : ''}
            </div>

            {/* In-progress speech, so the page visibly responds while listening
                instead of staying blank until a phrase finalises. */}
            {isListening && interimTranscript && (
              <div
                className="mt-2 text-sm italic text-muted-foreground"
                data-testid="summary-interim-transcript"
              >
                {interimTranscript}
              </div>
            )}

            {!voiceSupported && (
              <div className="mt-2 text-xs text-muted-foreground">
                {SPEECH_UNSUPPORTED_MESSAGE}
              </div>
            )}

            <div className="flex justify-between text-xs text-muted-foreground mt-1">
              <span>{countSummaryWords(summary)} / {SUMMARY_MIN_WORDS} words</span>
              <span>{countSummaryCharacters(summary)} / {SUMMARY_MIN_CHARACTERS} characters</span>
            </div>
            {shownError && (
              // Polite, not alert: this fires on every keystroke while the
              // summary is below the minimum, and an assertive region would
              // interrupt the user continuously as they type.
              <div
                id="summary-input-error"
                role="status"
                aria-live="polite"
                className="text-red-700 dark:text-red-400 text-xs mt-1"
              >
                {shownError}
              </div>
            )}
            <div id="summary-help" className="text-xs text-muted-foreground mt-2">
              <div>Guidelines: Aim for 1-3 paragraphs. Include the main idea, who it&apos;s for and the key themes. At least {SUMMARY_MIN_WORDS} words and {SUMMARY_MIN_CHARACTERS} characters are required to generate a table of contents — the more detail you give, the better the result.</div>
              <div className="italic text-muted-foreground mt-1" data-testid="summary-example">
                Example: &quot;A practical guide for first-time managers in small companies. It covers running useful one-to-one meetings, giving honest feedback and delegating without micromanaging, with real examples and short exercises in every chapter, so readers can lead with confidence in their first 90 days.&quot;
              </div>
            </div>
          </div>
          <div className="flex justify-between mt-6">
            <button
              type="button"
              onClick={() => router.back()}
              className="px-4 py-2 bg-secondary hover:bg-secondary/80 text-secondary-foreground rounded-md"
            >
              Back
            </button>
            {/* Disabled for two different reasons (#684): saving, where the label
                is the only progress signal and keeps full opacity (6.29:1 rather
                than 2.29:1), and an invalid summary, where the greyed affordance
                is correct and WCAG 1.4.3 exempts it. */}
            <button
              type="submit"
              disabled={isSaving || isLoadingSummary || !!inputError}
              aria-busy={isSaving || undefined}
              className={`px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md ${
                isSaving ? 'disabled:opacity-100 cursor-progress' : 'disabled:opacity-50'
              }`}
            >
              {isSaving ? 'Saving...' : 'Continue to TOC Generation'}
            </button>
          </div>
        </form>
      </div>
      <div className="bg-card border border-border rounded-lg p-6 mt-8">
        <h2 className="text-lg font-semibold text-foreground mb-2">Revision History</h2>
        {summaryHistory.length === 0 ? (
          <div className="text-muted-foreground text-sm">No previous revisions yet.</div>
        ) : (
          <ul className="space-y-3">
            {summaryHistory.slice().reverse().map((rev, idx) => {
              const revision = rev as Revision;
              return (
                <li key={idx} className="border-b border-border pb-2">
                  <div className="flex justify-between items-center">
                    <div className="text-xs text-muted-foreground">
                      {revision.timestamp
                        ? new Date(revision.timestamp).toLocaleString()
                        : 'Unknown time'}
                    </div>
                    <button
                      className="text-indigo-700 dark:text-indigo-400 text-xs hover:underline"
                      onClick={() => handleRevert(summaryHistory.length - 1 - idx)}
                    >
                      Revert
                    </button>
                  </div>
                  <div className="text-foreground text-sm mt-1 whitespace-pre-line">
                    {revision.summary}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="mt-8 bg-card/50 border border-border rounded-lg p-4">
        <h3 className="text-foreground font-medium mb-2">💡 Tips for a good summary:</h3>
        <ul className="text-muted-foreground text-sm list-disc list-inside space-y-1">
          <li>Include the main topics you want to cover in your book</li>
          <li>Mention specific sections or chapters you have in mind</li>
          <li>Include your target audience and their needs</li>
          <li>Consider the overall structure (e.g., beginner to advanced)</li>
          <li>The more detail you provide, the better your TOC will be</li>
        </ul>
      </div>
    </div>
  );
}

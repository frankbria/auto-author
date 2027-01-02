/**
 * The FastAPI backend, signed in with the better-auth session cookie exactly as
 * the web app's browser sends it: the backend checks the cookie's signature and
 * looks the session up (backend/app/core/better_auth_session.py). No token of
 * our own, and no change on the server.
 */

export interface Book {
  id: string;
  title: string;
  subtitle?: string | null;
  genre?: string | null;
  updated_at: string;
  toc_items: { id: string; title: string; level: number }[];
}

/** A saved answer, as the server reads and saves it. */
export interface Answer {
  id: string;
  question_id: string;
  response_text: string;
  status: 'draft' | 'completed';
  word_count: number;
  /** The moment to send back as `basedOn` with the next save. */
  updated_at?: string | null;
}

/** What a recording came back as, for the person to check before saving. */
export interface Transcription {
  text: string;
  /** Seconds of audio charged to the voice-answer allowance. */
  seconds: number;
  upload_id: string;
  /** True when this was a retry of an upload already transcribed (nothing charged). */
  repeated: boolean;
  /** Seconds left in the tightest allowance, when the server counts them. */
  seconds_left: number | null;
}

/** The backend's `detail.error_code` values the app acts on. */
export type ApiErrorCode =
  | 'TERMS_NOT_ACCEPTED'
  | 'ANSWER_CHANGED'
  | 'TRANSCRIPTION_MINUTES_USED'
  | 'TRANSCRIPTION_NOT_AVAILABLE'
  | 'TRANSCRIPTION_IN_PROGRESS'
  | 'TRANSCRIPTION_FAILED'
  | 'UPLOAD_ID_REUSED'
  | 'RECORDING_TOO_LONG'
  | 'RECORDING_TOO_LARGE'
  | 'RECORDING_UNREADABLE';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The backend's `detail.error_code`, where the app acts on it. */
    readonly code?: ApiErrorCode,
    /** Seconds to wait before trying again, when the server says. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** A save lost to a newer answer: `current` is the answer as it stands now. */
export class AnswerChangedError extends ApiError {
  constructor(readonly current: Answer | null) {
    super(409, API_MESSAGES.answerChanged, 'ANSWER_CHANGED');
    this.name = 'AnswerChangedError';
  }
}

// The server writes these refusals for people to read, with nothing about
// buying anything, so the app shows its words as they are.
const VOICE_CODES: ReadonlySet<string> = new Set([
  'TRANSCRIPTION_MINUTES_USED',
  'TRANSCRIPTION_NOT_AVAILABLE',
  'TRANSCRIPTION_IN_PROGRESS',
  'TRANSCRIPTION_FAILED',
  'UPLOAD_ID_REUSED',
  'RECORDING_TOO_LONG',
  'RECORDING_TOO_LARGE',
  'RECORDING_UNREADABLE',
]);

export const API_MESSAGES = {
  signedOut: 'You’ve been signed out. Sign in again to carry on.',
  tooMany: 'Too many requests just now. Wait a moment, then try again.',
  server: 'Auto Author had a problem answering. Try again in a moment.',
  offline: 'Couldn’t reach Auto Author. Check your connection and try again.',
  unexpected: 'Auto Author sent something unexpected. Try again.',
  terms: 'Auto Author’s Terms of Service have changed. Accept them on the web, then come back.',
  answerChanged: 'This answer was changed somewhere else since you opened it.',
  recording: 'This recording couldn’t be turned into text. Try again in a moment.',
} as const;

/** A transcription can take a while for a ten-minute answer. */
const TRANSCRIBE_TIMEOUT_MS = 240_000;

/** The backend's largest page (GET /books/ limit). */
export const BOOKS_PAGE_SIZE = 100;
/** A bound on requests, well inside the backend's 60-a-minute limit. */
const MAX_BOOK_PAGES = 20;

export interface ApiClientOptions {
  baseUrl: string;
  /** "name=value; …" from secure storage (better-auth's Expo client). */
  getCookie: () => Promise<string>;
  /** Called on a 401: the session is gone, so the app returns to sign-in. */
  onSignedOut: () => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

type Detail = { error?: unknown; error_code?: unknown; current?: unknown } | string | undefined;

async function readDetail(response: Response): Promise<Detail> {
  const body = (await response.json().catch(() => null)) as { detail?: Detail } | null;
  return body?.detail;
}

export function createApiClient({ baseUrl, getCookie, onSignedOut, fetchImpl = fetch, timeoutMs = 15000 }: ApiClientOptions) {
  async function request<T>(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    { body, contentType, timeout = timeoutMs }: { body?: BodyInit; contentType?: string; timeout?: number } = {},
  ): Promise<T> {
    const cookie = await getCookie();
    if (!cookie) {
      onSignedOut();
      throw new ApiError(401, API_MESSAGES.signedOut);
    }
    let response: Response;
    // A plain timer: AbortSignal.timeout is not in every React Native runtime.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers: Record<string, string> = { Accept: 'application/json', Cookie: cookie };
    if (contentType) headers['Content-Type'] = contentType;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        body,
        // The cookie is set by hand above; "include" would let the platform's
        // own cookie store add or replace it.
        credentials: 'omit',
        signal: controller.signal,
      });
    } catch {
      throw new ApiError(0, API_MESSAGES.offline);
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 401) {
      onSignedOut();
      throw new ApiError(401, API_MESSAGES.signedOut);
    }
    if (!response.ok) {
      const detail = response.status === 500 ? undefined : await readDetail(response);
      const code = typeof detail === 'object' ? detail.error_code : undefined;
      const retryHeader = Number(response.headers?.get?.('Retry-After'));
      const retryAfter = Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : undefined;
      if (code === 'ANSWER_CHANGED' && typeof detail === 'object') {
        throw new AnswerChangedError((detail.current as Answer | null | undefined) ?? null);
      }
      if (typeof code === 'string' && VOICE_CODES.has(code) && typeof detail === 'object') {
        const message = typeof detail.error === 'string' && detail.error ? detail.error : API_MESSAGES.recording;
        throw new ApiError(response.status, message, code as ApiErrorCode, retryAfter);
      }
      if (response.status === 429) throw new ApiError(429, API_MESSAGES.tooMany, undefined, retryAfter);
      // require_current_terms (backend/app/core/security.py): the account must
      // accept new Terms, which the web's sign-in flow asks for.
      if (response.status === 403 && code === 'TERMS_NOT_ACCEPTED') {
        throw new ApiError(403, API_MESSAGES.terms, 'TERMS_NOT_ACCEPTED');
      }
      throw new ApiError(response.status, API_MESSAGES.server);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError(response.status, API_MESSAGES.unexpected);
    }
  }

  const get = <T,>(path: string) => request<T>('GET', path);

  const answerPath = (bookId: string, chapterId: string, questionId: string) =>
    `/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(chapterId)}/questions/${encodeURIComponent(questionId)}`;

  /** The saved answer to a question, or null when there is none yet. */
  async function getAnswer(bookId: string, chapterId: string, questionId: string): Promise<Answer | null> {
    const body = await get<{ response: Answer | null }>(`${answerPath(bookId, chapterId, questionId)}/response`);
    return body.response ?? null;
  }

  /**
   * Save the person's checked answer as completed, so the chapter's progress
   * counts it. `basedOn` is the `updated_at` of the answer they started from
   * (null when there was none): if the stored answer has changed since, this
   * throws AnswerChangedError with the current one instead of overwriting it.
   * Leave it undefined only to overwrite on purpose, after the person chose to.
   */
  async function saveAnswer(
    bookId: string,
    chapterId: string,
    questionId: string,
    text: string,
    basedOn?: string | null,
  ): Promise<Answer> {
    const payload: Record<string, unknown> = { response_text: text, status: 'completed' };
    if (basedOn !== undefined) payload.expected_updated_at = basedOn;
    const body = await request<{ response: Answer }>('PUT', `${answerPath(bookId, chapterId, questionId)}/response`, {
      body: JSON.stringify(payload),
      contentType: 'application/json',
    });
    return body.response;
  }

  /**
   * Send a recording to be turned into text. `uploadId` is made once per
   * recording (newUploadId) and sent again on every retry of it, so a retry is
   * never transcribed or charged twice. The text is not saved: the person
   * checks it, then saveAnswer saves it.
   */
  async function transcribe(
    bookId: string,
    chapterId: string,
    questionId: string,
    uploadId: string,
    audio: Blob | ArrayBuffer | Uint8Array,
    contentType = 'audio/mp4',
  ): Promise<Transcription> {
    const path = `${answerPath(bookId, chapterId, questionId)}/transcriptions?upload_id=${encodeURIComponent(uploadId)}`;
    return request<Transcription>('POST', path, { body: audio as BodyInit, contentType, timeout: TRANSCRIBE_TIMEOUT_MS });
  }

  /**
   * Every book the signed-in person has. The server sends at most
   * BOOKS_PAGE_SIZE a request, so pages are fetched until a short one.
   */
  async function listBooks(): Promise<Book[]> {
    const books: Book[] = [];
    for (let page = 0; page < MAX_BOOK_PAGES; page++) {
      const batch = await get<Book[]>(`/books/?skip=${page * BOOKS_PAGE_SIZE}&limit=${BOOKS_PAGE_SIZE}`);
      books.push(...batch);
      if (batch.length < BOOKS_PAGE_SIZE) break;
    }
    return books;
  }

  return { listBooks, getAnswer, saveAnswer, transcribe };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** A new id for one recording's upload (a UUID v4). */
export function newUploadId(random: () => number = Math.random): string {
  const native = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  if (native && random === Math.random) return native.call((globalThis as { crypto: object }).crypto);
  // Unique per recording is all it needs to be: it is scoped to the account on
  // the server and is no secret.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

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

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The backend's `detail.error_code`, where the app acts on it. */
    readonly code?: 'TERMS_NOT_ACCEPTED',
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const API_MESSAGES = {
  signedOut: 'You’ve been signed out. Sign in again to carry on.',
  tooMany: 'Too many requests just now. Wait a moment, then try again.',
  server: 'Auto Author had a problem answering. Try again in a moment.',
  offline: 'Couldn’t reach Auto Author. Check your connection and try again.',
  unexpected: 'Auto Author sent something unexpected. Try again.',
  terms: 'Auto Author’s Terms of Service have changed. Accept them on the web, then come back.',
} as const;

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

export function createApiClient({ baseUrl, getCookie, onSignedOut, fetchImpl = fetch, timeoutMs = 15000 }: ApiClientOptions) {
  async function get<T>(path: string): Promise<T> {
    const cookie = await getCookie();
    if (!cookie) {
      onSignedOut();
      throw new ApiError(401, API_MESSAGES.signedOut);
    }
    let response: Response;
    // A plain timer: AbortSignal.timeout is not in every React Native runtime.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'GET',
        headers: { Accept: 'application/json', Cookie: cookie },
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
    if (response.status === 429) throw new ApiError(429, API_MESSAGES.tooMany);
    // require_current_terms (backend/app/core/security.py): the account must
    // accept new Terms, which the web's sign-in flow asks for.
    if (response.status === 403) {
      const body = (await response.json().catch(() => null)) as { detail?: { error_code?: unknown } } | null;
      if (body?.detail?.error_code === 'TERMS_NOT_ACCEPTED') throw new ApiError(403, API_MESSAGES.terms, 'TERMS_NOT_ACCEPTED');
    }
    if (!response.ok) throw new ApiError(response.status, API_MESSAGES.server);
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError(response.status, API_MESSAGES.unexpected);
    }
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

  return { listBooks };
}

export type ApiClient = ReturnType<typeof createApiClient>;

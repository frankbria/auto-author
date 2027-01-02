import { API_MESSAGES, AnswerChangedError, ApiError, BOOKS_PAGE_SIZE, createApiClient, newUploadId } from '../api';

const BASE = 'https://api.example.test/api/v1';
const COOKIE = '__Secure-better-auth.session_token=tok.sig%3D';

function respond(status: number, body?: unknown, { json = true } = {}) {
  return jest.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: json ? async () => body : async () => Promise.reject(new SyntaxError('bad json')),
  })) as unknown as jest.Mock & typeof fetch;
}

function client(fetchImpl: typeof fetch, cookie = COOKIE) {
  const onSignedOut = jest.fn();
  return { onSignedOut, api: createApiClient({ baseUrl: BASE, getCookie: async () => cookie, onSignedOut, fetchImpl }) };
}

describe('listBooks', () => {
  it('sends the stored session cookie, as the browser does, and returns the books', async () => {
    const books = [{ id: 'b1', title: 'Hire Slowly', updated_at: '2027-01-02T00:00:00Z', toc_items: [] }];
    const fetchImpl = respond(200, books);
    const { api } = client(fetchImpl);
    await expect(api.listBooks()).resolves.toEqual(books);
    const [url, init] = (fetchImpl as jest.Mock).mock.calls[0];
    expect(url).toBe(`${BASE}/books/?skip=0&limit=100`);
    expect(init.method).toBe('GET');
    expect(init.headers).toEqual({ Accept: 'application/json', Cookie: COOKIE });
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeDefined();
  });

  it('fetches every page of a large library', async () => {
    const book = (i: number) => ({ id: `b${i}`, title: `Book ${i}`, updated_at: '', toc_items: [] });
    const all = Array.from({ length: BOOKS_PAGE_SIZE * 2 + 5 }, (_, i) => book(i));
    const fetchImpl = jest.fn(async (url: string) => {
      const q = new URL(url).searchParams;
      const skip = Number(q.get('skip'));
      const limit = Number(q.get('limit'));
      return { status: 200, ok: true, json: async () => all.slice(skip, skip + limit) };
    }) as unknown as typeof fetch;
    const { api } = client(fetchImpl);
    await expect(api.listBooks()).resolves.toHaveLength(all.length);
    expect((fetchImpl as unknown as jest.Mock).mock.calls.map(([u]) => new URL(u).searchParams.get('skip'))).toEqual(['0', '100', '200']);
  });

  it('stops after a full last page with one more request', async () => {
    const full = Array.from({ length: BOOKS_PAGE_SIZE }, (_, i) => ({ id: `b${i}`, title: 't', updated_at: '', toc_items: [] }));
    let calls = 0;
    const fetchImpl = jest.fn(async () => ({ status: 200, ok: true, json: async () => (calls++ === 0 ? full : []) })) as unknown as typeof fetch;
    await expect(client(fetchImpl).api.listBooks()).resolves.toHaveLength(BOOKS_PAGE_SIZE);
    expect(calls).toBe(2);
  });

  it('returns to sign-in when the server says the session is gone', async () => {
    const { api, onSignedOut } = client(respond(401, { detail: 'Not authenticated' }));
    await expect(api.listBooks()).rejects.toEqual(new ApiError(401, API_MESSAGES.signedOut));
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('returns to sign-in without a request when no session is stored', async () => {
    const fetchImpl = respond(200, []);
    const { api, onSignedOut } = client(fetchImpl, '');
    await expect(api.listBooks()).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(onSignedOut).toHaveBeenCalled();
  });

  it.each([
    [429, API_MESSAGES.tooMany],
    [500, API_MESSAGES.server],
    [503, API_MESSAGES.server],
  ])('explains a %i without signing out', async (status, message) => {
    const { api, onSignedOut } = client(respond(status, {}));
    await expect(api.listBooks()).rejects.toEqual(new ApiError(status, message));
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('sends the person to the web when new Terms must be accepted', async () => {
    const { api, onSignedOut } = client(respond(403, { detail: { error_code: 'TERMS_NOT_ACCEPTED', message: 'Accept the current Terms' } }));
    await expect(api.listBooks()).rejects.toEqual(new ApiError(403, API_MESSAGES.terms, 'TERMS_NOT_ACCEPTED'));
    await expect(api.listBooks()).rejects.toMatchObject({ code: 'TERMS_NOT_ACCEPTED' });
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('treats any other 403 as a server refusal', async () => {
    await expect(client(respond(403, { detail: 'Forbidden' })).api.listBooks()).rejects.toEqual(new ApiError(403, API_MESSAGES.server));
    await expect(client(respond(403, undefined, { json: false })).api.listBooks()).rejects.toEqual(new ApiError(403, API_MESSAGES.server));
  });

  it('says when the server cannot be reached', async () => {
    const fetchImpl = jest.fn(async () => Promise.reject(new TypeError('Network request failed'))) as unknown as typeof fetch;
    await expect(client(fetchImpl).api.listBooks()).rejects.toEqual(new ApiError(0, API_MESSAGES.offline));
  });

  it('gives up on a request that takes too long', async () => {
    jest.useFakeTimers();
    try {
      const fetchImpl = jest.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      ) as unknown as typeof fetch;
      const api = createApiClient({ baseUrl: BASE, getCookie: async () => COOKIE, onSignedOut: jest.fn(), fetchImpl, timeoutMs: 1000 });
      const pending = api.listBooks();
      await Promise.resolve();
      jest.advanceTimersByTime(1000);
      await expect(pending).rejects.toEqual(new ApiError(0, API_MESSAGES.offline));
    } finally {
      jest.useRealTimers();
    }
  });

  it('says when the answer is not JSON', async () => {
    await expect(client(respond(200, undefined, { json: false })).api.listBooks()).rejects.toEqual(
      new ApiError(200, API_MESSAGES.unexpected),
    );
  });
});

function respondWith(status: number, body: unknown, headers: Record<string, string> = {}) {
  return jest.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => body,
  })) as unknown as jest.Mock & typeof fetch;
}

const Q = { book: 'b1', chapter: 'c1', question: 'q1' };
const ANSWER_URL = `${BASE}/books/b1/chapters/c1/questions/q1/response`;
const saved = { id: 'r1', question_id: 'q1', response_text: 'By the sea.', status: 'completed', word_count: 3, updated_at: '2027-01-02T10:00:00.123000' };

describe('answers', () => {
  it('reads the saved answer, or null when there is none', async () => {
    const fetchImpl = respondWith(200, { response: saved });
    await expect(client(fetchImpl).api.getAnswer(Q.book, Q.chapter, Q.question)).resolves.toEqual(saved);
    expect((fetchImpl as jest.Mock).mock.calls[0][0]).toBe(ANSWER_URL);
    await expect(client(respondWith(200, { response: null })).api.getAnswer('b1', 'c1', 'q1')).resolves.toBeNull();
  });

  it('saves as completed, based on the answer the person started from', async () => {
    const fetchImpl = respondWith(200, { response: saved });
    await client(fetchImpl).api.saveAnswer('b1', 'c1', 'q1', 'By the sea.', '2027-01-02T09:00:00.000000');
    const [url, init] = (fetchImpl as jest.Mock).mock.calls[0];
    expect(url).toBe(ANSWER_URL);
    expect(init.method).toBe('PUT');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({
      response_text: 'By the sea.',
      status: 'completed',
      expected_updated_at: '2027-01-02T09:00:00.000000',
    });
  });

  it('sends null for "there was no answer", and leaves the field out only to overwrite', async () => {
    const fetchImpl = respondWith(200, { response: saved });
    const { api } = client(fetchImpl);
    await api.saveAnswer('b1', 'c1', 'q1', 'x', null);
    await api.saveAnswer('b1', 'c1', 'q1', 'x');
    const bodies = (fetchImpl as jest.Mock).mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(bodies[0]).toHaveProperty('expected_updated_at', null);
    expect(bodies[1]).not.toHaveProperty('expected_updated_at');
  });

  it('hands back the current answer when the save lost to a newer one', async () => {
    const current = { ...saved, response_text: 'Typed on the web.' };
    const { api } = client(respondWith(409, { detail: { error_code: 'ANSWER_CHANGED', error: 'changed', current } }));
    const error = await api.saveAnswer('b1', 'c1', 'q1', 'x', saved.updated_at).catch((e) => e);
    expect(error).toBeInstanceOf(AnswerChangedError);
    expect(error).toMatchObject({ status: 409, code: 'ANSWER_CHANGED', current, message: API_MESSAGES.answerChanged });
  });
});

describe('transcribe', () => {
  const audio = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const result = { text: 'I grew up by the sea.', seconds: 3, upload_id: 'u-1', repeated: false, seconds_left: 57 };

  it('posts the recording as it is, with its upload id, and returns the text', async () => {
    const fetchImpl = respondWith(200, result);
    await expect(client(fetchImpl).api.transcribe('b1', 'c1', 'q1', 'u-1', audio)).resolves.toEqual(result);
    const [url, init] = (fetchImpl as jest.Mock).mock.calls[0];
    expect(url).toBe(`${BASE}/books/b1/chapters/c1/questions/q1/transcriptions?upload_id=u-1`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(audio);
    expect(init.headers).toEqual({ Accept: 'application/json', Cookie: COOKIE, 'Content-Type': 'audio/mp4' });
  });

  it.each([
    [429, 'TRANSCRIPTION_MINUTES_USED', 'You’ve used the 90 minutes of voice answers in the free trial. You can still type your answer.'],
    [413, 'RECORDING_TOO_LONG', 'A voice answer can be up to 10 minutes long.'],
    [415, 'RECORDING_UNREADABLE', 'This recording couldn’t be read. Record it again in the app.'],
    [403, 'TRANSCRIPTION_NOT_AVAILABLE', 'Voice answers aren’t available on this account.'],
    [502, 'TRANSCRIPTION_FAILED', 'This recording couldn’t be turned into text just now.'],
  ])('shows the server’s own words for a %i %s', async (status, code, words) => {
    const { api, onSignedOut } = client(respondWith(status, { detail: { error_code: code, error: words } }));
    await expect(api.transcribe('b1', 'c1', 'q1', 'u-1', audio)).rejects.toEqual(new ApiError(status, words, code as never));
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('says when to try again while the first upload is still being transcribed', async () => {
    const fetchImpl = respondWith(409, { detail: { error_code: 'TRANSCRIPTION_IN_PROGRESS', error: 'still working' } }, { 'Retry-After': '5' });
    await expect(client(fetchImpl).api.transcribe('b1', 'c1', 'q1', 'u-1', audio)).rejects.toMatchObject({
      code: 'TRANSCRIPTION_IN_PROGRESS',
      retryAfter: 5,
    });
  });

  it('keeps the general words for an ordinary rate limit', async () => {
    const fetchImpl = respondWith(429, { detail: 'Rate limit exceeded. Try again in 30 seconds.' }, { 'Retry-After': '30' });
    await expect(client(fetchImpl).api.transcribe('b1', 'c1', 'q1', 'u-1', audio)).rejects.toMatchObject({
      status: 429,
      message: API_MESSAGES.tooMany,
      retryAfter: 30,
      code: undefined,
    });
  });
});

describe('newUploadId', () => {
  it('makes a UUID v4', () => {
    expect(newUploadId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('makes one without the platform’s generator too', () => {
    let n = 0;
    const id = newUploadId(() => (n++ % 16) / 16);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

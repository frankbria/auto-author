import { API_MESSAGES, ApiError, BOOKS_PAGE_SIZE, createApiClient } from '../api';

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

import { API_MESSAGES, ApiError, createApiClient } from '../api';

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
    expect(url).toBe(`${BASE}/books/`);
    expect(init.method).toBe('GET');
    expect(init.headers).toEqual({ Accept: 'application/json', Cookie: COOKIE });
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeDefined();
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

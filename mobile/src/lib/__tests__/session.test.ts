import { MESSAGES, signIn, signOut, verifySecondStep, type AuthClientLike, type SecureStorageLike } from '../session';

function fakeClient(overrides: Partial<{ signIn: unknown; totp: unknown; backup: unknown; signOut: unknown }> = {}) {
  return {
    signIn: { email: jest.fn(overrides.signIn as never ?? (async () => ({ data: { token: 't' }, error: null }))) },
    twoFactor: {
      verifyTotp: jest.fn(overrides.totp as never ?? (async () => ({ data: {}, error: null }))),
      verifyBackupCode: jest.fn(overrides.backup as never ?? (async () => ({ data: {}, error: null }))),
    },
    signOut: jest.fn(overrides.signOut as never ?? (async () => ({ data: { success: true }, error: null }))),
  } satisfies AuthClientLike;
}

describe('signIn', () => {
  it('signs in with the trimmed address', async () => {
    const client = fakeClient();
    await expect(signIn(client, '  dana@example.com ', 'pw')).resolves.toEqual({ kind: 'signed-in' });
    expect(client.signIn.email).toHaveBeenCalledWith({ email: 'dana@example.com', password: 'pw' });
  });

  it('asks for the second step when the account has two-step sign-in on', async () => {
    const client = fakeClient({ signIn: async () => ({ data: { twoFactorRedirect: true }, error: null }) });
    await expect(signIn(client, 'a@b.co', 'pw')).resolves.toEqual({ kind: 'second-step' });
  });

  it('needs both fields before calling the server', async () => {
    const client = fakeClient();
    await expect(signIn(client, ' ', 'pw')).resolves.toEqual({ kind: 'error', message: MESSAGES.missing });
    await expect(signIn(client, 'a@b.co', '')).resolves.toEqual({ kind: 'error', message: MESSAGES.missing });
    expect(client.signIn.email).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' }, MESSAGES.wrongPassword],
    [{ status: 403, code: 'EMAIL_NOT_VERIFIED' }, MESSAGES.notVerified],
    [{ status: 403, message: 'Email not verified' }, MESSAGES.notVerified],
    [{ status: 429 }, MESSAGES.tooMany],
    [{ status: 500 }, MESSAGES.unknown],
  ])('explains a refusal %o', async (error, message) => {
    const client = fakeClient({ signIn: async () => ({ data: null, error }) });
    await expect(signIn(client, 'a@b.co', 'pw')).resolves.toEqual({ kind: 'error', message });
  });

  it('says when the server cannot be reached', async () => {
    const client = fakeClient({ signIn: async () => Promise.reject(new TypeError('Network request failed')) });
    await expect(signIn(client, 'a@b.co', 'pw')).resolves.toEqual({ kind: 'error', message: MESSAGES.offline });
  });
});

describe('verifySecondStep', () => {
  it('sends only the digits of an authenticator code, with the trust choice', async () => {
    const client = fakeClient();
    await expect(verifySecondStep(client, '123 456', { trustDevice: true })).resolves.toEqual({ kind: 'signed-in' });
    expect(client.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: '123456', trustDevice: true });
    expect(client.twoFactor.verifyBackupCode).not.toHaveBeenCalled();
  });

  it('sends a backup code as typed, trimmed', async () => {
    const client = fakeClient();
    await verifySecondStep(client, ' abcd-efgh ', { backupCode: true });
    expect(client.twoFactor.verifyBackupCode).toHaveBeenCalledWith({ code: 'abcd-efgh', trustDevice: false });
  });

  it('refuses an empty code without calling the server', async () => {
    const client = fakeClient();
    await expect(verifySecondStep(client, 'abc')).resolves.toEqual({ kind: 'error', message: MESSAGES.wrongCode });
    await expect(verifySecondStep(client, '  ', { backupCode: true })).resolves.toEqual({ kind: 'error', message: MESSAGES.wrongBackupCode });
    expect(client.twoFactor.verifyTotp).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 401, code: 'INVALID_CODE' }, false, MESSAGES.wrongCode],
    [{ status: 401, code: 'INVALID_BACKUP_CODE' }, true, MESSAGES.wrongBackupCode],
    [{ status: 401, code: 'INVALID_TWO_FACTOR_COOKIE' }, false, MESSAGES.secondStepExpired],
    [{ status: 429 }, false, MESSAGES.tooMany],
  ])('explains a refusal %o', async (error, backupCode, message) => {
    const refuse = async () => ({ data: null, error });
    const client = fakeClient({ totp: refuse, backup: refuse });
    await expect(verifySecondStep(client, backupCode ? 'code' : '123456', { backupCode })).resolves.toEqual({ kind: 'error', message });
  });

  it('says when the server cannot be reached', async () => {
    const client = fakeClient({ totp: async () => Promise.reject(new TypeError('offline')) });
    await expect(verifySecondStep(client, '123456')).resolves.toEqual({ kind: 'error', message: MESSAGES.offline });
  });
});

describe('signOut', () => {
  function fakeStorage(items: Record<string, string>): SecureStorageLike & { items: Map<string, string> } {
    const map = new Map(Object.entries(items));
    return {
      items: map,
      getItemAsync: async (key) => map.get(key) ?? null,
      deleteItemAsync: async (key) => {
        map.delete(key);
      },
    };
  }

  it('ends the session on the server and forgets it on the phone', async () => {
    const client = fakeClient();
    const storage = fakeStorage({ autoauthor_cookie: '{"x":1}', autoauthor_session_data: '{}', other: 'keep' });
    await signOut(client, storage, 'autoauthor');
    expect(client.signOut).toHaveBeenCalled();
    expect([...storage.items.keys()]).toEqual(['other']);
  });

  it('forgets every piece of a value the Expo client split across keys', async () => {
    const storage = fakeStorage({
      autoauthor_cookie: 'ba-chunks:2:1:3',
      'autoauthor_cookie.1.0': 'a',
      'autoauthor_cookie.1.1': 'b',
      'autoauthor_cookie.0.2': 'old',
      'autoauthor_cookie.0': 'legacy',
      other: 'keep',
    });
    await signOut(fakeClient(), storage, 'autoauthor');
    expect([...storage.items.keys()]).toEqual(['other']);
  });

  it('still forgets the session when the server cannot be reached', async () => {
    const client = fakeClient({ signOut: async () => Promise.reject(new TypeError('offline')) });
    const storage = fakeStorage({ autoauthor_cookie: '{"x":1}' });
    await expect(signOut(client, storage, 'autoauthor')).resolves.toBeUndefined();
    expect(storage.items.size).toBe(0);
  });

  it('carries on past a storage key that cannot be deleted', async () => {
    const storage = fakeStorage({ autoauthor_cookie: '{"x":1}', autoauthor_session_data: '{}' });
    const real = storage.deleteItemAsync;
    storage.deleteItemAsync = async (key) => (key === 'autoauthor_cookie' ? Promise.reject(new Error('locked')) : real(key));
    await expect(signOut(fakeClient(), storage, 'autoauthor')).resolves.toBeUndefined();
    expect(storage.items.has('autoauthor_session_data')).toBe(false);
  });
});

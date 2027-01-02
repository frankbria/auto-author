/**
 * Sign-in, the second step and sign-out, over the better-auth client, in the
 * shape the screens need: an outcome with a message a person can act on. The
 * client and storage are passed in so this can be tested without a phone.
 */

export interface AuthError {
  status?: number;
  code?: string;
  message?: string;
}

type Result<T = unknown> = { data?: T | null; error?: AuthError | null };

/** The parts of the better-auth client this uses. */
export interface AuthClientLike {
  signIn: { email(input: { email: string; password: string }): Promise<Result<{ twoFactorRedirect?: boolean }>> };
  twoFactor: {
    verifyTotp(input: { code: string; trustDevice?: boolean }): Promise<Result>;
    verifyBackupCode(input: { code: string; trustDevice?: boolean }): Promise<Result>;
  };
  signOut(): Promise<Result>;
}

export interface SecureStorageLike {
  getItemAsync(key: string): Promise<string | null>;
  deleteItemAsync(key: string): Promise<void>;
}

export type SignInOutcome =
  | { kind: 'signed-in' }
  | { kind: 'second-step' }
  | { kind: 'error'; message: string };

export type SecondStepOutcome = { kind: 'signed-in' } | { kind: 'error'; message: string };

export const MESSAGES = {
  missing: 'Enter your email and password.',
  wrongPassword: "That email and password don't match. Check them and try again.",
  notVerified:
    'Your email address isn’t verified yet. Open the link we emailed you, then sign in here. Need a new link? Sign in on the web.',
  tooMany: 'Too many attempts. Wait a minute, then try again.',
  offline: 'Couldn’t reach Auto Author. Check your connection and try again.',
  unknown: 'Something went wrong signing in. Try again.',
  wrongCode: 'That code didn’t match. Codes change every 30 seconds, so try the current one.',
  wrongBackupCode: 'That backup code isn’t valid.',
  secondStepExpired: 'That took too long. Sign in again to get a new code.',
} as const;

function signInMessage(error: AuthError): string {
  if (error.code === 'EMAIL_NOT_VERIFIED' || (error.status === 403 && /verif/i.test(error.message ?? ''))) {
    return MESSAGES.notVerified;
  }
  if (error.status === 401 || error.code === 'INVALID_EMAIL_OR_PASSWORD') return MESSAGES.wrongPassword;
  if (error.status === 429) return MESSAGES.tooMany;
  return MESSAGES.unknown;
}

export async function signIn(client: AuthClientLike, email: string, password: string): Promise<SignInOutcome> {
  const address = email.trim();
  if (!address || !password) return { kind: 'error', message: MESSAGES.missing };
  try {
    const { data, error } = await client.signIn.email({ email: address, password });
    if (error) return { kind: 'error', message: signInMessage(error) };
    if (data?.twoFactorRedirect) return { kind: 'second-step' };
    return { kind: 'signed-in' };
  } catch {
    return { kind: 'error', message: MESSAGES.offline };
  }
}

/** A 6-digit code from an authenticator app, or a single-use backup code. */
export async function verifySecondStep(
  client: AuthClientLike,
  code: string,
  { backupCode = false, trustDevice = false } = {},
): Promise<SecondStepOutcome> {
  const trimmed = backupCode ? code.trim() : code.replace(/\D/g, '');
  if (!trimmed) return { kind: 'error', message: backupCode ? MESSAGES.wrongBackupCode : MESSAGES.wrongCode };
  try {
    const verify = backupCode ? client.twoFactor.verifyBackupCode : client.twoFactor.verifyTotp;
    const { error } = await verify({ code: trimmed, trustDevice });
    if (!error) return { kind: 'signed-in' };
    if (error.code === 'INVALID_TWO_FACTOR_COOKIE' || error.code === 'TWO_FACTOR_NOT_ENABLED') {
      return { kind: 'error', message: MESSAGES.secondStepExpired };
    }
    if (error.status === 429) return { kind: 'error', message: MESSAGES.tooMany };
    return { kind: 'error', message: backupCode ? MESSAGES.wrongBackupCode : MESSAGES.wrongCode };
  } catch {
    return { kind: 'error', message: MESSAGES.offline };
  }
}

/**
 * The Expo client may split a long value across keys: the base key then holds
 * "ba-chunks:<count>[:<slot>[:<previous count>]]" and the pieces sit at
 * `<key>.<i>` or `<key>.<slot>.<i>`. Every piece goes, in both slots.
 */
const CHUNK_MARKER = 'ba-chunks:';

async function forgetStoredValue(storage: SecureStorageLike, key: string): Promise<void> {
  const base = await storage.getItemAsync(key).catch(() => null);
  const keys = [key];
  if (base?.startsWith(CHUNK_MARKER)) {
    const counts = base.slice(CHUNK_MARKER.length).split(':').map(Number);
    const pieces = Math.min(100, Math.max(counts[0] || 0, counts[2] || 0));
    for (let i = 0; i < pieces; i++) keys.push(`${key}.${i}`, `${key}.0.${i}`, `${key}.1.${i}`);
  }
  await Promise.all(keys.map((k) => storage.deleteItemAsync(k).catch(() => undefined)));
}

/**
 * Ends the session on the server when it can, and always forgets it on the
 * phone: signing out offline still leaves nothing behind that could be used.
 */
export async function signOut(client: AuthClientLike, storage: SecureStorageLike, storagePrefix: string): Promise<void> {
  try {
    await client.signOut();
  } catch {
    // Offline or the server refused: the stored session is still removed below.
  }
  await Promise.all([`${storagePrefix}_cookie`, `${storagePrefix}_session_data`].map((key) => forgetStoredValue(storage, key)));
}

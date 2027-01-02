/** @jest-environment node */
// The phone app's sign-in (mobile/). What better-auth does with these options,
// against the real library, is in scripts/auth-mobile.integration.test.mjs.
jest.mock('server-only', () => ({}));
jest.mock('better-auth', () => ({ betterAuth: (options: unknown) => ({ options }) }));
jest.mock('better-auth/adapters/mongodb', () => ({ mongodbAdapter: jest.fn() }));
jest.mock('better-auth/plugins', () => ({ twoFactor: jest.fn(() => ({ id: 'two-factor' })) }));
jest.mock('@better-auth/expo', () => ({ expo: jest.fn(() => ({ id: 'expo' })) }));
jest.mock('mongodb', () => ({
  MongoClient: jest.fn(() => ({ connect: jest.fn(), db: jest.fn(() => ({})) })),
}));

import { getAuth } from '@/lib/auth';
import { beforeAuthRequest } from '@/lib/auth-before';
import { MOBILE_APP_SCHEME, MOBILE_TRUSTED_ORIGINS, rejectAppSchemeRedirect } from '@/lib/auth-mobile';

type Options = { plugins: { id: string }[]; trustedOrigins: string[] };

const options = async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  return ((await getAuth()) as unknown as { options: Options }).options;
};

describe('phone app sign-in options', () => {
  it('adds the Expo plugin after the existing ones', async () => {
    expect((await options()).plugins.map((p) => p.id)).toEqual(['two-factor', 'terms-acceptance', 'expo']);
  });

  it("trusts only the app's scheme beyond better-auth's own base URL", async () => {
    expect((await options()).trustedOrigins).toEqual(['autoauthor://']);
    expect(MOBILE_TRUSTED_ORIGINS).toEqual([`${MOBILE_APP_SCHEME}://`]);
  });
});

describe('rejectAppSchemeRedirect', () => {
  const refused = (ctx: { body?: unknown; query?: unknown }) => expect(rejectAppSchemeRedirect(ctx)).rejects.toThrow('Invalid redirect address');
  const allowed = (ctx: { body?: unknown; query?: unknown }) => expect(rejectAppSchemeRedirect(ctx)).resolves.toBeUndefined();

  it.each(['callbackURL', 'newUserCallbackURL', 'errorCallbackURL', 'redirectTo'])('refuses the app scheme in %s', async (key) => {
    await refused({ body: { [key]: 'autoauthor://signed-in' } });
    await refused({ query: { [key]: ' AutoAuthor:/x' } });
  });

  it('allows web addresses, other fields and requests with no body', async () => {
    await allowed({ body: { callbackURL: '/dashboard', redirectTo: 'https://dev.autoauthor.app/auth/reset-password' } });
    await allowed({ body: { name: 'autoauthor://not-a-redirect' } });
    await allowed({ query: { callbackURL: 42 } });
    await allowed({});
    await allowed({ body: 'text' });
  });

  it('runs before every better-auth request', async () => {
    await expect(beforeAuthRequest({ path: '/verify-email', query: { callbackURL: 'autoauthor://x' } })).rejects.toThrow('Invalid redirect address');
  });
});

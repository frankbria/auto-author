/**
 * Signing out of a protected page lands on `/` (#886, #1391).
 *
 * The session store drops the session when its check answers: before signOut
 * resolves, or many seconds after it on a slow connection. ProtectedRoute
 * reacts to that, and unless it is held off until the page is replaced the user
 * lands on `/auth/sign-in?redirect=<the page they left>`.
 */
import React, { useSyncExternalStore } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRouter, usePathname } from 'next/navigation';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { UserButton } from '@/components/ui/user-button';
import { endSignOut, signOutOrNotify } from '@/lib/sign-out';
import { apiFetch, browser, resetUnauthorizedForTests } from '@/lib/api/unauthorized';
import { TERMS_VERSION } from '@/lib/constants/legal';

// A real session: its id, and an account on the current Terms (#961).
let session: { user: { id: string; termsVersion: string }; session: { id: string } } | null;
const listeners = new Set<() => void>();
const setSession = (next: typeof session) => {
  session = next;
  listeners.forEach((l) => l());
};
const mockSignOut = jest.fn();

jest.mock('next/navigation', () => ({ useRouter: jest.fn(), usePathname: jest.fn() }));
jest.mock('@/lib/toast', () => ({ toast: jest.fn() }));
jest.mock('@/lib/auth-client', () => ({
  useSession: () => ({
    data: useSyncExternalStore(
      (l) => (listeners.add(l), () => listeners.delete(l)),
      () => session
    ),
    isPending: false,
  }),
  authClient: { signOut: () => mockSignOut() },
}));

const router = { push: jest.fn() };
const SIGN_IN = '/auth/sign-in?redirect=%2Fdashboard%2Fbooks%2Fb1';
let go: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  endSignOut();
  go = jest.spyOn(browser, 'go').mockImplementation(() => {});
  delete process.env.NEXT_PUBLIC_BYPASS_AUTH;
  (useRouter as jest.Mock).mockReturnValue(router);
  (usePathname as jest.Mock).mockReturnValue('/dashboard/books/b1');
  setSession({ user: { id: 'u1', termsVersion: TERMS_VERSION }, session: { id: 's1' } });
  // The real client clears the session before its promise resolves.
  mockSignOut.mockImplementation(async () => {
    setSession(null);
    return { error: null };
  });
});

afterEach(() => jest.restoreAllMocks());

function renderPage() {
  render(
    <ProtectedRoute>
      <UserButton />
    </ProtectedRoute>
  );
}

async function signOutFromTheMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Account menu' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
}

/** The request succeeds, but the session check that follows has not answered. */
const sessionCheckStillRunning = () => mockSignOut.mockResolvedValue({ error: null });

/** The session check answers "no session" this long after the sign-out. */
function sessionCheckAnswersAfter(ms: number) {
  const later = Date.now() + ms;
  jest.spyOn(Date, 'now').mockReturnValue(later);
  act(() => setSession(null));
}

it('signing out lands on the home page, not on sign-in with a way back', async () => {
  renderPage();
  await signOutFromTheMenu();

  await waitFor(() => expect(go).toHaveBeenCalledWith('/'));
  expect(go).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
});

it.each([0, 4_000, 6_000, 60_000])(
  'lands on the home page when the session check answers %i ms after the sign-out (#1391)',
  async (ms) => {
    sessionCheckStillRunning();
    renderPage();
    await signOutFromTheMenu();
    await waitFor(() => expect(go).toHaveBeenCalledWith('/'));

    sessionCheckAnswersAfter(ms);

    expect(go).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  }
);

it('declining the Terms lands on the home page however late the session check answers (#1391)', async () => {
  // The Terms screen stands in for the protected page, under the same guard.
  setSession({ user: { id: 'u1', termsVersion: '2000-01-01' }, session: { id: 's1' } });
  sessionCheckStillRunning();
  renderPage();
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(go).toHaveBeenCalledWith('/'));

  sessionCheckAnswersAfter(60_000);

  expect(go).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
});

it('a session that ends without a sign-out still goes to sign-in with a way back', async () => {
  renderPage();
  act(() => setSession(null));

  await waitFor(() =>
    expect(router.push).toHaveBeenCalledWith(SIGN_IN)
  );
});

it('after a sign-out, a later session that ends is redirected as usual', async () => {
  renderPage();
  await signOutFromTheMenu();
  await waitFor(() => expect(go).toHaveBeenCalledWith('/'));

  // Signed in again in the same tab, then the session expires.
  act(() => setSession({ user: { id: 'u1', termsVersion: TERMS_VERSION }, session: { id: 's2' } }));
  router.push.mockClear();
  act(() => setSession(null));

  await waitFor(() =>
    expect(router.push).toHaveBeenCalledWith(SIGN_IN)
  );
});

it('a sign-out that fails leaves the guard as it was', async () => {
  mockSignOut.mockResolvedValue({ error: { message: 'offline' } });
  renderPage();
  await signOutFromTheMenu();
  await waitFor(() => expect(mockSignOut).toHaveBeenCalled());
  expect(go).not.toHaveBeenCalled();

  act(() => setSession(null));

  await waitFor(() =>
    expect(router.push).toHaveBeenCalledWith(SIGN_IN)
  );
});

it('a 401 that arrives while signing out does not send the user to sign-in', async () => {
  // Deleting the account: the page refetches the profile once the session is
  // gone, the backend answers 401, and the shared handler used to win.
  resetUnauthorizedForTests();
  global.fetch = jest.fn().mockResolvedValue({ status: 401 }) as unknown as typeof fetch;
  mockSignOut.mockImplementation(async () => {
    setSession(null);
    await apiFetch('/api/v1/users/me');
    return { error: null };
  });
  renderPage();
  await signOutFromTheMenu();

  await waitFor(() => expect(go).toHaveBeenCalledWith('/'));
  await new Promise((r) => setTimeout(r, 0));
  expect(go).toHaveBeenCalledTimes(1);
});

it('a protected page reached a while after signing out still redirects (found in review)', async () => {
  const now = jest.spyOn(Date, 'now');
  now.mockReturnValue(1_000_000);
  // What MarketingHeader.tsx does: the public page stays up.
  expect(await signOutOrNotify()).toBe(true);

  // On to a protected page later in the same tab: no session, nobody navigating.
  now.mockReturnValue(1_000_000 + 60_000);
  renderPage();

  await waitFor(() =>
    expect(router.push).toHaveBeenCalledWith(SIGN_IN)
  );
});

it('leavePage keeps the guards off however long the navigation takes (#1177)', async () => {
  // Deleting the account replaces the document; on a cold dev server that load
  // outlasted the 5 s hold, and the still-mounted page was sent to sign-in.
  const now = jest.spyOn(Date, 'now');
  now.mockReturnValue(1_000_000);
  const ui = () => (
    <ProtectedRoute>
      <UserButton />
    </ProtectedRoute>
  );
  const { rerender } = render(ui());
  expect(await signOutOrNotify({ leavePage: true })).toBe(true);

  // The guard re-evaluates (a re-render of the still-mounted page) long after.
  now.mockReturnValue(1_000_000 + 60_000);
  (usePathname as jest.Mock).mockReturnValue('/profile');
  rerender(ui());
  await new Promise((r) => setTimeout(r, 0));

  expect(router.push).not.toHaveBeenCalled();
});

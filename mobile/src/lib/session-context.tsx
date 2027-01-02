import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import { createApiClient, type ApiClient } from './api';
import { authClient, STORAGE_PREFIX } from './auth-client';
import { config } from './config';
import { signOut as endSession, type AuthClientLike } from './session';

export interface SignedInUser {
  name: string;
  email: string;
}

interface SessionState {
  /** True until the stored session is first checked, and while a sign-out runs. */
  checking: boolean;
  user: SignedInUser | null;
  api: ApiClient;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

/** The sign-out in progress: one at a time, since a 401 on several requests asks more than once. */
let running: Promise<void> | null = null;

function endSessionOnce(): Promise<void> {
  running ??= endSession(authClient as unknown as AuthClientLike, SecureStore, STORAGE_PREFIX).finally(() => {
    running = null;
  });
  return running;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const { data, isPending } = authClient.useSession();
  const sessionId = data?.session?.id ?? null;
  // The session a sign-out ended, so the app leaves at once, even offline,
  // before better-auth's own session state catches up. A new sign-in brings a
  // new session id, which this no longer matches.
  const [endedSession, setEndedSession] = useState<string | null>(null);
  const signedOut = sessionId !== null && sessionId === endedSession;
  // While a sign-out runs, the app shows neither screen: signing in again
  // before the stored keys are deleted would have the new session deleted too.
  const [signingOut, setSigningOut] = useState(false);
  // Only the first session check blocks the app. better-auth refreshes the
  // session after sign-in steps (isPending flips again), and blocking then
  // would unmount the two-step screen mid sign-in.
  const [hydrated, setHydrated] = useState(false);
  if (!hydrated && !isPending) setHydrated(true);

  const signOut = useCallback(() => {
    if (running) return running;
    setEndedSession(sessionId);
    setSigningOut(true);
    return endSessionOnce().finally(() => setSigningOut(false));
  }, [sessionId]);

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: config.apiUrl,
        getCookie: () => authClient.getCookie(),
        onSignedOut: () => void signOut(),
      }),
    [signOut],
  );

  const userName = data?.user?.name;
  const userEmail = data?.user?.email;
  const user = useMemo(
    () => (!signedOut && userEmail ? { name: userName ?? '', email: userEmail } : null),
    [signedOut, userName, userEmail],
  );
  const value = useMemo(() => ({ checking: !hydrated || signingOut, user, api, signOut }), [hydrated, signingOut, user, api, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const state = useContext(SessionContext);
  if (!state) throw new Error('useSession is used outside SessionProvider');
  return state;
}

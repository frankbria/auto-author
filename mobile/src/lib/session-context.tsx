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
  /** True until the stored session has been checked with the server. */
  checking: boolean;
  user: SignedInUser | null;
  api: ApiClient;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { data, isPending } = authClient.useSession();
  const sessionId = data?.session?.id ?? null;
  // The session a sign-out ended, so the app leaves at once, even offline,
  // before better-auth's own session state catches up. A new sign-in brings a
  // new session id, which this no longer matches.
  const [endedSession, setEndedSession] = useState<string | null>(null);
  const signedOut = sessionId !== null && sessionId === endedSession;

  const signOut = useCallback(async () => {
    setEndedSession(sessionId);
    await endSession(authClient as unknown as AuthClientLike, SecureStore, STORAGE_PREFIX);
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
  const value = useMemo(() => ({ checking: isPending, user, api, signOut }), [isPending, user, api, signOut]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const state = useContext(SessionContext);
  if (!state) throw new Error('useSession is used outside SessionProvider');
  return state;
}

import { createAuthClient } from 'better-auth/react';
import { twoFactorClient } from 'better-auth/client/plugins';
import { expoClient } from '@better-auth/expo/client';
import * as SecureStore from 'expo-secure-store';

import { config } from './config';

/** Keys in the phone's secure storage: `${STORAGE_PREFIX}_cookie` and `_session_data`. */
export const STORAGE_PREFIX = 'autoauthor';

/**
 * The same better-auth the web app uses, reached at the web app's /api/auth.
 * The Expo plugin keeps the session cookie in secure storage (the iOS Keychain,
 * Android's Keystore-backed storage) and sends it on each request.
 */
export const authClient = createAuthClient({
  baseURL: config.webUrl,
  plugins: [
    expoClient({ scheme: 'autoauthor', storagePrefix: STORAGE_PREFIX, storage: SecureStore }),
    // Two-step sign-in is answered in the app (two-factor screen), not by redirect.
    twoFactorClient(),
  ],
});

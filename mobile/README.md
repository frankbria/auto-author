# Auto Author phone app

An Expo app (React Native, TypeScript) for iPhone and Android, signed in with the same accounts as the web app.

## What's here

- `src/app/`: the screens (Expo Router).
  - `sign-in.tsx`: email and password.
  - `two-factor.tsx`: the second step for accounts with two-step sign-in, with an authenticator code or a backup code.
  - `(tabs)/`: Today, Books and Settings.
  - Sign-up and password resets open the web pages.
- `src/lib/auth-client.ts`: better-auth's client with its Expo plugin. The session cookie is kept in the phone's secure storage (`expo-secure-store`).
- `src/lib/session.ts`: sign-in, the second step and sign-out, with messages for each outcome. Sign-out also deletes the stored session from the phone, even when offline.
- `src/lib/api.ts`: the FastAPI client. It sends the stored better-auth cookie in a `Cookie` header, which the backend checks exactly as it does the browser's.
- `app.config.ts`: the build's settings. `servers.ts` reads `APP_WEB_URL` and `APP_API_URL` from the environment or `mobile/.env` (see `.env.example`), defaults to staging and refuses the live service.

## How sign-in works

The server side is better-auth's `expo()` plugin in `frontend/src/lib/auth.ts`, with `autoauthor://` as a trusted origin (`frontend/src/lib/auth-mobile.ts`). The app sends its origin in an `expo-origin` header, which the plugin uses only when a request has no `Origin`, so web sign-in is unchanged. `frontend/scripts/auth-mobile.integration.test.mjs` checks both: the web's cookies are identical with and without the plugin, and the app's cookie passes the same signature check FastAPI runs. Auth requests may not carry a redirect to the app's scheme, because the plugin would put the session cookie in such a redirect's address.

## Commands

```bash
npm ci
npm run typecheck
npm run lint
npm test
npx expo run:android   # a local Android build: needs a JDK and the Android SDK
```

CI runs the first four in `.github/workflows/mobile.yml`, only when `mobile/` changes.

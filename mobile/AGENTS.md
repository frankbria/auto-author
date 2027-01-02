# Phone app: notes for coding agents

This is the Auto Author phone app, built with Expo and React Native for iPhone and Android. See `README.md` for how it is put together.

## Expo changes with every SDK

Check the Expo docs for the SDK in `package.json` (https://docs.expo.dev/llms.txt is an index) before writing code against an Expo or React Native API. Don't rely on memory.

## Rules

- Routes live in `src/app/` (Expo Router). Code that isn't a screen goes outside it.
- `ios/` and `android/` are generated (Continuous Native Generation) and git-ignored. Never create or edit them by hand: native settings go in `app.config.ts` and config plugins.
- Add packages with `npx expo install <package>`, so the version matches the SDK. Record each new package's registry and audit check in the pull request: the audit gate (`scripts/audit_gate.py`) reads this tree's `npm audit` too.
- The app talks to the same servers as the web app: better-auth at the web app's `/api/auth`, and the FastAPI backend at `/api/v1` with the session cookie in a `Cookie` header. It has no token of its own.
- Server addresses come from `APP_WEB_URL` and `APP_API_URL` (the environment or `mobile/.env`, see `.env.example`), default to staging, and `servers.ts` refuses the live service. Don't lift that without the owner's go-ahead.
- No purchase flow, and no "upgrade" or "buy" wording anywhere in the app, until the owner decides how the app is paid for.

# ADR: A mobile app, as a pocket interviewer, built with Expo for iPhone and Android

- **Date:** 2027-01-02
- **Status:** Accepted (how the app takes money is still open)
- **Detail:** [`docs/mobile/`](../mobile/README.md)

## Context

Auto Author interviews you and turns your answers into a draft you edit and own. For a busy expert, the slow part is
finding time to answer the questions, not the AI. The web app's voice typing uses the browser's own speech recognition
(`frontend/src/components/chapters/VoiceTextInput.tsx`). It needs the page open and a connection, and no audio reaches
our servers. There is no audio upload or transcription endpoint, no push notifications and no scheduler. The API
authenticates with the Better Auth session cookie (`backend/app/core/better_auth_session.py`). See
[`docs/mobile/code-findings.md`](../mobile/code-findings.md).

## Decision

1. **Build a mobile app now, scoped as a "pocket interviewer".** It asks the book's next interview question, records
   the spoken answer (offline and with the screen locked), transcribes it on our server for the author to check, and
   saves it as the answer. Reading a draft with small fixes, progress and a daily-question reminder come with it.
   Writing, restructuring, export, sign-up and billing stay on the web. *(Owner, 2 Jan 2027.)*
2. **iPhone and Android together, from one Expo (React Native) codebase.** *(Owner, 2 Jan 2027.)*
3. **The code lives in this repo as `mobile/`**, next to `frontend/` and `backend/`, with its own CI job that runs only
   when `mobile/` changes.
4. **Same accounts.** Better Auth's Expo plugin on the existing Better Auth server; FastAPI keeps checking the session
   cookie as it does today.
5. **Voice is recorded on the phone and transcribed on our server.** The audio is deleted after transcription.
6. **Team defaults:**
   - Transcription doesn't count against the AI allowance, but an AI clean-up pass still does, as on the web.
   - Caps: 10 minutes per recording; Pro 60 minutes a day; the trial 90 minutes in total.
   - The app uses the public site's warm look.

## Still open

- **How the app takes money.** v1 has no purchase flow and no purchase wording. The options are a free companion app
  with subscriptions on the web (the team's recommendation), or in-app purchase as well. See
  [`docs/mobile/money-and-stores.md`](../mobile/money-and-stores.md). Nothing is built for this until it's decided.

## Alternatives considered

- **PWA:** cheapest, but on iPhone it can't record with the screen locked and its push notifications are unreliable.
  It fails the app's main job.
- **Native Swift and Kotlin:** best control over audio, but two codebases and roughly twice the cost, for little gain
  in this feature set.
- **A full phone version of the web app:** the editor, formatting and export are better on a large screen. The phone's
  advantage is being there in spare minutes.

## Consequences

- The backend gains an audio-to-answer endpoint, device tokens, a scheduler for daily questions, app-safe refusal
  wording, and a server switch for the US web-checkout link.
- Voice recordings are a new kind of personal data: the privacy policy needs a line about them before the
  audio endpoint goes live.
- Store accounts, developer terms and any spending are the owner's. Agents don't enrol in stores or accept terms.

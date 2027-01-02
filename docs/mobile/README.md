# Auto Author mobile app (pocket interviewer)

A phone app that asks your book's interview questions in spare minutes, records your answers even offline or with the
screen locked, and puts the checked transcript in your book. Built with Expo for iPhone and Android. The code will live
in `mobile/` at the repo root once work starts.

## Decided (2 Jan 2027)

- **Build it now**, scoped as a pocket interviewer: answer questions by voice or typing, check the transcript, see
  progress, read drafts with small fixes, a daily-question reminder. Writing, export, sign-up and billing stay on the web.
- **iPhone and Android together**, from one Expo (React Native) codebase, in this repo as `mobile/`.
- **Same accounts**, through Better Auth's Expo plugin. FastAPI's cookie check is unchanged.
- **Voice is recorded on the phone and transcribed on our server**, and the audio is deleted afterwards.
- **Team defaults:** transcription doesn't count against the AI allowance, but an AI clean-up pass does; recordings are
  capped (10 minutes each; Pro 60 minutes a day; the trial 90 minutes in total); the app uses the public site's warm look.

Reasoning: [ADR 2027-01-02](../adr/2027-01-02-mobile-app-pocket-interviewer.md).

## Still open

- **How the app takes money.** v1 has no purchase flow and no purchase wording. Options and fees:
  [money-and-stores.md](money-and-stores.md).
- **Store accounts.** The owner is enrolling with Apple and Google.
- **Privacy wording for voice recordings and push notifications**, before the audio endpoint and reminders go live.

## Build order

| # | Slice | What "done" means | Rough time |
|---|---|---|---|
| 1 | Sign-in and app shell | The Expo app signs in with a real staging account and lists books on an Android phone. Riskiest part, so first. | 3–4 days |
| 2 | Record-to-answer (backend) | Audio in, transcript out, capped at 10 minutes, audio deleted after transcription, metered as above. Tested with real recordings on staging. | 4–5 days |
| 3 | Reminders (backend) | Device tokens, plus a small scheduler that sends the daily question at each person's chosen time. | 4–5 days |
| 4 | The pocket interviewer | Today → question → recording (locked screen, no signal) → check the transcript → save. The offline queue uploads itself. Every interruption and failure state is designed. | 2–3 weeks |
| 5 | Drafts, reminders, account | Read a draft and make small fixes (read-only if HTML editing proves fragile), reminder settings, account deletion in the app, neutral wording where the web says "Upgrade". | 1–1.5 weeks |
| 6 | Store readiness | Works on real iPhones and Android phones, accessibility, icon, screenshots, privacy labels, store listing, internal testing, first review. | 1–2 weeks |
| — | Money | Built once the money question is answered. Nothing before that. | 0–4 weeks |

About 3 weeks to internal test builds on Android, and about 6 weeks to a whole v1 on test devices. Store submission
comes after that, once the store accounts exist and the money question is answered. iPhone builds need a Mac or a cloud
build service; Android builds need neither. Tasks will be tracked as GitHub issues.

## In this folder

| File | Contents |
|---|---|
| [brief.md](brief.md) | The brief: what the app is for, platforms, money, screens, what it takes, risks |
| [code-findings.md](code-findings.md) | What the code does today: voice input, auth, reusable endpoints, backend gaps |
| [money-and-stores.md](money-and-stores.md) | Store rules and fees, the money options, the team's recommendation |
| [screens/](screens/) | 8 key screens as PNGs, and their source (`mockups.html`) |

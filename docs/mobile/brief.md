# Auto Author mobile app: the brief

*2 Jan 2027, updated to the decisions made that day. Decisions and their reasoning:
[`../adr/2027-01-02-mobile-app-pocket-interviewer.md`](../adr/2027-01-02-mobile-app-pocket-interviewer.md).
Detail: [code findings](code-findings.md) · [money and stores](money-and-stores.md) · [8 screens](screens/).*

## In one paragraph

We're building a **pocket interviewer**, not a phone-sized Auto Author. The app asks you one of your book's interview
questions whenever you have a few minutes (on a walk, in the car, between meetings). It records your spoken answer even
with no signal or the screen locked, and puts the transcript in the book once you've checked it. Reading the draft and
making small fixes come with it. Writing, restructuring, export and paying stay on the web. One **Expo (React Native)**
codebase, for **iPhone and Android together**. Sign-up and billing stay **on the web**; how the app takes money is
still open.

## 1. What the app is for

Auto Author interviews you and turns your answers into a draft you edit and own. The slow part for a busy expert is not
the AI. It's finding time to answer the questions. A phone is always with you; a laptop isn't.

| On the phone (v1) | Stays on the web |
|---|---|
| Answer the next interview question by voice or typing | Creating a book, summary and outline |
| Check and correct the transcript, then save it | The full editor, formatting, restructuring |
| See progress: answers per chapter, chapters drafted | Export (PDF, DOCX, EPUB, Markdown) |
| Make a chapter's draft once its questions are answered, and read it | Sign-up, billing, plan changes, account settings |
| Small text fixes in a draft | Style rewrites and other editor AI tools |
| A daily question as a reminder | |

v1 isn't the editor, a book-setup wizard or a shop. "Capturing ideas" (loose notes outside a question) is a v1.1
candidate; the book has no place for loose notes today, so it would need a new backend concept.

## 2. Platforms and tech

**Expo (React Native), one codebase for iPhone and Android.** What the alternatives would have meant:

| | Expo / React Native (chosen) | PWA (installable website) | Native (Swift + Kotlin) |
|---|---|---|---|
| Reuse | Same language (TypeScript, React), same API, types and wording | Reuses the web app outright | None: two new codebases |
| Record with the screen locked or in the background | Yes (`expo-audio` background recording) | No, on iPhone | Yes, best control |
| Record offline, upload later | Yes | Partly; iPhone may clear stored data | Yes |
| Push notifications | Yes (`expo-notifications`) | iPhone only once installed to the home screen, and unreliable | Yes |
| Store presence | Yes | No | Yes |
| Cost | One codebase, two stores | Cheapest | Roughly twice Expo |

A PWA fails the one job the app exists for, recording in spare moments with the phone in a pocket. Native buys little
over Expo for this feature set.

- **Same accounts:** Better Auth's Expo plugin keeps the session cookie in the phone's secure storage and sends it to
  the API, which already checks that cookie. One change on the Better Auth server; FastAPI is untouched.
- **Voice:** the phone records audio, and our server transcribes it with the OpenAI key it already has. That's a few
  tenths of a cent per minute. Today's web voice typing is the browser's own speech recognition, which needs a
  connection and the page open, so it can't record offline or with the screen locked.
- **Offline:** answers wait in an on-phone queue and upload themselves later (screen 06).
- **Push:** a daily question at a time you choose (screen 08). The backend has no scheduler today, so this needs one.

## 3. Money and stores (still open)

v1 has **no purchase flow**. You sign in with an account made on the web, and the app's "Start your free trial" opens
the web sign-up. How the app takes money is still to be decided. The options are in
[money and stores](money-and-stores.md):

- **A. Free companion app, subscribe on the web.** One billing system (Stripe). Apple allows this for companions to a
  paid web service if the app has no call to buy outside the US. That includes words: the server's trial messages say
  "Upgrade to Pro…", so the app shows its own neutral wording. In the US, linking to web checkout is allowed, behind a
  server switch.
- **B. Also sell Pro in the app.** One-tap purchase, but about 15% of each app subscription goes to Apple or Google,
  and it means a second billing system to keep in step.

Either way, the app's v1 is judged by **answers per user** and **trial-to-paid among app users**, not app revenue.

## 4. Key screens

In the public site's look (paper, deep green, burnt orange, Nunito Sans). Made-up book and author. Each screen says
what exists today and what's **new for the app** (yellow tag). Source: [`screens/mockups.html`](screens/mockups.html).

| | Screen | Exists today? |
|---|---|---|
| 01 | [Sign in](screens/01-sign-in.png) ("Start your free trial" opens the web sign-up) | Yes (same account) |
| 02 | [Today: your next question](screens/02-today.png) | Data yes; layout new |
| 03 | [One question, one big button](screens/03-question.png) | Questions yes; layout new |
| 04 | [Recording, offline and locked-screen](screens/04-recording.png) | **New** |
| 05 | [Check the transcript, save](screens/05-review-answer.png) | Answer box yes; transcription **new** |
| 06 | [Saved, and the upload queue](screens/06-saved-and-upload-queue.png) | Progress yes; queue **new** |
| 07 | [Read the draft, small fixes](screens/07-read-draft.png) | Yes (drafts from your answers) |
| 08 | [Reminders](screens/08-reminders.png) | **New** |

## 5. What it takes

**App (Expo), about 4–6 weeks:** sign-in, Today, question, recording, transcript check, offline queue, draft reading
and small edits, reminder settings, account deletion (Apple requires it), store builds.

**Backend, about 2–3 weeks, overlapping** (detail in [code findings](code-findings.md)):
- the Better Auth Expo plugin (small);
- an audio-to-answer endpoint that transcribes and then deletes the audio (medium);
- device tokens and a scheduler for daily questions (medium, the part most likely to grow);
- app-safe wording for trial refusals, plus a server switch for the US checkout link (small).

**Reused as they are:** books, chapters, questions, saving answers, progress, drafts, chapter text, account and plans.
The trial and Pro rules apply automatically because the server enforces them.

**Store setup, 1–2 weeks alongside:** developer accounts (the owner is enrolling), privacy labels, a privacy-policy line
about voice recordings, first review.

**Risks**
- **Store review** may reject a companion it thinks should sell in-app. Keep all buy wording out of the app outside the US.
- **Fees in court:** Apple's US link-out fee may rise from 0% after the 11 Jan 2027 hearing. Hence the server switch.
- **A trial that ends in the app** is a dead end outside the US. No trial-end email exists today, so app users need
  something that brings them back to the web.
- **Editing HTML drafts on a phone** could lose formatting. Fall back to read-only if it does.
- **New infrastructure:** push scheduling, and a transcription model to add to the backend's model-date check
  (`backend/app/services/ai/model_dates.py`).
- **Two looks:** the signed-in web app is still dark with indigo buttons, unlike the public site and the app.

## Team defaults

- **Transcription doesn't count against the AI allowance; an AI clean-up pass still does**, as on the web. v1 shows
  the raw transcript to check and has no clean-up step. Caps: 10 minutes per recording; Pro 60 minutes a day; the trial
  90 minutes in total. Neither the price nor the advertised "30 AI generations" changes.
- **The app uses the warm public look.** Moving the signed-in web app to it is separate work.

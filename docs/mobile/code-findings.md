# Mobile app: what the code does today (checked on main at `967f1f74`, 2 Jan 2027)

Everything here was read from the code on `origin/main`, not assumed. File paths are in the Auto Author repo.

## Voice input today: on the device, in the browser, with no audio on our servers

- Voice typing uses the browser's own speech recognition (`window.SpeechRecognition || window.webkitSpeechRecognition`),
  set to `continuous = true`, `interimResults = true`, `lang = 'en-US'`.
  - `frontend/src/components/chapters/VoiceTextInput.tsx` (lines 180–190), used by the chapter-question answer box
    (`frontend/src/components/chapters/questions/QuestionDisplay.tsx`).
  - The same approach on the book-summary page, `frontend/src/app/dashboard/books/[bookId]/summary/page.tsx` (lines 295–340).
- The words go straight into the text box. **No audio leaves the browser to us.** The browser may send it to its own maker
  to recognise (Chrome does). Firefox has no speech recognition, so no voice button appears there
  (`useSpeechRecognitionSupported`).
- It only works while the page is open, in the foreground and online. That's the gap a phone app fills.

## Audio upload or transcription endpoint: none

- No endpoint takes audio. The only file uploads are the book cover (`POST /books/{id}/cover-image`) and the avatar
  (`POST /users/me/avatar`), both images.
- "Transcription" in the backend means **text clean-up**: `POST /books/{id}/chapters/{cid}/enhance-transcription`
  (`backend/app/api/endpoints/chapter_ai.py:392`) takes text that was already dictated and asks the AI to tidy it
  ("Dictation Cleanup"). It is metered as an AI feature (`enhance_transcription` in `backend/app/core/entitlements.py`).
- `config.py:233` has optional AWS settings commented "for transcription and storage", and `pyproject.toml` notes
  "AWS SDK for transcription and S3". Only the S3 storage path is wired (`settings` storage backend `s3`). Nothing calls a
  transcription service.
- The backend already holds an OpenAI key (`OPENAI_API_KEY`), so a server-side transcription endpoint needs no new
  supplier.

## Sign-in: same accounts can work on a phone with one server change

- Better Auth runs inside the Next.js app (`frontend/src/lib/auth.ts`): email and password, two-step sign-in
  (`twoFactor`) and the terms-acceptance plugin. No Google or Apple sign-in.
- FastAPI checks the Better Auth **session cookie** against MongoDB (`backend/app/core/better_auth_session.py:146`,
  `validate_better_auth_session` → `get_session_token_from_cookies`). No bearer tokens.
- A native app can send that cookie itself. Better Auth's official Expo plugin does exactly this: the server adds the
  `expo()` plugin and the app's scheme to `trustedOrigins`, and the app keeps the cookie in the phone's secure storage
  and sends it as a `Cookie` header on each API call (Better Auth docs, Expo integration). **FastAPI needs no auth change
  for this**, as long as the cookie name and signature it expects are what the Expo client sends. Check on staging
  before building.
- Because there's no third-party sign-in, Apple's rule that apps offering Google/Facebook login must also offer
  Sign in with Apple doesn't apply.
- Apple requires in-app account deletion for apps that let you create an account. `DELETE /api/v1/users/me` exists.

## API endpoints a phone app can reuse as they are (all under `/api/v1`)

| Need | Endpoint | File |
|---|---|---|
| Who am I, plan | `GET /users/me` | `users.py:41` |
| Delete account | `DELETE /users/me` | `users.py:155` |
| Books list / one book | `GET /books/`, `GET /books/{id}` | `books.py:125`, `:168` |
| Chapters and their state | `GET /books/{id}/chapters/metadata` | `chapters.py:120` |
| Table of contents | `GET /books/{id}/toc` | `book_toc.py:252` |
| A chapter's questions | `GET /books/{id}/chapters/{cid}/questions` | `chapter_questions.py:158` |
| Read / save one answer | `GET`, `PUT .../questions/{qid}/response` | `chapter_questions.py:260`, `:371` |
| Save several answers (offline catch-up) | `POST .../questions/responses/batch` | `chapter_questions.py:861` |
| Interview progress | `GET .../question-progress` | `chapter_questions.py:675` |
| Make the chapter draft | `POST .../generate-draft` | `chapter_ai.py:70` |
| Read / save chapter text | `GET`, `PATCH .../content` | `chapter_content.py:59`, `:117` |
| Plan and price (public) | `GET /billing/plans` | `billing.py:235` |

The trial rules follow automatically, because they live on the server: the free trial's one-chapter interview and draft
(`require_trial_chapter`, `TRIAL_DENIAL_MESSAGES`), the 30-generation trial allowance and Pro's 50 a day and 500 a month.
The live `/billing/plans` says this today: Pro `$49.00` a `month`; free `total: 30`, `draft_chapters: 1`, `export: false`.

## What the backend would need added

1. **Expo sign-in plugin** on the Better Auth server (Next.js) and the app scheme in `trustedOrigins`. Small.
2. **Audio-to-answer endpoint**, for example `POST .../questions/{qid}/audio`: take an audio file (cap length, e.g. 10
   minutes), transcribe it with OpenAI, return the text for the person to check. Keep or delete the audio? Recommend
   delete after transcription (less to protect, nothing new for the privacy policy to say beyond "processed to
   transcribe"). The privacy policy would still need a line about voice recordings. Medium.
3. **Push notifications**: a table of device tokens (`POST /users/me/devices`, `DELETE` on sign-out), and something that
   sends the daily question at each person's chosen time. **The backend has no scheduler today**: the only timed jobs
   are GitHub Actions health checks. So this needs a small job runner (a cron container or an in-process scheduler).
   Medium, and the part most likely to grow.
4. **App-safe refusal wording and a US-link switch**: the 402 texts in `TRIAL_DENIAL_MESSAGES`
   (`backend/app/core/entitlements.py`) say "Upgrade to Pro…", which Apple treats as a call to buy outside the US. So
   either the app maps each refusal to its own text, or the server returns a neutral variant to the app. Also a server
   setting that turns the US web-checkout link on or off per App Store storefront. Small.
5. **Optional "next question" endpoint**: the app can work out the next unanswered question from the endpoints above,
   but one call would make the Today screen and notifications simpler. Small.

## Chapter text format, a risk for phone editing

Chapter content is TipTap HTML. Editing it on a phone as plain text could lose formatting. v1 should allow small edits
within a paragraph only, or show the draft read-only with "open on the web" if that round-trip proves fragile.

## Look

- The public pages (landing, pricing, sign-up) use the warm palette in `frontend/src/app/marketing.css`:
  paper `#FFF7EA`, ink `#1F3B3A`, muted ink `#4E615F`, call to action `#C2410C` / `#9A3412`, sage `#DDEFE9`,
  sun `#FFD873`, blush `#FFE1D3`, font Nunito Sans. The mock-ups use these, with the contrast pairings that file pins
  (white on CTA 5.18:1, ink on paper 11.3:1).
- The signed-in web app is still dark grey with indigo buttons (`--color-primary: rgb(79 70 229)` in `globals.css`). So
  a phone app in the warm look would not match the web app people sign in to. The app uses the warm look (a team default; see the brief).

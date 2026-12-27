# Auto Author

[![Tests](https://github.com/frankbria/auto-author/actions/workflows/tests.yml/badge.svg)](https://github.com/frankbria/auto-author/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Follow on X](https://img.shields.io/twitter/follow/FrankBria18044?style=social)](https://x.com/FrankBria18044)

> Your book is already in your head. Auto Author interviews you chapter by chapter
> and turns your answers into a draft you edit and own.

Auto Author is for people writing a long-form non-fiction book who know their
subject but stall at the blank page. Instead of one prompt for the whole book,
it asks you questions for every chapter, by text or by voice, and drafts each
chapter from your answers, so the stories and examples are yours.

**Try it:** [app.autoauthor.app](https://app.autoauthor.app). The free trial
covers one chapter; Pro is a monthly subscription for the whole book.

| | |
|---|---|
| ![The Auto Author dashboard listing three books in progress](frontend/public/screenshots/dashboard.webp) | ![A book's overview page with its chapter list, the steps still to do and its word count](frontend/public/screenshots/book-overview.webp) |
| All your books in one place | A plan for the whole book |
| ![An interview question for one chapter, with a box for the answer and a button to answer by speaking](frontend/public/screenshots/interview-questions.webp) | ![The chapter editor showing a draft built from the author's answers, with AI writing tools above it](frontend/public/screenshots/chapter-editor.webp) |
| Questions for every chapter | A draft you edit and own |

<sub>Screens from a seeded local build, the same set the landing page shows.</sub>

## How it works

1. Describe your book in a few paragraphs, typed or dictated.
2. Answer a few questions about the book as a whole.
3. Get a proposed table of contents and edit it, chapters and subchapters, until
   it is the book you mean.
4. For each chapter, answer the interview questions Auto Author asks, by typing
   or speaking.
5. Auto Author drafts the chapter from your answers, in the style you choose
   (professional, conversational, academic, creative or technical).
6. Edit the draft in a full rich-text editor, with AI help to restyle or improve
   a passage.
7. Export the manuscript as PDF, DOCX, EPUB or Markdown (Pro).

## Features

**Writing**
- AI table of contents from your summary, with clarifying questions first and
  an editor for the result
- Interview questions per chapter: regenerate them, rate them, and track how
  many you have answered
- AI chapter drafts from your answers, plus style transforms and text
  enhancement on any passage
- Rich-text chapter editor (TipTap) with chapter tabs and a status for each
  chapter (draft, in progress, completed, published)
- Auto-save every 3 seconds by default (adjustable from 3 to 30 in settings),
  with a local backup in the browser if the network drops
- Voice input through the browser's Web Speech API, in browsers that support it,
  with optional AI clean-up of dictated text

**Export**
- PDF and DOCX with templates and page options, EPUB, and Markdown (one file, or
  a ZIP with one file per chapter)

**Account**
- Email and password sign-up with email verification and password reset
- Two-factor authentication (TOTP) with backup codes, and a list of active
  sessions you can revoke
- Book covers and a profile picture
- Download your data, or delete your account

**Plans**
- Free trial: every AI feature, AI drafts for one chapter, 30 AI generations in
  total, no export
- Pro: a monthly Stripe subscription for the whole book, with export. The price
  comes from Stripe and is shown on the [pricing page](https://app.autoauthor.app/pricing).

## What leaves your browser

- **To the AI provider** (OpenAI by default, or the OpenAI-compatible service a
  deployment configures): your book summary and details, your interview answers,
  chapter text you ask it to work on, and dictated text when you ask for a
  clean-up.
- **Voice audio** never reaches Auto Author's servers. The browser's own speech
  service turns it into text: Google in Chrome, Apple in Safari.
- **Other services** a deployment may use: Stripe for payments, Resend or
  SendGrid for email, S3 or Cloudinary for uploaded images, and optionally Sentry
  for error reports and GoatCounter for cookieless page counts on the public pages.

The full list is in the app's privacy policy (`/privacy`).

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS, TipTap |
| Backend | FastAPI (Python 3.13) |
| Database | MongoDB |
| Auth | [better-auth](https://www.better-auth.com/), httpOnly cookie sessions stored in MongoDB |
| AI | OpenAI SDK; any OpenAI-compatible endpoint (for example Ollama) via `AI_BASE_URL` |
| Payments | Stripe Checkout and Customer Portal |

## Run it locally

**Prerequisites:** Node.js 24+, Python 3.13+ with [uv](https://docs.astral.sh/uv/),
and MongoDB on `localhost:27017` (a local install, `docker run mongo`, or an
Atlas URI). The compose files in this repo are the deploy setup and include no
database.

```bash
git clone https://github.com/frankbria/auto-author.git
cd auto-author
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

Unchanged, the two examples work against MongoDB on `localhost:27017`. Things to
know:

- Set `OPENAI_API_KEY` in `backend/.env` for the AI features. To use another
  OpenAI-compatible endpoint, set `AI_BASE_URL` and `AI_API_KEY` instead; the
  defaults are `gpt-6-luna` and, for chapter drafts, `gpt-6.1-terra`
  (`AI_MODEL_DEFAULT`, `AI_MODEL_LONG_OUTPUT`, `AI_MODEL_DRAFT`).
- `ENVIRONMENT` is required (`development|test|staging|production`); the backend
  refuses to start without it. The example sets `development`.
- `DATABASE_NAME` and `BETTER_AUTH_SECRET` must match in the two files: the
  backend reads the sessions better-auth writes. The example secret is refused
  in staging and production; generate one with
  `python -c 'import secrets; print(secrets.token_urlsafe(64))'`.
- `NEXT_PUBLIC_API_URL` includes `/api/v1`.
- With no email provider set, the verification link is printed in the
  frontend's terminal.
- The free-trial limits apply locally too (`PLAN_ENFORCEMENT_ENABLED=true`). Set
  it to `false` to lift the plan gates on your own machine.
- Uploads go to a local `uploads/` folder in development. Production needs S3 or
  Cloudinary.
- `BYPASS_AUTH` is for automated tests only. It takes effect only together with
  `E2E_ALLOW_BYPASS=1`, and production refuses it.

Backend (API on `http://127.0.0.1:8000`, interactive docs at `/docs`):

```bash
cd backend
uv sync
uv run uvicorn app.main:app --reload
```

Frontend (app on `http://localhost:3000`), in a second terminal:

```bash
cd frontend
npm install
npm run dev
```

## Tests

```bash
# Frontend: Jest
cd frontend
npm run lint && npm run typecheck && npm test
npm run test:coverage

# Backend: pytest (needs MongoDB on localhost:27017)
cd backend
uv sync --extra test
uv run pytest --cov=app tests/ --cov-report=term-missing

# End to end: Playwright
cd frontend
npx playwright test            # or --ui
npx playwright test --config=playwright.real-auth.config.ts   # real sign-in, own servers on 3001/8001
```

CI (`tests.yml`) runs all of these, plus a dependency audit, on every pull
request, and fails below 85% coverage on both sides (frontend branches: 75%). Pre-commit hooks run lint and
tests locally; see [CONTRIBUTING.md](CONTRIBUTING.md).

## AI errors

Failed AI calls are retried with exponential backoff, up to `AI_MAX_RETRIES`
times (default 3). After that, the API returns a structured error (429 for rate
limits, 503 for timeouts and connection errors) with a message for the user,
rather than a silent fallback.

## Project structure

```
auto-author/
├── frontend/   # Next.js app: src/app (routes), components, hooks, lib, e2e, __tests__
├── backend/    # FastAPI app (uv): app/api, core, db, models, schemas, services; tests/
├── docs/       # Documentation (index: docs/README.md)
├── scripts/    # Repo-level scripts and guard tests
└── docker-compose*.yml
```

## Documentation

The index is [docs/README.md](docs/README.md). Most used:

- **Users:** [user manual](docs/user-guide/user-manual.md) and per-feature guides
  in [docs/user-guide/](docs/user-guide/), including
  [table of contents generation](docs/user-guide/toc-generation.md)
- **API:** [docs/api/](docs/api/); the live reference is the backend's OpenAPI
  docs at `/docs`
- **Developers:** [docs/development/](docs/development/),
  [testing infrastructure](docs/references/testing-infrastructure.md) and
  [CONTRIBUTING.md](CONTRIBUTING.md)
- **Changes:** [docs/CHANGELOG.md](docs/CHANGELOG.md)

Work is tracked in [GitHub issues](https://github.com/frankbria/auto-author/issues).
Deploys are run by hand by the maintainers; merging to `main` does not deploy.

## Not built

These have come up in planning and do not exist yet: collaborative editing,
a writing-analytics dashboard, a research assistant, chapter image generation,
and a mobile app. Writing-reminder and marketing-email preferences can be saved
in settings, but no such emails are sent.

## Contributing

Contributions and suggestions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md)
first: feature branches, conventional commits, and CI must pass.

## License

[MIT](LICENSE) © 2025 Noatak Enterprises, LLC, dba Bria Strategy Group

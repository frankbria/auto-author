# Auto Author

AI-assisted long-form non-fiction writing. Next.js frontend + FastAPI backend, MongoDB.

- `frontend/` — Next.js app
- `backend/` — FastAPI app (uv-managed)
- `docs/` — all documentation (index: `docs/README.md`); `docs/references/` = on-demand deep dives (table below)

Detailed per-issue changelog: [`docs/CHANGELOG.md`](docs/CHANGELOG.md). Append new entries **there**, not here.

**Latest state (2026-10-10):** The 2026-10-01 SaaS launch review is the working backlog. Its issues carry a `[PX.Y]` title prefix and are worked lowest first. Every P0 is closed except two that wait on the operator: #773 (the support mailbox needs an MX record) and #782 (production deploy path, parked as draft PR #911). On that date 72 P1 and 20 P2 issues were open. **Production (#782, go-ahead 2026-11-30)** is https://app.autoauthor.app (API https://api.app.autoauthor.app) on frank-prod2-server, alongside staging; a production deploy needs the owner's yes each time. See `.github/DEPLOYMENT.md` → Production deploy. The supply-chain audit gate is baselined: `scripts/audit_gate.py` fails CI only on advisories absent from `security-baseline.json`. Adding a dependency with a new advisory means either fixing it or adding it to that file with a reason. CI gates green and enforced.

---

## Reference docs — read on demand

| When | File |
|------|------|
| Creating or reorganizing documentation | `docs/README.md` (layout and where new docs go) |
| Using LoadingStateManager, ProgressIndicator, DeleteBookModal | `docs/references/component-documentation.md` |
| Completing a feature / opening a PR | `docs/references/quality-standards.md` |
| Perf-sensitive work (TOC 3000ms, Export 5000ms budgets) | `docs/references/performance-monitoring.md` |
| Writing or fixing tests | `docs/references/testing-infrastructure.md` |
| Current test status | CI on `main` (`gh run list --branch main`); coverage floors are enforced there |

---

## Commands

Root `package.json` has only `npm test` (→ `scripts/test-all.sh`). Everything else runs inside `frontend/` or `backend/`.

```bash
# Tasks: GitHub issues, [PX.Y] title prefix, worked lowest first
gh issue list --state open

# Frontend
cd frontend && npm run lint && npm run typecheck && npm test
npm run test:coverage

# Backend — test tooling lives in the `test` extra to keep prod installs lean
cd backend && uv sync --extra test         # one-time
uv run pytest --cov=app tests/ --cov-report=term-missing

# E2E
cd frontend && npx playwright test --ui
BYPASS_AUTH=true npx playwright test       # Playwright's webServer sets E2E_ALLOW_BYPASS=1
npx playwright test --config=playwright.real-auth.config.ts   # real auth, no bypass (#843); starts its own servers on 3001/8001
```

### Staging E2E (real auth against https://dev.autoauthor.app)

```bash
cd frontend
cp tests/e2e/staging/.env.test.example tests/e2e/staging/.env.test   # set STAGING_TEST_EMAIL / STAGING_TEST_PASSWORD
npm run test:e2e:staging
```

Specs: `tests/e2e/staging/complete-user-journey.spec.ts`, `regressions.spec.ts` (#83 session/401, ObjectId, #54 answer persistence), `email-verification.spec.ts` (#971: a throwaway mail.tm sign-up receives the verification email and its link signs in). CI: `.github/workflows/e2e-staging-tests.yml` — after each successful "Deploy Staging (Containers)" run (on the deployed commit), manual dispatch, or PRs labeled `e2e-staging`; no schedule (#916), `staging-health.yml` probes `/api/v1/health` + frontend every 15 minutes instead (#811); needs GitHub Secrets `TEST_USER_EMAIL` / `TEST_USER_PASSWORD`. See `tests/e2e/staging/README.md`.

---

## Quality gates

Standards, checklists, and E2E requirements: **`docs/references/quality-standards.md`**. The repo-specific facts:

- **CI is the real gate.** `main` branch protection requires the `Frontend Tests` and `Backend Tests` checks (coverage included) to pass. Merge via PR — no `--admin`, no `--no-verify`. Gates have been green at baseline and enforced since #118.
- **`pre-commit` IS installed and its hooks DO run on every commit** (corrected in #561 — this entry previously claimed the installed hook was the bd flush hook and ran no gates; `.git/hooks/pre-commit` is the pre-commit framework's own hook). Lint, tests and coverage run locally on commit for the paths each hook declares.
  ```bash
  pre-commit run --from-ref HEAD~1 --to-ref HEAD  # check just your commits before a PR
  pre-commit run backend-lint --all-files         # one hook, whole tree
  ```
  Watch for a stale `.git/hooks/pre-commit.legacy` shadowing behavior.
- **Backend lint is `ruff`, pinned.** `ruff` is pinned to an exact version in the `test` extra and `[tool.ruff.lint]` selects `E4,E7,E9,F` explicitly, so the gate checks the same thing across ruff upgrades rather than growing with each release (ruff's own default set reports 1522 findings here; the pinned one reports 0). It runs in pre-commit **and** in CI's `Security Audit` job — the hook is bypassable with `--no-verify`, CI is not. **No formatter is enforced**: `black` and `ruff format` disagree with the tree on 36 and 42 files respectively, so adopting either is its own mechanical PR, not a drive-by.
- Coverage floor is 85% (frontend thresholds 85/85/75/85 lines/statements/branches/functions).
- **`uv.lock` is the only backend dependency source of truth.** The generated `backend/requirements.txt` export was deleted in #534 — nothing installed from it, and it cost a manual regen on every backend dep PR. Those PRs are now mergeable as they arrive. Procedure: `docs/references/quality-standards.md` → Backend Dependency Updates.
- Never commit to `main` directly — `feature/<name>`, PR, conventional commits.

---

## Code style

Files under 500 lines. Never hardcode secrets. Tests before implementation. WCAG 2.1 AA for user-facing UI.

---

## Deployment

- Staging: https://dev.autoauthor.app (frontend), https://api.dev.autoauthor.app (backend). SSH access details are in the operator's local runbook.
- **Shared box — other apps run here.** Backend is on 8000, frontend on 3002, but check nginx for current truth before assuming a port is free.
- **Containers since 2026-08-12 (#484)** — `deploy-staging-containers.yml` ships the compose files and pulls a `sha-` image tag; the tag *is* the release id; roll back by deploying an older tag. PM2 is gone (#656, #846).
- **Application secrets live in `/opt/auto-author/.env` on the box, not in GitHub secrets.** The one workflow that writes it is `sync-staging-env.yml` (manual), and only the `MONGODB_URI` key, from the `staging` environment secret; no other GitHub secret reaches the box. See `docs/STAGING-DEPLOYMENT.md`.

---

## Environment

- Python: `uv`. Node: `npm`.
- `BYPASS_AUTH=true` only takes effect alongside `E2E_ALLOW_BYPASS=1` in **every** environment (frontend middleware #272, backend FastAPI #307). Backend production is hard-blocked regardless. Never use in production.
- **`ENVIRONMENT` is required by the backend** (`development|test|staging|production`, #777): missing or unknown refuses to start, and compose has no default. Local runs need it in `backend/.env` or the shell; the staging workflows export `staging`.
- Otherwise standard Next.js / FastAPI vars — see `.env.example`.

---

## API

Auth: better-auth session cookie. The backend looks the session up in MongoDB and checks the cookie signature with `BETTER_AUTH_SECRET`; there is no JWT or Bearer token. Session list/revoke via better-auth native APIs (Settings → Security).

Core endpoints: `/api/v1/books`, `/api/v1/chapters`, `/api/v1/toc`, `/api/v1/export`. Full reference in the backend OpenAPI docs.

Shipped features (for orientation): book CRUD + type-to-confirm deletion, AI TOC wizard, chapter tabs, TipTap editor, AI draft generation, auto-save (3s debounce + localStorage fallback), voice input, PDF/DOCX export, performance monitoring, unified error handling with retry.

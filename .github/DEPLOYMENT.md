# Deployment Configuration — Secrets, Variables and the Box `.env`

What each live workflow in `.github/workflows/` reads from GitHub, and which
application values live on the staging box instead. Every entry below was
cross-checked against those files and `docker-compose.yml`; nothing here is
aspirational.

Configure GitHub values at: `Settings` → `Secrets and variables` → `Actions`, or
under `Settings` → `Environments` → `staging` for environment-scoped ones.

> ### ⚠️ Application secrets live on the box, and one workflow writes one of them
>
> Staging is the container deploy (#484). `deploy-staging-containers.yml` ships
> the compose files and runs `docker compose up` — **it writes no env file**.
> Every application secret (`MONGODB_URI`, `DATABASE_NAME`, `BETTER_AUTH_SECRET`,
> `OPENAI_API_KEY`, Stripe, AWS, Cloudinary, …) is read from
> `<app-dir>/.env` **on the server**, which is maintained by hand.
>
> **The one exception is `MONGODB_URI`.** `sync-staging-env.yml` (manual
> dispatch, #537) writes the `staging` environment secret `MONGODB_URI` into
> that file in place, leaving a timestamped `.env.bak.*` beside it and every
> other key untouched, then (unless dispatched with `recreate=false`) recreates
> the containers on the running tag. Dispatching it with a
> stale secret puts the stale credential on the box.
>
> No other GitHub secret named after an application value is read by anything.
> **Changing one does not change what staging is running.** See
> `docs/STAGING-DEPLOYMENT.md` for the box setup and
> `docs/DATABASE_CONNECTION_STANDARD.md` for the database values.

> **Scope matters.** The staging test credentials (`TEST_USER_EMAIL`,
> `TEST_USER_PASSWORD`) and `MONGODB_URI` are **environment** secrets on the
> `staging` environment, not repository secrets — a workflow that reads them
> must declare `environment: staging` or it will silently receive empty strings.

---

## Which workflow uses what

| Workflow | Reads |
|---|---|
| `deploy-staging-containers.yml` | `TS_CLIENT_ID`, `TS_AUTH_SECRET`, `SSH_KEY`, `STAGING_KNOWN_HOSTS`, `USER`, `STAGING_TS_HOST` (falls back to `HOST`); repository secret `STAGING_APP_DIR` (the box's app directory; a secret so the public logs mask it) |
| `sync-staging-env.yml`, `set-staging-billing.yml` | the same server-access secrets and `STAGING_APP_DIR`, plus `MONGODB_URI` for the env sync (staging environment) |
| `build-images.yml` | `GITHUB_TOKEN` (automatic); staging and production environment **variables** `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_BETTER_AUTH_URL`, `NEXT_PUBLIC_SENTRY_DSN` |
| `e2e-staging-tests.yml` | `TEST_USER_EMAIL`, `TEST_USER_PASSWORD` (staging environment) |
| `staging-health.yml`, `production-health.yml` | nothing — public URLs only |
| `glm-review.yml` | `ZHIPU_API_KEY` |
| `deploy-production-containers.yml` | `production` environment only, see [Production deploy](#production-deploy) |

---

## Production deploy

`deploy-production-containers.yml` (#782) is manual-dispatch only and takes the
same `sha-` tag staging does; the box pulls `auto-author-backend:<tag>` and
`auto-author-frontend:<tag>-production` (#779) through
`docker-compose.production.yml`. Every value below is set on the **`production`
environment** (`Settings` → `Environments` → `production`), never at repository
level. The names are deliberately distinct from staging's: an unset environment
secret falls back to the repository secret of the same name, and the repo-level
`SSH_KEY`/`USER`/`HOST` point at staging.

| Kind | Name | Value |
|---|---|---|
| repository variable | `DEPLOY_USER` | `deploy`: the box's unprivileged login (not root, not in the docker group) |
| secret | `PRODUCTION_HOST` | Tailscale hostname of the production box |
| secret | `PRODUCTION_SSH_KEY` | Private key for that user |
| secret | `PRODUCTION_SSH_KNOWN_HOSTS` | The box's `known_hosts` line(s); the host key is pinned, not trusted on first use |
| secret | `PRODUCTION_TS_CLIENT_ID` | Tailscale OAuth client id (its own client, not staging's) |
| secret | `PRODUCTION_TS_AUTH_SECRET` | Tailscale OAuth client secret |
| variable | `PRODUCTION_TS_TAGS` | That client's **full** tag set, comma-separated (#490: a subset is rejected) |
| secret | `PRODUCTION_DEPLOY_INBOX` | The wrapper's inbox directory on the box (`<deploy-inbox>`) |
| secret | `PRODUCTION_DEPLOY_WRAPPER` | The wrapper's absolute path on the box (`<deploy-wrapper>`), exactly as the box lets `deploy` run it with sudo |

This repository is public, so it names no server: box names, paths on the boxes and the staging, API and analytics hostnames are placeholders in the docs (`<app-dir>`, `<staging-api-url>` and so on), and the workflows read the paths from the variables above. The team's private ops notes hold the values. `scripts/test_no_operator_network_identifiers.py` keeps them out.

`DEPLOY_USER` is the one repository-level value. It is not secret, and it is a
variable, so it can never fall back to staging's repository secret `USER`. The
old `PRODUCTION_SSH_USER` secret and the `PRODUCTION_DEPLOY_PATH`,
`PRODUCTION_COMPOSE_PROJECT`, `PRODUCTION_BACKEND_PORT` and
`PRODUCTION_FRONTEND_PORT` variables are no longer read: the box fixes the layout.

**CI is not root on the box.** The workflow logs in as `deploy` and runs no
docker command. It uploads the two compose files to
`<deploy-inbox>/incoming/`, writes the tag to
`<deploy-inbox>/tag` and runs
`sudo -n <deploy-wrapper>`, with no arguments and the
job's ghcr.io login on stdin. That is the only thing sudo lets `deploy` run for
this app (`/etc/sudoers.d/deploy`). The root-owned wrapper:

- accepts only a `sha-` tag;
- refuses the run if either upload differs byte for byte from the reviewed
  copies in `<approved-dir>`;
- puts those copies in `<production-app-dir>`;
- runs compose there as project `auto-author-app`, with the box-local
  compose override's port overlay;
- prints `previous-tag=<tag>` (the summary's rollback target), pulls, starts,
  health-checks backend `:8000` and frontend `:3003`, checks the frontend env
  for backend secrets (#781, the same pattern as staging) and prunes;
- logs in to ghcr.io in a throwaway root-only docker config, falling back to an
  anonymous pull.

**A merged change to `docker-compose.yml` or `docker-compose.production.yml`
fails the next production deploy** until an operator, as root on the box,
reviews and approves that merged commit:

```bash
prod-deploy-approve auto-author <40-hex commit on main>         # shows the diff
prod-deploy-approve auto-author <40-hex commit on main> --yes   # installs it
```

The approve tool fetches the files from GitHub at that commit and requires the
commit to be on `main`. CI's upload never becomes root's copy.

**Side-by-side layout (#1339).** The production box also serves the
`autoauthor.app` landing page, as its own compose project `auto-author` in
`<landing-dir>` on host port 3002. The app runs next to it:

| | Landing page | App |
|---|---|---|
| Directory | `<landing-dir>` | `<production-app-dir>` |
| Compose project | `auto-author` | `auto-author-app` |
| Host ports | 3002 | frontend 3003, backend 8000 |
| Served at | `autoauthor.app` | `app.autoauthor.app`, `<production-api-host>` |

The wrapper hard-codes the app's column. CI cannot point it at the landing's
directory, project or port, which is why the workflow no longer needs its own
"Refuse to touch another app" check.

On the box, `<production-app-dir>/bin/compose` wraps the same compose call (with
the box-local compose override that pins the same two host ports) for
running things by hand; the nightly backup is set up as in
docs/BACKUP-RESTORE.md → Production paths.

The environment itself also needs a **deployment branch policy of `main`
only**. The workflow refuses a non-`main` ref as well, but only the branch
policy stops a branch from editing that check away. Do **not** add required
reviewers: `build-images.yml` borrows the `production` environment for its
`NEXT_PUBLIC_*` variables on every push to `main`, and a reviewer gate would
hold every image build. The deploy is gated by being manual-dispatch only.

The same environment carries the frontend build **variables**
`NEXT_PUBLIC_API_URL` (`<production-api-url>/api/v1`),
`NEXT_PUBLIC_BETTER_AUTH_URL` (`https://app.autoauthor.app`) and, optionally,
`NEXT_PUBLIC_SENTRY_DSN`. `build-images.yml` fails the production frontend
build if either URL is unset, or if the API URL doesn't end in `/api/v1`.

On the box, the `.env` holds the application secrets exactly as staging's does,
plus `BETTER_AUTH_URL`, which the production overlay requires instead of
inheriting the base file's staging default. Production is
`https://app.autoauthor.app` with the API at `<production-api-url>`
(#778: the frontend on a subdomain, the API at `api.<that subdomain>`, so the
session cookie is shared between them). Rollback: re-run the workflow with the
tag the run summary lists as "previously running".

---

## Server access (GitHub secrets)

| Secret | Description | Example |
|--------|-------------|---------|
| `SSH_KEY` | Private SSH key for server access | `-----BEGIN OPENSSH PRIVATE KEY-----…` |
| `STAGING_KNOWN_HOSTS` | The box's SSH host keys in `known_hosts` form, keyed by the alias `auto-author-staging` (every ssh/scp passes `-o HostKeyAlias=auto-author-staging`, so it does not matter which name `STAGING_TS_HOST`/`HOST` holds). Deploy and env-sync SSH with `StrictHostKeyChecking=yes`, so a box answering with any other key is refused before authentication (#859). If the box is rebuilt or its keys rotate, re-scan over Tailscale (`ssh-keyscan <tailscale-ip>`), compare the fingerprints with a trusted session, replace the host field with `auto-author-staging`, and update this secret | `auto-author-staging ssh-ed25519 AAAA…` |
| `USER` | SSH username | — |
| `STAGING_TS_HOST` | Tailscale hostname for the box; preferred over `HOST` | `staging-vps` |
| `HOST` | Fallback when `STAGING_TS_HOST` is unset | `<staging-host>` |
| `TS_CLIENT_ID` | Tailscale OAuth client id — the deploy runs over Tailscale (#485, #489) | — |
| `TS_AUTH_SECRET` | Tailscale OAuth client secret; needs the client's full tag set (#490) | — |

## Frontend build values (GitHub environment variables)

`NEXT_PUBLIC_*` values are inlined into the browser bundle at **build** time, so
the image build reads them from the `staging` environment's variables, not from
the box. Setting one only in the box `.env` changes nothing the browser sees.

| Variable | Description | Example |
|----------|-------------|---------|
| `NEXT_PUBLIC_API_URL` | Backend API URL, including the version prefix | `<staging-api-url>/api/v1` |
| `NEXT_PUBLIC_BETTER_AUTH_URL` | Frontend application URL | `<staging-url>` |
| `NEXT_PUBLIC_SENTRY_DSN` | Frontend Sentry DSN; empty ⇒ Sentry off. A DSN is designed to be public | — |

The session cookie's domain is derived from the frontend URL's host:
`<staging-host>` yields `.<staging-host>`, which the API at
`<staging-api-host>` also receives. **Production must not put the frontend
on the apex with the API at `api.<apex>`** (#778). `.autoauthor.app` would also
match the shared staging box, so an apex gets a host-only cookie that
`api.autoauthor.app` never receives. Use a subdomain for production
(`app.autoauthor.app` + `<production-api-host>`), or serve the API from the
frontend's own host.

---

## Application values (keys in `<app-dir>/.env`)

`docker-compose.yml` passes the whole file to the backend and a fixed list of
names to the frontend. It asserts the required ones with `${VAR:?...}`, so a
missing key fails the deploy with a named error.

### Required

| Key | Description |
|-----|-------------|
| `MONGODB_URI` | Connection string, **no database name in the path**. Compose also hands it to the frontend as `DATABASE_URL` |
| `DATABASE_NAME` | Database name, e.g. `auto_author_staging` |
| `BETTER_AUTH_SECRET` | better-auth's session-cookie signing secret, used by **both** backend and frontend. 64+ random chars |
| `OPENAI_API_KEY` | AI provider key (see `docs/STAGING-DEPLOYMENT.md` → AI provider settings) |
| `ENVIRONMENT` | Exported by the workflows as `staging`; there is no default (#777) |

A database name in the URI path breaks Atlas auth (it becomes `defaultauthdb`,
which `authSource` then defaults to) and is ignored by the app regardless.
Percent-encode the password. Full rules and the rotation runbook:
`docs/DATABASE_CONNECTION_STANDARD.md`. Staging uses MongoDB Atlas: when the
server's IP changes, add the new address to the Atlas allowlist or every deploy
health check fails.

Generate `BETTER_AUTH_SECRET` with:

```bash
python -c 'import secrets; print(secrets.token_urlsafe(64))'
```

Both containers read the same key from the same file, so they cannot disagree.
Rotating it signs every user out.

### Recommended

Deploys succeed without these, but the corresponding feature is silently
degraded — which is worse than a loud failure. Set them.

| Key | Description |
|-----|-------------|
| `EMAIL_SERVICE_PROVIDER`, `EMAIL_SERVICE_API_KEY`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME` | Verification and password-reset mail (#332). The frontend's `/api/health` reports which provider is configured |
| `SENTRY_DSN` | Backend Sentry DSN; empty ⇒ Sentry off |
| `BACKEND_CORS_ORIGINS` | Plain comma-separated origins, **not** a quoted JSON array — the dotenv reader mangles the quotes into invalid JSON and `Settings()` fails at start-up |
| `E2E_EXEMPT_EMAILS` | The staging E2E account's address, exempting it from rate limits, AI quota and entitlement checks. Fenced to non-production in code |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID_PRO` | Billing; webhooks answer 503 without the webhook secret |

### Optional

| Key | Description |
|-----|-------------|
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `AWS_S3_BUCKET` | S3 storage and transcription |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Image storage |

> ⚠️ These reach the **backend** only; the frontend container is given a fixed
> list of names (#781). Never expose a credential under a `NEXT_PUBLIC_` name —
> Next.js inlines those into the client bundle at build time, publishing the
> secret to every visitor.

`BYPASS_AUTH` is not something to set on the box: the backend ignores it unless
`E2E_ALLOW_BYPASS=1` is also set, and refuses to start with it in production.

---

## Verification

1. Merge to `main`: a change under `backend/`, `frontend/` or a compose file runs
   `build-images.yml`, which publishes `sha-<short>` images. A docs-only merge
   publishes nothing.
2. Dispatch the deploy with that tag:
   `gh workflow run deploy-staging-containers.yml -f image_tag=sha-<short>`.
3. The workflow waits for both containers to answer locally; then check
   `<staging-api-url>/api/v1/health` and
   `<staging-url>/api/health` from outside.
4. `e2e-staging-tests.yml` runs after a successful deploy, with the specs from
   the commit the deploy was dispatched from (normally the deployed build; not
   after a rollback to an older tag). Wait for it before calling the deploy done.

---

## Troubleshooting

### Deployment fails with "connection refused" or an SSH timeout

- Verify `SSH_KEY`, `STAGING_KNOWN_HOSTS`, `USER`, `STAGING_TS_HOST`, and the Tailscale OAuth client. `Host key verification failed` means the box's key no longer matches `STAGING_KNOWN_HOSTS`.
- The staging host runs fail2ban in aggressive mode and bans bursty connections.

### Backend health check fails

- `BETTER_AUTH_SECRET` unset or weak — the app deliberately refuses to start.
- MongoDB unreachable — `/api/v1/health` reports `mongodb: error: OperationFailure`
  for bad credentials and `error: TimeoutError` when the IP allowlist or the
  cluster blocks it (the ping is cut off after 5 seconds).
- `docker compose -f docker-compose.yml -f docker-compose.staging.yml logs --tail=100 backend`
  in `<app-dir>` (export `IMAGE_TAG` and `ENVIRONMENT` first; see
  `docs/STAGING-DEPLOYMENT.md`).
- Check which keys the box has, **without printing their values**:
  ```bash
  cut -d= -f1 <app-dir>/.env    # names only
  grep -c '^BETTER_AUTH_SECRET=.\+' <app-dir>/.env   # 1 = set and non-empty
  ```
  Never `cat` that file — it holds the database URI, the auth secret, the
  OpenAI key, and any AWS credentials, and it tends to get pasted into tickets
  and screen shares.

### CORS errors

- `BACKEND_CORS_ORIGINS` must contain the frontend URL and must not be a quoted
  JSON array (see above).
- A real preflight needs the request-method header, not just `Origin`:
  ```bash
  curl -s -D - -o /dev/null -X OPTIONS <API_URL>/books \
    -H "Origin: <FRONTEND_URL>" \
    -H "Access-Control-Request-Method: POST" | grep -i access-control-allow-origin
  ```

### Password reset does nothing

`EMAIL_SERVICE_*` keys are unset. The UI reports success either way; the
frontend's `/api/health` names the configured provider.

---

## Security Practices

1. **Never prefix a secret with `NEXT_PUBLIC_`** — Next.js inlines those into the client bundle at build time. `scripts/check-secrets.sh` blocks commits that introduce one.
2. Rotate secrets periodically, and immediately after any suspected exposure.
3. Use different values per environment; never share staging and production secrets.
4. Never enable `BYPASS_AUTH` in a deployed environment. Production blocks it in code.

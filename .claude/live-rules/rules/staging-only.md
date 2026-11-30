---
description: Staging and production environments
globs: [".github/workflows/**", "docker-compose*.yml", "frontend/Dockerfile", "backend/Dockerfile", "docs/STAGING-DEPLOYMENT.md"]
prompt: ["production", "deploy"]
priority: 80
---
There are two environments. Staging is https://dev.autoauthor.app on frankbria-localdev. Production
(#782, owner's go-ahead 2026-11-30) is https://app.autoauthor.app with the API at
https://api.app.autoauthor.app on frank-prod2-server, with its own GitHub `production` environment.

- Every per-environment mechanism covers both: `build-images.yml` builds a frontend per environment
  (`<tag>-staging`, `<tag>-production`), and each needs its environment's `NEXT_PUBLIC_*` variables.
- A production deploy reaches real users and charges real cards. It happens only on the owner's
  explicit yes for that deploy, never as a side effect of a merge. Staging stays where changes are
  tried first.
- Before reporting "blocked on the owner", check whether the change itself created the blocker. If it
  did, remove the blocker instead of reporting it.
- A staging deploy is a `Deploy Staging (Containers)` dispatch with the backend's `sha-<short>` tag from
  a build made after #779; the frontend image is `<tag>-staging`. Check `/api/v1/health` before and
  after, and wait for the post-deploy E2E run before calling it deployed. A production deploy uses the
  same tag; the frontend image is `<tag>-production`.

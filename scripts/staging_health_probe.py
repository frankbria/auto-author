#!/usr/bin/env python3
"""Staging health probe (#916): the API health check plus the frontend.

No AI, no auth, public URLs only. It catches infra drift between deploys (the
#537 Atlas credential outage left /health answering 503 for days) now that the
E2E suite only runs after a deploy. The API must answer 200 with
{"status": "healthy"}; the frontend root must answer 200; and the frontend's
own health route must say an email provider is configured (#968), because
without one nobody can finish signing up and nothing else shows it. Each
attempt checks all three; it exits 0 on the first fully healthy attempt and 1
after the last.

After the last failed attempt it also asks a control site unrelated to staging
(Cloudflare's trace page) for the runner's public IP and nearest Cloudflare
location (#1371). Most failures are timeouts from some GitHub runners while the
box is healthy; that line says whether the runner could reach anything at all,
and which address to give the hosting provider.

Run: python3 scripts/staging_health_probe.py
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get("API_HEALTH_URL", "https://api.dev.autoauthor.app/api/v1/health")
FRONTEND = os.environ.get("FRONTEND_URL", "https://dev.autoauthor.app/")
FRONTEND_HEALTH = FRONTEND.rstrip("/") + "/api/health"
ATTEMPTS = int(os.environ.get("PROBE_ATTEMPTS", "3"))
DELAY = float(os.environ.get("PROBE_DELAY", "20"))
CONTROL = os.environ.get("CONTROL_URL", "https://www.cloudflare.com/cdn-cgi/trace")


def fetch(url):
    try:
        with urllib.request.urlopen(url, timeout=15) as res:
            return res.status, res.read(500).decode(errors="replace")
    except urllib.error.HTTPError as err:
        return err.code, err.read(500).decode(errors="replace")
    except OSError as err:  # refused, DNS, TLS, timeout (URLError is an OSError)
        return None, str(err)


def problems():
    found = []
    status, body = fetch(API)
    try:
        verdict = json.loads(body).get("status")
    except (ValueError, AttributeError):
        verdict = None
    if status != 200 or verdict != "healthy":
        found.append(f"{API} -> {status} {body!r}")
    status, body = fetch(FRONTEND)
    if status != 200:
        found.append(f"{FRONTEND} -> {status} {body[:200]!r}")
    status, body = fetch(FRONTEND_HEALTH)
    try:
        configured = json.loads(body)["email"]["configured"]
    except (ValueError, KeyError, TypeError):
        configured = None
    if status != 200 or configured is None:
        # e.g. a build from before the route existed: say so, not "no provider".
        found.append(
            f"{FRONTEND_HEALTH} -> {status} {body[:200]!r}: the frontend health"
            " route did not answer, so whether sign-up email can be sent is unknown"
        )
    elif configured is not True:
        found.append(
            f"{FRONTEND_HEALTH} -> {status} {body[:200]!r}: no email provider is"
            " configured, so no new account can verify its address"
        )
    return found


def egress():
    """One line on the runner's own network, from the control site's trace page."""
    status, body = fetch(CONTROL)
    if status is None:
        return f"control site {CONTROL} failed too ({body[:200]!r}): the runner's own network is down"
    if status != 200:
        return f"control site {CONTROL} answered {status}, so the runner's network works; no IP from it"
    trace = dict(line.split("=", 1) for line in body.splitlines() if "=" in line)
    return f"control site reachable: runner ip={trace.get('ip')} colo={trace.get('colo')}"


def main():
    for attempt in range(1, ATTEMPTS + 1):
        found = problems()
        if not found:
            print(f"healthy: {API}, {FRONTEND} and its email provider (attempt {attempt}/{ATTEMPTS})")
            return 0
        print(f"attempt {attempt}/{ATTEMPTS} failed: " + "; ".join(found))
        if attempt < ATTEMPTS:
            time.sleep(DELAY)
    print(egress())
    return 1


if __name__ == "__main__":
    sys.exit(main())

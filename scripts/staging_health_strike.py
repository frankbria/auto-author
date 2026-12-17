#!/usr/bin/env python3
"""How many staging health runs in a row have failed their probe? (three strikes)

A single failed probe is usually a short network blip between GitHub's runners
and the staging host: of 45 failures from Oct 14 to Nov 21, 2026 almost all
were one run between two green ones, and the box was healthy each time. Two in
a row were not rare either: from Dec 15 to 17 there were 30 failure streaks in
200 runs, 22 of one run, 6 of two, one of three and one of five, all with the
box healthy (#1371). So the workflow alerts on the third failed probe in a row,
about 30 to 45 minutes into a real outage.

This script runs only after a failed probe. It walks back through the earlier
runs of this workflow that reached a verdict, counts how many in a row had a
failed probe, and writes `alert=yes` to $GITHUB_OUTPUT if this failure makes
ALERT_AT in a row, else `alert=no`. A run's probe failed if either of the two
steps below ran: the warning step (which ends green) or the alerting step
(which fails the run). Step names, not the run's colour, because a warning run
is green on purpose and a run can go red for other reasons, such as a failed
checkout.

If GitHub cannot be asked, it answers yes: alerting on one failure is the old
behaviour, never a missed outage.

Run (in the workflow): python3 scripts/staging_health_strike.py
Env: GH_REPO, RUN_ID, WORKFLOW_FILE (default staging-health.yml), GITHUB_OUTPUT
"""

import json
import os
import subprocess
import sys

# These must match the step names in .github/workflows/staging-health.yml
# (scripts/test_staging_triggers.py checks they do).
WARN_STEP = "Failed probe: not alerting yet"
ALERT_STEP = "Fail the run: probe failed three times in a row"
ALERT_AT = 3

VERDICTS = {"success", "failure"}


def previous_probe_failed(steps):
    """True if a run whose job steps are `steps` had a failed probe."""
    for step in steps:
        if step.get("name") == WARN_STEP and step.get("conclusion") == "success":
            return True
        if step.get("name") == ALERT_STEP and step.get("conclusion") == "failure":
            return True
    return False


def earlier_runs(runs, current_id):
    """Earlier runs that reached a verdict, latest first (cancelled runs are skipped)."""
    return [
        run
        for run in runs
        if str(run.get("id")) != str(current_id) and run.get("conclusion") in VERDICTS
    ]


def gh_json(path):
    out = subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout
    return json.loads(out)


def strike():
    """This failure's place in its streak: 1 for a lone failure, capped at ALERT_AT."""
    repo = os.environ["GH_REPO"]
    current = os.environ.get("RUN_ID", "")
    workflow = os.environ.get("WORKFLOW_FILE", "staging-health.yml")
    runs = gh_json(f"repos/{repo}/actions/workflows/{workflow}/runs?status=completed&per_page=10")
    count = 1
    for run in earlier_runs(runs.get("workflow_runs", []), current)[: ALERT_AT - 1]:
        jobs = gh_json(f"repos/{repo}/actions/runs/{run['id']}/jobs")
        if not previous_probe_failed([step for job in jobs.get("jobs", []) for step in job.get("steps", [])]):
            break
        count += 1
    return count


def main():
    try:
        count = strike()
        print(f"failed probe {count} in a row; alerting at {ALERT_AT}")
    except Exception as err:  # any surprise from GitHub must alert, not go quiet
        count = ALERT_AT
        print(f"could not read the earlier runs ({err}), so alerting as before")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a") as fh:
            fh.write(f"alert={'yes' if count >= ALERT_AT else 'no'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Three-strike staging alert: the decision script and its workflow wiring.

`gh` is replaced by a stub on PATH that serves canned run and job lists, so the
script is run as the workflow runs it. The wiring tests pin the step names the
script looks for, since a renamed step would silently make every failure a
lone one (no alert, ever).

Run: uvx --with pytest --with pyyaml pytest scripts/test_staging_health_strike.py -q
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "staging_health_strike.py"
HEALTH = REPO / ".github" / "workflows" / "staging-health.yml"

sys.path.insert(0, str(REPO / "scripts"))
import staging_health_strike as strike

# Serves the run list, and each run's jobs from FAKE_JOBS/<run id>.json.
STUB = """#!/bin/sh
[ -z "${FAKE_GH_FAILS:-}" ] || exit 1
case "$2" in
  *"/runs?"*) cat "$FAKE_RUNS" ;;
  *"/jobs") id=${2%/jobs}; cat "$FAKE_JOBS/${id##*/}.json" ;;
  *) exit 1 ;;
esac
"""

WARN = {"name": strike.WARN_STEP}
ALERT = {"name": strike.ALERT_STEP}
GREEN = "green"
WARNED = "warned"
ALERTED = "alerted"
BROKEN = "broken"  # red for another reason: the probe never ran


def steps(kind=GREEN):
    return [
        {"name": "Probe API health and frontend root", "conclusion": "success"},
        {**WARN, "conclusion": "success" if kind == WARNED else "skipped"},
        {"name": "Open, update or close the alert issue", "conclusion": "success"},
        {**ALERT, "conclusion": "failure" if kind == ALERTED else "skipped"},
    ]


def run(tmp_path, history, runs_body=None, **extra):
    """Run the script as run 100, after `history`: earlier runs, latest first."""
    gh = tmp_path / "gh"
    gh.write_text(STUB)
    gh.chmod(0o755)
    jobs = tmp_path / "jobs"
    jobs.mkdir()
    runs = []
    for run_id, kind in zip(range(99, 0, -1), history):
        red = kind in (ALERTED, BROKEN)
        runs.append({"id": run_id, "conclusion": "failure" if red else "success"})
        (jobs / f"{run_id}.json").write_text(json.dumps({"jobs": [{"steps": steps(kind)}]}))
    (tmp_path / "runs.json").write_text(runs_body or json.dumps({"workflow_runs": runs}))
    out = tmp_path / "output"
    env = {
        **os.environ,
        "PATH": f"{tmp_path}:{os.environ['PATH']}",
        "FAKE_RUNS": str(tmp_path / "runs.json"),
        "FAKE_JOBS": str(jobs),
        "GH_REPO": "o/r",
        "RUN_ID": "100",
        "GITHUB_OUTPUT": str(out),
        **extra,
    }
    result = subprocess.run(
        [sys.executable, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    return out.read_text()


def test_the_threshold_is_three():
    assert strike.ALERT_AT == 3


@pytest.mark.parametrize(
    "history",
    [[], [GREEN], [WARNED, GREEN], [GREEN, WARNED, WARNED]],
    ids=["no earlier run", "after a green run", "second in a row", "streak broken by green"],
)
def test_first_and_second_failures_in_a_row_do_not_alert(tmp_path, history):
    assert run(tmp_path, history) == "alert=no\n"


def test_third_failure_in_a_row_alerts(tmp_path):
    # Warned runs are green on purpose, so their colour says nothing.
    assert run(tmp_path, [WARNED, WARNED, GREEN]) == "alert=yes\n"


def test_an_ongoing_outage_keeps_alerting(tmp_path):
    assert run(tmp_path, [ALERTED, WARNED, WARNED]) == "alert=yes\n"


def test_a_red_run_for_another_reason_is_not_a_strike(tmp_path):
    # e.g. checkout failed: neither strike step ran, so the streak stops there.
    assert run(tmp_path, [WARNED, BROKEN, WARNED]) == "alert=no\n"


def test_unreadable_history_alerts_as_before(tmp_path):
    assert run(tmp_path, [GREEN], FAKE_GH_FAILS="1") == "alert=yes\n"


def test_a_malformed_api_reply_alerts(tmp_path):
    assert run(tmp_path, [], runs_body="[]") == "alert=yes\n"


def test_cancelled_and_current_runs_are_skipped():
    runs = [
        {"id": 100, "conclusion": None},
        {"id": 98, "conclusion": "cancelled"},
        {"id": 97, "conclusion": "success"},
    ]
    assert [r["id"] for r in strike.earlier_runs(runs, "100")] == [97]


@pytest.mark.parametrize("kind, failed", [(GREEN, False), (WARNED, True), (ALERTED, True)])
def test_previous_probe_failed_reads_only_the_strike_steps(kind, failed):
    assert strike.previous_probe_failed(steps(kind)) is failed


def workflow_steps():
    wf = yaml.safe_load(HEALTH.read_text())
    (job,) = wf["jobs"].values()
    return {s.get("name"): s for s in job["steps"]}


def test_workflow_step_names_match_what_the_script_reads():
    named = workflow_steps()
    assert strike.WARN_STEP in named
    assert strike.ALERT_STEP in named


def test_workflow_alerts_and_fails_only_on_the_alert_verdict():
    named = workflow_steps()
    probe = next(s for s in named.values() if s.get("id") == "probe")
    check = next(s for s in named.values() if s.get("id") == "strike")
    alert = next(s for s in named.values() if "ci-alert-issue.sh" in s.get("run", ""))
    warn, fail = named[strike.WARN_STEP], named[strike.ALERT_STEP]
    # A failed probe alone must not turn the run red.
    assert probe["continue-on-error"] is True
    assert "staging_health_strike.py" in check["run"]
    assert check["if"] == "steps.probe.outcome == 'failure'"
    assert "steps.strike.outputs.alert == 'no'" in warn["if"]
    for step in (alert, fail):
        assert "steps.strike.outputs.alert == 'yes'" in step["if"]
    assert "exit 1" in fail["run"]

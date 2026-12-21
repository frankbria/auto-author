"""When the staging E2E suite and the staging health probe run (#916).

The E2E suite used to run every 6 hours against a build that had not changed in
weeks, spending live OpenAI calls to re-test it. It now runs after each
successful staging deploy, on the deployed commit. Infra drift between deploys
(the Atlas credential outage, #537) is the job of a separate, AI-free probe.

The probe is exercised against a local HTTP server standing in for staging.

Run: uvx --with pytest --with pyyaml pytest scripts/test_staging_triggers.py -q
"""

import json
import os
import re
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parent.parent
WORKFLOWS = REPO / ".github" / "workflows"
E2E = WORKFLOWS / "e2e-staging-tests.yml"
DEPLOY = WORKFLOWS / "deploy-staging-containers.yml"
HEALTH = WORKFLOWS / "staging-health.yml"
LIVE_HEALTH = WORKFLOWS / "production-health.yml"
PROBE = REPO / "scripts" / "staging_health_probe.py"


def load(path):
    wf = yaml.safe_load(path.read_text())
    # PyYAML reads the bare key `on:` as the boolean True (YAML 1.1).
    return wf, wf.get(True) or wf["on"]


def test_staging_e2e_runs_after_deploy_not_on_a_schedule():
    _, on = load(E2E)
    assert "schedule" not in on
    deploy_name = yaml.safe_load(DEPLOY.read_text())["name"]
    # workflow_run matches by the deploy workflow's `name:`; a rename there would
    # silently stop every post-deploy run, so the two are compared, not hardcoded.
    assert on["workflow_run"] == {"workflows": [deploy_name], "types": ["completed"]}
    assert "workflow_dispatch" in on and "pull_request" in on


def test_post_deploy_run_needs_a_green_deploy_and_tests_its_commit():
    wf, _ = load(E2E)
    job = wf["jobs"]["e2e-staging"]
    cond = " ".join(job["if"].split())
    assert "github.event.workflow_run.conclusion == 'success'" in cond
    assert "github.event.workflow_run.head_repository.full_name == github.repository" in cond
    # The #191 fork guard for labelled PRs is unchanged.
    assert "contains(github.event.pull_request.labels.*.name, 'e2e-staging')" in cond
    assert "github.event.pull_request.head.repo.full_name == github.repository" in cond
    checkout = next(s for s in job["steps"] if s.get("uses", "").startswith("actions/checkout@"))
    assert checkout["with"]["ref"] == "${{ github.event.workflow_run.head_sha }}"


def test_health_probe_is_scheduled_ai_free_and_alerts_with_its_own_label():
    wf, on = load(HEALTH)
    assert on["schedule"] and "workflow_dispatch" in on
    assert wf["permissions"] == {"contents": "read"}
    text = HEALTH.read_text()
    assert not re.search(r"\bsecrets\.\w", text), "public URLs only: the probe needs no secret"
    (job,) = wf["jobs"].values()
    # `actions: read` only so the strike check can read the previous run.
    assert job["permissions"] == {"contents": "read", "issues": "write", "actions": "read"}
    probe = next(s for s in job["steps"] if "staging_health_probe.py" in s.get("run", ""))
    alert = next(s for s in job["steps"] if "ci-alert-issue.sh" in s.get("run", ""))
    assert probe["id"] == "probe"
    # Alert only on a real verdict: a skipped probe (checkout failed) or a
    # cancelled run must not read as "recovered" and close the issue.
    assert "steps.probe.outcome == 'failure'" in alert["if"]
    assert "steps.probe.outcome == 'success'" in alert["if"]
    assert alert["env"]["ALERT_LABEL"] == "ci-alert:staging-health"
    assert alert["env"]["ALERT_TITLE"].startswith("[P0.27.1] ")
    # P1.29 (#811): an outage is noticed within a quarter of an hour, and the
    # open issue is not given a comment by every one of those runs.
    assert [entry["cron"] for entry in on["schedule"]] == ["*/15 * * * *"]
    assert int(alert["env"]["ALERT_QUIET_HOURS"]) >= 1


def test_the_live_site_gets_the_same_probe_under_its_own_names():
    (staging_wf, _), (live_wf, live_on) = load(HEALTH), load(LIVE_HEALTH)
    assert live_on["schedule"] and "workflow_dispatch" in live_on
    (staging_job,), (live_job,) = staging_wf["jobs"].values(), live_wf["jobs"].values()
    probe = next(s for s in live_job["steps"] if s.get("id") == "probe")
    assert probe.pop("env") == {
        "API_HEALTH_URL": "https://api.app.autoauthor.app/api/v1/health",
        "FRONTEND_URL": "https://app.autoauthor.app/",
    }
    # Without this the live site's strikes would be counted from staging's runs.
    strike = next(s for s in live_job["steps"] if s.get("id") == "strike")
    assert strike["env"].pop("WORKFLOW_FILE") == LIVE_HEALTH.name

    def neutral(job):
        text = json.dumps(job)
        for name in ("[P0.27.1]", "[P0.27.2]"):
            text = text.replace(name, "[N]")
        return re.sub(r"(?i)staging(?!_health)|production", "SITE", text)

    assert neutral(live_job) == neutral(staging_job)
    assert live_wf["permissions"] == staging_wf["permissions"]
    assert live_wf["concurrency"]["group"] != staging_wf["concurrency"]["group"]


class Staging(BaseHTTPRequestHandler):
    """Answers each path from the server's `answers` script, one per hit."""

    def do_GET(self):
        script = self.server.answers[self.path]
        status, body = script.pop(0) if len(script) > 1 else script[0]
        self.server.hits[self.path] = self.server.hits.get(self.path, 0) + 1
        self.send_response(status)
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


HEALTHY = (200, json.dumps({"status": "healthy", "checks": {"mongodb": "ok", "config": "ok"}}))
UNHEALTHY = (
    503,
    json.dumps({"status": "unhealthy", "checks": {"mongodb": "error: OperationFailure", "config": "ok"}}),
)
PAGE = (200, "<html>ok</html>")
EMAIL_OK = (200, json.dumps({"status": "ok", "email": {"configured": True, "provider": "resend"}}))
EMAIL_MISSING = (200, json.dumps({"status": "ok", "email": {"configured": False, "provider": None}}))


@pytest.fixture
def staging():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Staging)
    server.hits = {}
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()


TRACE = (200, "fl=1\nh=www.cloudflare.com\nip=203.0.113.7\ncolo=IAD\nloc=US\n")


PLANS = (200, json.dumps({"plans": {"free": {"total": 30}, "pro": {"daily": 50}}}))


def probe(
    server, health, frontend, attempts=2, email=(EMAIL_OK,), control=(TRACE,), prefix="/api/v1", script=None, plans=PLANS
):
    base = f"http://127.0.0.1:{server.server_address[1]}"
    if script is None:
        script = f'fetch("{base}{prefix}/billing/plans",{{}})'
    server.answers = {
        "/api/v1/health": list(health),
        "/": list(frontend),
        "/api/health": list(email),
        "/trace": list(control),
        "/pricing": [(200, '<script src="/other.js" async></script><script src="/app.js" async></script>')],
        "/other.js": [(200, "console.log(1)")],
        "/app.js": [(200, script)],
        "/api/v1/billing/plans": [plans],
    }
    env = {
        **os.environ,
        "API_HEALTH_URL": f"{base}/api/v1/health",
        "FRONTEND_URL": f"{base}/",
        "CONTROL_URL": f"{base}/trace",
        "PROBE_ATTEMPTS": str(attempts),
        "PROBE_DELAY": "0",
    }
    return subprocess.run([sys.executable, str(PROBE)], env=env, capture_output=True, text=True)


def test_probe_passes_when_api_is_healthy_and_frontend_serves(staging):
    result = probe(staging, [HEALTHY], [PAGE])
    assert result.returncode == 0, result.stdout + result.stderr


def test_probe_fails_on_unhealthy_api_and_names_the_failing_check(staging):
    result = probe(staging, [UNHEALTHY], [PAGE])
    assert result.returncode == 1
    assert "OperationFailure" in result.stdout
    assert staging.hits["/api/v1/health"] == 2, "every attempt is used before failing"


def test_probe_fails_when_health_answers_200_without_a_healthy_verdict(staging):
    # e.g. nginx serving the frontend's HTML on the API host after a bad config
    result = probe(staging, [(200, "<html>not the api</html>")], [PAGE])
    assert result.returncode == 1


def test_probe_fails_when_frontend_root_is_not_200(staging):
    result = probe(staging, [HEALTHY], [(502, "Bad Gateway")])
    assert result.returncode == 1
    assert "502" in result.stdout


NO_PROVIDER = "no email provider is configured"
NO_ANSWER = "health route did not answer"


@pytest.mark.parametrize(
    "answer, reason",
    [
        (EMAIL_MISSING, NO_PROVIDER),
        ((200, json.dumps({"status": "ok", "email": {"configured": "yes"}})), NO_PROVIDER),
        # A build from before the route existed must not be reported as a lost provider.
        ((404, "Not Found"), NO_ANSWER),
        ((200, "<html>not json</html>"), NO_ANSWER),
        ((200, json.dumps({"status": "ok"})), NO_ANSWER),
    ],
    ids=["not configured", "not a boolean true", "route missing", "not json", "no email key"],
)
def test_probe_fails_unless_the_frontend_says_email_is_configured(staging, answer, reason):
    # #968: without a provider no new account can verify its address (#792),
    # and nothing else outside the container shows it.
    result = probe(staging, [HEALTHY], [PAGE], email=[answer])
    assert result.returncode == 1
    assert "/api/health" in result.stdout and reason in result.stdout


def test_probe_fails_when_the_browser_code_lacks_the_api_prefix(staging):
    # #1481: production was built without /api/v1. Health, pages and email were all fine.
    result = probe(staging, [HEALTHY], [PAGE], prefix="")
    assert result.returncode == 1
    assert "the browser code calls" in result.stdout and "/api/v1/billing/plans" in result.stdout


def test_probe_fails_when_the_browser_code_calls_another_environments_api(staging):
    # That API may well answer, so the address itself has to be compared.
    result = probe(staging, [HEALTHY], [PAGE], script='fetch("https://api.other.test/api/v1/billing/plans")')
    assert result.returncode == 1
    assert "https://api.other.test/api/v1/billing/plans" in result.stdout


@pytest.mark.parametrize(
    "answer",
    [
        (404, json.dumps({"detail": "Not Found"})),
        (200, json.dumps({"plans": None})),
        (200, json.dumps({"plans": {"free": {"total": 30}}})),
        (200, json.dumps({"plans": {"free": "invalid", "pro": "invalid"}})),
        (200, "<html>not json</html>"),
    ],
    ids=["404", "null plans", "no pro plan", "plans are not objects", "not json"],
)
def test_probe_fails_when_the_plans_are_not_served(staging, answer):
    result = probe(staging, [HEALTHY], [PAGE], plans=answer)
    assert result.returncode == 1
    assert "call for the plans fails" in result.stdout


def test_probe_stops_at_the_first_script_that_does_not_load():
    sys.path.insert(0, str(REPO / "scripts"))
    import staging_health_probe as module

    fetched = []

    def fake(url, limit=500):
        fetched.append(url)
        if url == module.PRICING:
            return 200, '<script src="/a.js"></script><script src="/b.js"></script>'
        return None, "timed out"

    original, module.fetch = module.fetch, fake
    try:
        assert "/a.js -> None" in module.browser_api_problem()
    finally:
        module.fetch = original
    assert len(fetched) == 2


def test_probe_only_fetches_the_sites_own_scripts():
    sys.path.insert(0, str(REPO / "scripts"))
    import staging_health_probe as module

    fetched = []

    def fake(url, limit=500):
        fetched.append(url)
        page = '<script src="http://169.254.169.254/x.js"></script><script src="//evil.test/y.js"></script>'
        return 200, page if url == module.PRICING else ""

    original, module.fetch = module.fetch, fake
    try:
        assert "no API address found" in module.browser_api_problem()
    finally:
        module.fetch = original
    assert fetched == [module.PRICING]


def test_probe_fails_when_it_cannot_find_what_the_browser_code_calls(staging):
    result = probe(staging, [HEALTHY], [PAGE], script="console.log(2)")
    assert result.returncode == 1
    assert "no API address found" in result.stdout


def test_probe_rides_out_one_transient_failure(staging):
    result = probe(staging, [UNHEALTHY, HEALTHY], [PAGE], attempts=3)
    assert result.returncode == 0, result.stdout
    assert staging.hits["/api/v1/health"] == 2


def test_probe_fails_when_staging_is_unreachable():
    env = {
        **os.environ,
        "API_HEALTH_URL": "http://127.0.0.1:9/api/v1/health",
        "FRONTEND_URL": "http://127.0.0.1:9/",
        "CONTROL_URL": "http://127.0.0.1:9/trace",
        "PROBE_ATTEMPTS": "1",
        "PROBE_DELAY": "0",
    }
    result = subprocess.run([sys.executable, str(PROBE)], env=env, capture_output=True, text=True)
    assert result.returncode == 1
    assert "runner's own network is down" in result.stdout


def test_a_failed_probe_names_the_runner_ip_from_the_control_site(staging):
    # #1371: most failures are timeouts from some runners while the box is
    # healthy; the address is what the hosting provider needs.
    result = probe(staging, [UNHEALTHY], [PAGE])
    assert result.returncode == 1
    assert "control site reachable: runner ip=203.0.113.7 colo=IAD" in result.stdout
    assert staging.hits["/trace"] == 1, "asked once, after the last attempt"


def test_a_control_site_error_status_is_not_a_network_outage(staging):
    # Any HTTP answer proves the runner reached the internet.
    result = probe(staging, [UNHEALTHY], [PAGE], control=[(503, "down")])
    assert result.returncode == 1
    assert "answered 503, so the runner's network works" in result.stdout
    assert "network is down" not in result.stdout


def test_a_healthy_probe_does_not_ask_the_control_site(staging):
    result = probe(staging, [HEALTHY], [PAGE])
    assert result.returncode == 0
    assert "/trace" not in staging.hits

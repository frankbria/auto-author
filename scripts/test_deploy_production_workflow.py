"""Production deploy: gated, validated, and unable to borrow staging's config (#782).

The Clerk-era `deploy-production.tbd` deployed nothing (`echo ... # Add your
deployment commands here`). Its replacement runs on a box that serves paying
users, so the properties below are the ones whose absence would not show up as a
red run: a deploy that starts without approval, pulls a tag nobody built, falls
back to a staging secret, or brings the stack up as staging all "succeed".

Run: uvx --with pytest --with pyyaml pytest scripts/test_deploy_production_workflow.py -q
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parent.parent
WORKFLOWS = REPO / ".github" / "workflows"
WORKFLOW = WORKFLOWS / "deploy-production-containers.yml"
OVERLAY = REPO / "docker-compose.production.yml"
TAG_STEP = "Validate image tag"


@pytest.fixture(scope="module")
def wf() -> dict:
    return yaml.safe_load(WORKFLOW.read_text())


@pytest.fixture(scope="module")
def job(wf: dict) -> dict:
    assert list(wf["jobs"]) == ["deploy"], "expected exactly one job"
    return wf["jobs"]["deploy"]


@pytest.fixture(scope="module")
def steps(job: dict) -> list[dict]:
    return job["steps"]


def _step(steps: list[dict], name: str) -> dict:
    found = [s for s in steps if s.get("name") == name]
    assert len(found) == 1, f"expected exactly one step named {name!r}"
    return found[0]


def _run_tag_check(steps: list[dict], tag: str) -> subprocess.CompletedProcess:
    # The step's own script, run the way Actions runs a bash `run:` block.
    script = _step(steps, TAG_STEP)["run"]
    return subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
        env={"IMAGE_TAG": tag, "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
    )


def test_the_clerk_era_scaffold_is_gone():
    assert not (WORKFLOWS / "deploy-production.tbd").exists()


def test_manual_dispatch_only_with_a_required_tag(wf: dict):
    # PyYAML reads the bare key `on` as boolean True.
    on = wf.get("on", wf.get(True))
    assert list(on) == ["workflow_dispatch"], "production must never deploy on push/schedule"
    tag = on["workflow_dispatch"]["inputs"]["image_tag"]
    assert tag["required"] is True and tag["type"] == "string"


def test_runs_in_the_production_environment(job: dict):
    # The main-only branch policy lives on this environment (no reviewers: build-images borrows it).
    assert job["environment"]["name"] == "production"


def test_least_privilege_and_no_racing_deploys(wf: dict):
    # packages: read only for the run's own ghcr.io login, as staging does since the 2026-11-03 stale-login outage.
    assert wf["permissions"] == {"contents": "read", "packages": "read"}
    assert wf["concurrency"] == {"group": "deploy-production", "cancel-in-progress": False}


@pytest.mark.parametrize("tag", ["sha-abc1234", "sha-0123456789abcdef0123456789abcdef01234567"])
def test_tag_validation_accepts_a_sha_tag(steps: list[dict], tag: str):
    result = _run_tag_check(steps, tag)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize(
    "tag",
    [
        "",
        "latest",
        "staging",
        "sha-abc123",  # too short
        "sha-ABC1234",  # metadata-action emits lowercase
        "sha-abc1234-production",  # the overlay appends the suffix itself
        "sha-abc1234-staging",
        "sha-abc1234; rm -rf /",
        "sha-abc1234'$(id)'",
        "sha-abc1234\nsha-def5678",
    ],
)
def test_tag_validation_rejects_anything_else(steps: list[dict], tag: str):
    result = _run_tag_check(steps, tag)
    assert result.returncode != 0, f"accepted {tag!r}"
    assert "::error::" in result.stdout


def test_tag_is_validated_before_any_secret_is_touched(steps: list[dict]):
    first = next(i for i, s in enumerate(steps) if "secrets." in yaml.safe_dump(s))
    assert steps.index(_step(steps, TAG_STEP)) < first


def test_the_input_never_reaches_a_script_by_interpolation():
    # `${{ inputs.x }}` inside `run:` is pasted into the script before bash sees
    # it, so the validation could be bypassed by the value it validates. It may
    # only arrive through `env:`.
    for lineno, line in enumerate(WORKFLOW.read_text().splitlines(), 1):
        if "inputs." in line and "${{" in line:
            assert re.match(r"\s*IMAGE_TAG: \$\{\{ inputs\.image_tag \}\}\s*$", line), (
                f"line {lineno}: {line.strip()}"
            )


def test_secrets_never_fall_back_to_staging_names():
    # An environment secret that is unset resolves to the REPOSITORY secret of the
    # same name, and the repo-level SSH_KEY/USER/HOST are staging's.
    names = set(re.findall(r"secrets\.([A-Za-z0-9_]+)", WORKFLOW.read_text()))
    assert names, "no secrets referenced; parser is broken"
    # GITHUB_TOKEN is the job's own automatic token, never a repository secret.
    assert all(n.startswith("PRODUCTION_") or n == "GITHUB_TOKEN" for n in names), sorted(names)


PREFLIGHT = "Require main and production configuration"
# Placeholders: the real paths are `production` variables, so this public repo
# names no server path. The workflow reads them from the job's env.
WRAPPER_PATH = "/path/to/wrapper"
WRAPPER = f"sudo -n {WRAPPER_PATH}"
INBOX = "/path/to/inbox"
PATHS = {"PRODUCTION_DEPLOY_INBOX": INBOX, "PRODUCTION_DEPLOY_WRAPPER": WRAPPER_PATH}


def test_preflight_requires_main_and_every_production_setting(steps: list[dict]):
    preflight = _step(steps, PREFLIGHT)
    assert "refs/heads/main" in preflight["run"] and "exit 1" in preflight["run"]
    referenced = set(re.findall(r"(?:secrets|vars)\.([A-Z0-9_]+)", WORKFLOW.read_text()))
    # GITHUB_TOKEN is automatic; there is nothing for the owner to set.
    referenced.discard("GITHUB_TOKEN")
    assert referenced <= set(preflight["env"]), referenced - set(preflight["env"])


def _run_preflight(steps: list[dict], **env: str) -> subprocess.CompletedProcess:
    base = {"PATH": "/usr/bin:/bin", "GITHUB_REF": "refs/heads/main", "DEPLOY_USER": "deploy"}
    for var in re.findall(r"^\s*(PRODUCTION_[A-Z0-9_]+):", WORKFLOW.read_text(), re.M):
        base[var] = "set"
    base.update(PATHS)
    return subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", _step(steps, PREFLIGHT)["run"]],
        env={**base, **env}, capture_output=True, text=True,
    )


def test_preflight_accepts_the_deploy_user(steps: list[dict]):
    result = _run_preflight(steps)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("user", ["", "root", "deploy; id", "Deploy", "deploy\nroot"])
def test_preflight_refuses_root_or_an_odd_login_user(steps: list[dict], user: str):
    result = _run_preflight(steps, DEPLOY_USER=user)
    assert result.returncode != 0, f"accepted {user!r}"
    assert "::error::" in result.stdout


@pytest.mark.parametrize("name", sorted(PATHS))
@pytest.mark.parametrize("value", ["", "relative/path", "/path/x; id", "/path/x y", "/path/$(id)"])
def test_preflight_refuses_a_server_path_that_is_not_a_plain_absolute_path(steps: list[dict], name: str, value: str):
    result = _run_preflight(steps, **{name: value})
    assert result.returncode != 0, f"accepted {name}={value!r}"
    assert "::error::" in result.stdout


def test_server_paths_come_from_production_variables(steps: list[dict]):
    text = WORKFLOW.read_text()
    assert "DEPLOY_INBOX: ${{ secrets.PRODUCTION_DEPLOY_INBOX }}" in text
    assert "DEPLOY_WRAPPER: ${{ secrets.PRODUCTION_DEPLOY_WRAPPER }}" in text
    # This repository is public: no path on the box is written into the workflow.
    for path in ("/opt/", "/var/lib/", "/usr/local/"):
        assert path not in text, path


def test_logs_in_as_the_deploy_user_from_the_repository_variable(steps: list[dict]):
    # Not a secret: an unset environment secret would fall back to staging's
    # repository-level USER, and the value is not sensitive.
    assert _step(steps, "Setup SSH")["env"]["SSH_USER"] == "${{ vars.DEPLOY_USER }}"
    assert "PRODUCTION_SSH_USER" not in WORKFLOW.read_text()


def test_ci_runs_no_docker_command_on_the_box(steps: list[dict]):
    # `deploy` is not in the docker group; everything docker is the wrapper's.
    for s in steps:
        assert "docker " not in s.get("run", "").replace("docker-compose", ""), s.get("name")


def test_the_wrapper_is_the_only_privileged_call_and_takes_no_arguments(steps: list[dict]):
    sudo_lines = [line.strip() for s in steps for line in s.get("run", "").splitlines() if "sudo" in line]
    assert sudo_lines == ['| ssh production "sudo -n $DEPLOY_WRAPPER" | tee "$out" || status=$?'], sudo_lines


def test_ships_into_the_wrapper_inbox_then_requests_the_tag_then_deploys(steps: list[dict]):
    names = [s.get("name") for s in steps]
    order = ["Setup SSH", "Ship compose files", "Request the tag", "Deploy through the box's wrapper", "Summary"]
    assert [n for n in names if n in order] == order
    ship = _step(steps, "Ship compose files")["run"]
    assert 'docker-compose.yml docker-compose.production.yml "production:$DEPLOY_INBOX/incoming/"' in ship
    request = _step(steps, "Request the tag")["run"]
    assert request == "printf '%s\\n' \"$IMAGE_TAG\" | ssh production \"cat > $DEPLOY_INBOX/tag\""


def _run_deploy(steps: list[dict], tmp_path: Path, wrapper_out: str, wrapper_rc: int = 0):
    stubs = tmp_path / "bin"
    stubs.mkdir()
    (tmp_path / "wrapper-out").write_text(wrapper_out)
    (stubs / "ssh").write_text(
        f"#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" > {tmp_path}/args\ncat > {tmp_path}/stdin\n"
        f"cat {tmp_path}/wrapper-out\nexit {wrapper_rc}\n"
    )
    (stubs / "ssh").chmod(0o755)
    out = tmp_path / "output"
    result = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", _step(steps, "Deploy through the box's wrapper")["run"]],
        env={"PATH": f"{stubs}:/usr/bin:/bin", "GHCR_USER": "frankbria", "DEPLOY_WRAPPER": WRAPPER_PATH,
             "GHCR_TOKEN": "placeholder-token-0000000000000000", "GITHUB_OUTPUT": str(out)},
        capture_output=True, text=True,
    )
    return result, out.read_text() if out.exists() else "", (tmp_path / "args").read_text(), (tmp_path / "stdin").read_text()


def test_the_token_goes_to_the_wrapper_on_stdin_only(steps: list[dict], tmp_path: Path):
    result, output, args, stdin = _run_deploy(steps, tmp_path, "previous-tag=sha-02c2fd1\n")
    assert result.returncode == 0, result.stderr
    assert output == "tag=sha-02c2fd1\n"
    assert args.strip() == f"production {WRAPPER}"
    assert stdin == "frankbria\nplaceholder-token-0000000000000000\n"
    assert "placeholder-token" not in result.stdout + result.stderr


def test_the_previous_tag_is_recorded_and_a_failed_wrapper_fails_the_step(steps: list[dict], tmp_path: Path):
    result, output, _, _ = _run_deploy(steps, tmp_path, "previous-tag=sha-02c2fd1\nREFUSED\n", wrapper_rc=1)
    assert result.returncode == 1
    assert output == "tag=sha-02c2fd1\n"


@pytest.mark.parametrize("line", ["previous-tag=", "previous-tag=latest", "previous-tag=sha-02c2fd1\n- result: success x"])
def test_an_odd_previous_tag_is_not_recorded(steps: list[dict], tmp_path: Path, line: str):
    _, output, _, _ = _run_deploy(steps, tmp_path, line + "\n")
    # Only the first line counts, and only a valid tag is written.
    assert output in ("", "tag=sha-02c2fd1\n")
    assert "success" not in output


def test_host_key_is_pinned_not_trusted_on_first_use(steps: list[dict]):
    ssh = _step(steps, "Setup SSH")["run"]
    assert "StrictHostKeyChecking yes" in ssh
    assert "accept-new" not in WORKFLOW.read_text()


def test_summary_names_the_rollback_target(steps: list[dict]):
    summary = _step(steps, "Summary")
    assert summary["if"] == "always()"
    deploy = _step(steps, "Deploy through the box's wrapper")
    assert summary["env"]["PREVIOUS_TAG"] == f"${{{{ steps.{deploy['id']}.outputs.tag }}}}"
    assert "PREVIOUS_TAG" in summary["run"] and "rollback" in summary["run"]


def _run_summary(steps: list[dict], tag: str, tmp_path: Path) -> str:
    out = tmp_path / "summary.md"
    subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", _step(steps, "Summary")["run"]],
        env={"PATH": "/usr/bin:/bin", "IMAGE_TAG": tag, "PREVIOUS_TAG": "",
             "STATUS": "failure", "GITHUB_STEP_SUMMARY": str(out)},
        check=True,
    )
    return out.read_text()


@pytest.mark.parametrize(
    "tag",
    ["sha-abc1234\n- result: success", 'sha-abc1234 <img src="https://x.example/p">', "latest"],
)
def test_summary_never_echoes_a_rejected_tag(steps: list[dict], tag: str, tmp_path: Path):
    # The summary runs with `if: always()`, so it also runs after validation has
    # rejected the tag. GitHub renders it as markdown: a rejected value must not
    # reach the deploy record.
    summary = _run_summary(steps, tag, tmp_path)
    assert tag not in summary and "success" not in summary and "<img" not in summary
    assert "rejected" in summary


def test_summary_shows_a_valid_tag(steps: list[dict], tmp_path: Path):
    summary = _run_summary(steps, "sha-abc1234", tmp_path)
    assert "`sha-abc1234`" in summary and "`sha-abc1234-production`" in summary


def test_overlay_pins_production_images():
    services = yaml.safe_load(OVERLAY.read_text())["services"]
    backend, frontend = services["backend"]["image"], services["frontend"]["image"]
    assert backend.startswith("ghcr.io/frankbria/auto-author-backend:${IMAGE_TAG:?"), backend
    assert backend.endswith("}"), backend
    # One frontend image per environment (#779): NEXT_PUBLIC_* is baked at build.
    assert frontend.startswith("ghcr.io/frankbria/auto-author-frontend:${IMAGE_TAG:?"), frontend
    assert frontend.endswith("}-production"), frontend


def test_overlay_requires_the_auth_url():
    # The base file defaults BETTER_AUTH_URL to the staging origin; on production
    # that scopes the session cookie to the staging box (#778's class of bug).
    env = yaml.safe_load(OVERLAY.read_text())["services"]["frontend"]["environment"]
    assert env["BETTER_AUTH_URL"].startswith("${BETTER_AUTH_URL:?"), env["BETTER_AUTH_URL"]


def test_base_compose_host_ports_are_configurable_with_staging_defaults():
    # Staging keeps 8000/3002 without setting anything; production moves the
    # frontend off the landing page's 3002 (#1339). Only the host side moves.
    base = yaml.safe_load((REPO / "docker-compose.yml").read_text())["services"]
    assert base["backend"]["ports"] == ["127.0.0.1:${BACKEND_HOST_PORT:-8000}:8000"]
    assert base["frontend"]["ports"] == ["127.0.0.1:${FRONTEND_HOST_PORT:-3002}:3002"]

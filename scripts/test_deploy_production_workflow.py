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


# The box layout (#1339): optional variables, each with a default in the job's
# env, which the preflight checks for shape instead of presence.
LAYOUT = {
    "PRODUCTION_DEPLOY_PATH": ("DEPLOY_PATH", "/opt/auto-author-app"),
    "PRODUCTION_COMPOSE_PROJECT": ("COMPOSE_PROJECT", "auto-author-app"),
    "PRODUCTION_BACKEND_PORT": ("BACKEND_HOST_PORT", "8000"),
    "PRODUCTION_FRONTEND_PORT": ("FRONTEND_HOST_PORT", "3003"),
}
PREFLIGHT = "Require main and production configuration"


def test_preflight_requires_main_and_every_production_setting(steps: list[dict]):
    preflight = _step(steps, PREFLIGHT)
    assert "refs/heads/main" in preflight["run"] and "exit 1" in preflight["run"]
    referenced = set(re.findall(r"(?:secrets|vars)\.([A-Z0-9_]+)", WORKFLOW.read_text()))
    # GITHUB_TOKEN is automatic; there is nothing for the owner to set.
    referenced.discard("GITHUB_TOKEN")
    required = referenced - set(LAYOUT)
    assert required <= set(preflight["env"]), required - set(preflight["env"])


def test_layout_defaults_to_the_app_side_of_prod2(job: dict):
    # prod2 serves the autoauthor.app landing page from /opt/auto-author, project
    # auto-author, host port 3002. The app's defaults must be none of those.
    for var, (env_name, default) in LAYOUT.items():
        assert job["env"][env_name] == f"${{{{ vars.{var} || '{default}' }}}}", env_name
    defaults = {env: d for env, d in LAYOUT.values()}
    assert defaults["DEPLOY_PATH"] != "/opt/auto-author"
    assert defaults["COMPOSE_PROJECT"] != "auto-author"
    assert "3002" not in (defaults["BACKEND_HOST_PORT"], defaults["FRONTEND_HOST_PORT"])


def _run_preflight(steps: list[dict], **layout: str) -> subprocess.CompletedProcess:
    env = {"PATH": "/usr/bin:/bin", "GITHUB_REF": "refs/heads/main"}
    for var in re.findall(r"^\s*(PRODUCTION_[A-Z0-9_]+):", WORKFLOW.read_text(), re.M):
        env[var] = "set"
    env.update({e: d for e, d in LAYOUT.values()})
    env.update(layout)
    return subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", _step(steps, PREFLIGHT)["run"]],
        env=env, capture_output=True, text=True,
    )


def test_preflight_accepts_the_default_layout(steps: list[dict]):
    result = _run_preflight(steps)
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize(
    "layout",
    [
        {"DEPLOY_PATH": "relative/path"},
        {"DEPLOY_PATH": "/opt/../etc"},
        # Other spellings of a directory would slip past a label comparison.
        {"DEPLOY_PATH": "/opt/auto-author/"},
        {"DEPLOY_PATH": "/opt//auto-author"},
        {"DEPLOY_PATH": "/opt/./auto-author"},
        {"DEPLOY_PATH": "/"},
        {"DEPLOY_PATH": "/opt/app'; rm -rf /'"},
        {"DEPLOY_PATH": "/opt/app $(id)"},
        {"COMPOSE_PROJECT": "Auto-Author"},
        {"COMPOSE_PROJECT": "app' -p 'auto-author"},
        {"BACKEND_HOST_PORT": "80a"},
        {"FRONTEND_HOST_PORT": "70000"},
        {"FRONTEND_HOST_PORT": "0"},
        {"FRONTEND_HOST_PORT": "8000"},  # same as the backend
    ],
)
def test_preflight_rejects_a_bad_layout(steps: list[dict], layout: dict):
    result = _run_preflight(steps, **layout)
    assert result.returncode != 0, f"accepted {layout!r}"
    assert "::error::" in result.stdout


def test_every_compose_call_names_the_project(steps: list[dict]):
    # Without -p, compose takes the directory's name as the project; pointed at
    # the landing's directory, `up --remove-orphans` would replace the landing.
    for s in steps:
        for line in s.get("run", "").splitlines():
            if "docker compose" in line:
                assert "docker compose -p '$COMPOSE_PROJECT' " in line, (s.get("name"), line)
    assert "docker compose down" not in WORKFLOW.read_text()


def test_every_compose_call_carries_the_host_ports(steps: list[dict]):
    for s in steps:
        if "docker compose" in s.get("run", ""):
            assert "BACKEND_HOST_PORT='$BACKEND_HOST_PORT' FRONTEND_HOST_PORT='$FRONTEND_HOST_PORT'" in s["run"], s["name"]


def test_health_check_probes_the_configured_ports(steps: list[dict]):
    run = _step(steps, "Health check")["run"]
    assert "127.0.0.1:$BACKEND_HOST_PORT/api/v1/health" in run
    assert "127.0.0.1:$FRONTEND_HOST_PORT/" in run
    assert "3002" not in run and ":8000" not in run


def test_the_other_app_guard_runs_before_anything_changes(steps: list[dict]):
    names = [s.get("name") for s in steps]
    guard = names.index("Refuse to touch another app")
    assert guard < names.index("Ship compose files") < names.index("Pull and start")
    run = _step(steps, "Refuse to touch another app")["run"]
    # The script is a quoted heredoc: nothing in it expands on the runner, and
    # the values reach it only as arguments the preflight checked.
    assert ('ssh production bash -s -- "$DEPLOY_PATH" "$COMPOSE_PROJECT" '
            '"$BACKEND_HOST_PORT" "$FRONTEND_HOST_PORT" <<\'GUARD\'') in run
    assert 'realpath -m' in run and "ss -Hltn" in run
    # Same daemon as "Pull and start", which runs docker with an empty config.
    assert "DOCKER_CONFIG=$(mktemp -d)" in run and "DOCKER_CONFIG=\\$(mktemp -d)" in _step(steps, "Pull and start")["run"]
    # Read-only: it starts, stops and copies nothing.
    for verb in ("docker compose", "docker rm", "docker stop", "scp", " up ", " down"):
        assert verb not in run, verb


def test_host_key_is_pinned_not_trusted_on_first_use(steps: list[dict]):
    ssh = _step(steps, "Setup SSH")["run"]
    assert "StrictHostKeyChecking yes" in ssh
    assert "accept-new" not in WORKFLOW.read_text()


def test_every_compose_call_is_production(steps: list[dict]):
    compose_steps = [s for s in steps if "docker compose" in s.get("run", "")]
    assert len(compose_steps) >= 3, "pull/up, health logs and the env check all use compose"
    for s in compose_steps:
        run = s["run"]
        # docker-compose.yml requires ENVIRONMENT with no default (#777).
        assert "export ENVIRONMENT=production" in run, s["name"]
        for line in run.splitlines():
            if "docker compose" in line:
                assert "-f docker-compose.production.yml" in line, (s["name"], line)
    assert "docker-compose.staging.yml" not in WORKFLOW.read_text()


def test_ships_the_production_overlay(steps: list[dict]):
    run = _step(steps, "Ship compose files")["run"]
    assert "docker-compose.yml docker-compose.production.yml" in run


def test_health_check_then_secret_check_then_prune(steps: list[dict]):
    names = [s.get("name") for s in steps]
    order = ["Pull and start", "Health check", "Frontend carries no backend secret", "Prune old images"]
    assert [n for n in names if n in order] == order


def test_frontend_secret_check_cannot_pass_vacuously(steps: list[dict]):
    # Same check as staging (#781): read names only, and fail if the read is empty.
    run = _step(steps, "Frontend carries no backend secret")["run"]
    assert "grep -qx DATABASE_URL" in run
    assert "OPENAI|STRIPE|AWS|CLOUDINARY" in run


def test_frontend_secret_check_matches_staging():
    # Two copies of one pattern: production's missed AI_API_KEY when staging
    # gained it (#917). They must name the same backend-only variables.
    def pattern(workflow: str) -> str:
        text = (WORKFLOW.parent / workflow).read_text()
        found = re.findall(r"leaked=.*grep -E '([^']+)'", text)
        assert len(found) == 1, f"{workflow}: expected one leak pattern, got {found}"
        return found[0]

    assert pattern(WORKFLOW.name) == pattern("deploy-staging-containers.yml")


def test_summary_names_the_rollback_target(steps: list[dict]):
    summary = _step(steps, "Summary")
    assert summary["if"] == "always()"
    record = _step(steps, "Record running tag")
    assert record["id"] in summary["env"]["PREVIOUS_TAG"]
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


def _run_guard(steps: list[dict], tmp_path: Path, *, labels: str = "",
               published: str = "", ss: str = "", **layout: str) -> subprocess.CompletedProcess:
    # The guard's own script, with ssh, docker and ss faked: ssh runs the remote
    # command locally (the script arrives on stdin), docker answers from the
    # fixtures: `ps -a` gives "project|working_dir", `ps` gives "project|ports".
    # Paths are real directories under tmp_path; "{tmp}" in a fixture is replaced.
    fx = tmp_path / "fx"
    bin_dir = fx / "bin"
    bin_dir.mkdir(parents=True)
    labels, published = (s.replace("{tmp}", str(tmp_path)) for s in (labels, published))
    (fx / "labels").write_text(labels)
    (fx / "published").write_text(published)
    (fx / "ss").write_text(ss)
    fakes = {
        "ssh": 'shift; exec "$@"',
        "docker": f'if [ "$2" = -a ]; then cat {fx}/labels; else cat {fx}/published; fi',
        "ss": f'cat {fx}/ss',
    }
    for name, body in fakes.items():
        f = bin_dir / name
        f.write_text(f"#!/bin/bash\n{body}\n")
        f.chmod(0o755)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin"}
    env.update({e: d for e, d in LAYOUT.values()})
    env["DEPLOY_PATH"] = str(tmp_path / "app")
    env.update({k: v.replace("{tmp}", str(tmp_path)) for k, v in layout.items()})
    return subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c",
         _step(steps, "Refuse to touch another app")["run"]],
        env=env, capture_output=True, text=True,
    )


def _prod2(tmp_path: Path, *, app_marker: str | None = "auto-author-app") -> None:
    # The landing's directory and the app's, as on the box: compose files in
    # both, the app's marker written when the box was set up.
    for d in ("landing", "app"):
        (tmp_path / d).mkdir()
        (tmp_path / d / "docker-compose.yml").write_text("services: {}\n")
    if app_marker is not None:
        (tmp_path / "app" / ".deploy-project").write_text(app_marker + "\n")


# What prod2 looks like with the app deployed next to the landing page.
PROD2_LABELS = (
    "auto-author|{tmp}/landing\n"
    "auto-author-app|{tmp}/app\n"
    "auto-author-app|{tmp}/app\n"
)
PROD2_PUBLISHED = (
    "auto-author|127.0.0.1:3002->3002/tcp\n"
    "auto-author-app|127.0.0.1:3003->3002/tcp\n"
    "auto-author-app|127.0.0.1:8000->8000/tcp\n"
)


def test_guard_passes_on_prod2_as_deployed(steps: list[dict], tmp_path: Path):
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, published=PROD2_PUBLISHED)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "already auto-author-app" in result.stdout


def test_guard_passes_on_a_fresh_box(steps: list[dict], tmp_path: Path):
    # No deploy directory yet, nothing running.
    result = _run_guard(steps, tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr


def test_guard_ignores_a_udp_mapping_on_the_port(steps: list[dict], tmp_path: Path):
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS,
                        published=PROD2_PUBLISHED + "dns|0.0.0.0:3003->53/udp\n")
    assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize(
    "fixture",
    [
        # The deploy path is the landing's directory.
        {"labels": PROD2_LABELS, "published": PROD2_PUBLISHED, "DEPLOY_PATH": "{tmp}/landing"},
        # Both overrides set to the landing's own values: its labels match, so
        # only the missing marker tells it apart (second review on PR #1350).
        {"labels": PROD2_LABELS, "published": PROD2_PUBLISHED,
         "DEPLOY_PATH": "{tmp}/landing", "COMPOSE_PROJECT": "auto-author"},
        # The landing taken down: compose file on disk, no containers to label.
        {"DEPLOY_PATH": "{tmp}/landing"},
        # The project name is the landing's while the path is new (first review):
        # `up --remove-orphans` is scoped by name, so it would replace the landing.
        {"labels": PROD2_LABELS, "COMPOSE_PROJECT": "auto-author",
         "DEPLOY_PATH": "{tmp}/new-app", "FRONTEND_HOST_PORT": "3010"},
        # Another project publishes the frontend's host port.
        {"published": "auto-author|127.0.0.1:3003->3002/tcp\n"},
        # Another project publishes the backend's host port.
        {"published": "codeframe|127.0.0.1:8000->8000/tcp\n"},
        # A container outside compose publishes it (first review).
        {"published": "|127.0.0.1:3003->80/tcp\n"},
        # Something outside Docker listens on a port nobody published.
        {"ss": "LISTEN 0 511 127.0.0.1:3003 0.0.0.0:*\n"},
    ],
)
def test_guard_refuses_another_apps_path_project_or_port(steps: list[dict], tmp_path: Path, fixture: dict):
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, **fixture)
    assert result.returncode != 0, result.stdout + result.stderr
    assert "::error::" in result.stdout


def test_guard_refuses_a_marker_naming_another_project(steps: list[dict], tmp_path: Path):
    _prod2(tmp_path, app_marker="auto-author")
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, published=PROD2_PUBLISHED)
    assert result.returncode != 0 and ".deploy-project" in result.stdout


def test_guard_resolves_symlinks_before_comparing(steps: list[dict], tmp_path: Path):
    # A deploy path that is a symlink to the landing's directory is that
    # directory, even if someone put a marker there.
    _prod2(tmp_path)
    (tmp_path / "landing" / ".deploy-project").write_text("auto-author-app\n")
    (tmp_path / "alias").symlink_to(tmp_path / "landing")
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, DEPLOY_PATH="{tmp}/alias")
    assert result.returncode != 0, result.stdout + result.stderr
    assert "holds another compose project (auto-author)" in result.stdout


def test_guard_refuses_when_ss_is_missing(steps: list[dict], tmp_path: Path):
    # Without ss, "nothing listens" and "cannot tell" look the same.
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, published=PROD2_PUBLISHED)
    assert result.returncode == 0
    (tmp_path / "fx" / "bin" / "ss").unlink()
    env_path = f"{tmp_path / 'fx' / 'bin'}:/usr/bin:/bin"
    import shutil
    if shutil.which("ss", path="/usr/bin:/bin"):
        pytest.skip("this machine has a real ss on PATH")
    result = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c",
         _step(steps, "Refuse to touch another app")["run"]],
        env={"PATH": env_path, "DEPLOY_PATH": str(tmp_path / "app"), "COMPOSE_PROJECT": "auto-author-app",
             "BACKEND_HOST_PORT": "8000", "FRONTEND_HOST_PORT": "3003"},
        capture_output=True, text=True,
    )
    assert result.returncode != 0 and "ss is not installed" in result.stdout


def test_guard_refuses_when_ss_fails(steps: list[dict], tmp_path: Path):
    # A failing ss must stop the guard, not read as a free port.
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, published=PROD2_PUBLISHED)
    assert result.returncode == 0
    (tmp_path / "fx" / "bin" / "ss").write_text("#!/bin/bash\nexit 1\n")
    result = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c",
         _step(steps, "Refuse to touch another app")["run"]],
        env={"PATH": f"{tmp_path / 'fx' / 'bin'}:/usr/bin:/bin", "DEPLOY_PATH": str(tmp_path / "app"),
             "COMPOSE_PROJECT": "auto-author-app", "BACKEND_HOST_PORT": "8000", "FRONTEND_HOST_PORT": "3003"},
        capture_output=True, text=True,
    )
    assert result.returncode != 0 and "ss could not list listeners" in result.stdout


def test_guard_sees_a_port_inside_a_published_range(steps: list[dict], tmp_path: Path):
    # Docker prints a range as "8000-8001->80-81/tcp"; 8000 is inside it.
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS,
                        published=PROD2_PUBLISHED + "other|0.0.0.0:7999-8001->80-82/tcp, [::]:7999-8001->80-82/tcp\n")
    assert result.returncode != 0 and "published by another owner" in result.stdout and "other" in result.stdout


def test_guard_passes_a_range_that_misses_the_ports(steps: list[dict], tmp_path: Path):
    _prod2(tmp_path)
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS,
                        published=PROD2_PUBLISHED + "other|0.0.0.0:9000-9010->80-90/tcp\n")
    assert result.returncode == 0, result.stdout + result.stderr


def test_guard_refuses_a_symlinked_compose_file(steps: list[dict], tmp_path: Path):
    # scp would write through the link into the landing's compose file.
    _prod2(tmp_path)
    (tmp_path / "app" / "docker-compose.yml").unlink()
    (tmp_path / "app" / "docker-compose.yml").symlink_to(tmp_path / "landing" / "docker-compose.yml")
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, published=PROD2_PUBLISHED)
    assert result.returncode != 0 and "a link or not a regular file" in result.stdout


def test_guard_refuses_a_deploy_dir_it_cannot_list(steps: list[dict], tmp_path: Path):
    import os
    if os.geteuid() == 0:
        pytest.skip("root can list any directory")
    _prod2(tmp_path)
    (tmp_path / "app").chmod(0o300)
    try:
        result = _run_guard(steps, tmp_path, labels="", published="")
    finally:
        (tmp_path / "app").chmod(0o755)
    assert result.returncode != 0 and "cannot list" in result.stdout


def test_guard_refuses_a_hard_linked_compose_file(steps: list[dict], tmp_path: Path):
    # Overwriting a hard link rewrites the landing's file too.
    import os
    _prod2(tmp_path)
    (tmp_path / "app" / "docker-compose.yml").unlink()
    os.link(tmp_path / "landing" / "docker-compose.yml", tmp_path / "app" / "docker-compose.yml")
    result = _run_guard(steps, tmp_path, labels=PROD2_LABELS, published=PROD2_PUBLISHED)
    assert result.returncode != 0 and "a link or not a regular file" in result.stdout

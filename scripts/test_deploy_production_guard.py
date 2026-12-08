"""Production deploy: the guard that keeps it off the landing page's stack (#1339).

The deploy workflow's "Refuse to touch another app" step runs on the box before
anything is copied or started. These tests run that step's own script with ssh,
docker and ss faked, against real directories under tmp_path laid out like prod2.
Split out of test_deploy_production_workflow.py to keep each file under 500 lines.

Run: uvx --with pytest --with pyyaml pytest scripts/test_deploy_production_guard.py -q
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
import yaml

from test_deploy_production_workflow import LAYOUT, WORKFLOW, _step


@pytest.fixture(scope="module")
def steps() -> list[dict]:
    return yaml.safe_load(WORKFLOW.read_text())["jobs"]["deploy"]["steps"]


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

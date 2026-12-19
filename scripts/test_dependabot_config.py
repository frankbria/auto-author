"""Guards for .github/dependabot.yml.

`exclude-paths` once hid backend/requirements.txt from the uv ecosystem, which parsed
that generated export as a manifest (#512, upstream dependabot-core#13912). #534 deleted
the export outright, so the exclusion and the test pinning it went with it — there is no
longer a generated file to hide. The relativity guard below stays: it is not specific to
that entry, and an exclude-paths glob is relative to its entry's `directory`, so a
repo-relative path silently matches nothing while the config still looks correct.
"""

import re
from fnmatch import fnmatch
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parent.parent
UPDATES = yaml.safe_load((REPO / ".github" / "dependabot.yml").read_text())["updates"]


def test_the_generated_requirements_export_stays_deleted():
    """#534 deleted backend/requirements.txt, which removed every other tripwire.

    The sync-gate CI step, the `exclude-paths` entry and the test pinning it all
    went with the file, so nothing else would notice it coming back. It comes back
    the moment someone runs the `uv export` command still quoted in CHANGELOG and
    demo entries — and Dependabot's uv ecosystem would parse it as a manifest
    again, reviving #512's unmergeable transitive-only PRs with no failing check
    to say so. uv.lock is the only dependency source; there is nothing to export.
    """
    assert not (REPO / "backend" / "requirements.txt").exists(), (
        "backend/requirements.txt is back. It is a generated export of uv.lock that "
        "nothing installs from — the Dockerfile, CI and the deploy all run `uv sync`. "
        "#534 deleted it because keeping it in sync cost a manual `uv export` on every "
        "backend dependency PR, and because the dependency graph counted it as a "
        "second manifest (duplicate advisories) while Dependabot parsed it as one "
        "(#512). Delete it again rather than restoring the gate."
    )


# Parametrized over entries that declare `exclude-paths`. Since #534 removed the
# only one, this collects as a single skip — deliberately: the guard self-arms the
# day an exclusion returns, which is exactly when the directory-relative footgun
# below matters again.
@pytest.mark.parametrize(
    "entry",
    [
        pytest.param(e, id=f"{e['package-ecosystem']}{e['directory']}")
        for e in UPDATES
        if e.get("exclude-paths")
    ],
)
def test_exclude_paths_are_relative_to_the_entry_directory(entry):
    base = REPO / entry["directory"].lstrip("/")
    for pattern in entry["exclude-paths"]:
        assert any(base.glob(pattern)), (
            f"exclude-paths pattern {pattern!r} matches nothing under {base}. "
            "Patterns are relative to the entry's `directory`, not the repo root."
        )


# Grouping guards (#517). Ungrouped, every package gets its own PR, and with
# branch protection's `strict: true` each merge flips the rest to BEHIND — the
# 2026-08-25 sweep cost ~2h20m and 9 CI runs to land 9 bumps. Worse, four PRs
# racing on .github/workflows/build-images.yml led Dependabot to self-close #504
# with a false "up-to-date now" while main still pinned @v3.

# github-actions ships no runtime code, and its bumps are one-line tag moves where
# a major (v3 -> v4) is the ordinary case, not the risky one — so grouping majors
# there is the point rather than a hazard.
#
# Deliberately a denylist, not an allowlist of {npm, uv}: a future ecosystem —
# `docker`, say, where a grouped base-image major is exactly the kind of change
# that should be read on its own — must be covered the day it is added, not the
# day someone remembers to extend this set. Unknown ecosystems fail closed.
_EXEMPT_FROM_MAJOR_RULE = {"github-actions"}


@pytest.mark.parametrize(
    "entry",
    [
        pytest.param(e, id=f"{e['package-ecosystem']}{e['directory']}")
        for e in UPDATES
    ],
)
def test_every_ecosystem_groups_its_updates(entry):
    assert entry.get("groups"), (
        f"{entry['package-ecosystem']} {entry['directory']} has no `groups:`, so "
        "every bump opens its own PR. With required_status_checks.strict=true on "
        "main, each merge flips the others to BEHIND and forces a serial "
        "rebase -> full-CI -> merge loop (#517)."
    )


@pytest.mark.parametrize(
    ("ecosystem", "directory", "name", "group"),
    [
        pytest.param(e["package-ecosystem"], e["directory"], name, group,
                     id=f"{e['package-ecosystem']}{e['directory']}:{name}")
        for e in UPDATES
        if e["package-ecosystem"] not in _EXEMPT_FROM_MAJOR_RULE
        for name, group in (e.get("groups") or {}).items()
        if group.get("dependency-type") != "development"
    ],
)
def test_shipping_groups_never_swallow_a_major(ecosystem, directory, name, group):
    """A group that can match a production dependency must exclude majors.

    Grouped PRs are cheap to merge and expensive to review or revert, which is
    the wrong trade for a bump that reaches users. The worked example is this
    repo's own `mongodb` 6.21.0 -> 7.5.0 (#507): it earned a solo PR and its own
    staging verification (#516), and folding it into a batch of lockfile bumps
    would have buried exactly the change worth reading.

    Omitting `update-types` entirely means "all types", so an unset value fails
    here too — that is the silent way this protection would be lost.
    """
    allowed = {"minor", "patch"}
    declared = group.get("update-types")
    assert declared is not None, (
        f"group {name!r} in {ecosystem} {directory} sets no `update-types`, which "
        "means every type including major. Restrict it to minor/patch, or mark "
        'the group `dependency-type: "development"` if it cannot reach users.'
    )
    assert set(declared) <= allowed, (
        f"group {name!r} in {ecosystem} {directory} groups {sorted(set(declared) - allowed)}. "
        "A production major must arrive as its own PR so it can be reviewed and "
        "reverted on its own."
    )


# #555: the dev-group carve-out above trusts `dependency-type: "development"` as a
# statement about user reach. It is not — it classifies a manifest section. These
# three sit in devDependencies and generate the CSS bundle every user downloads,
# so `tailwindcss` 3 -> 4 arrived inside a 14-update grouped PR (#548) on the same
# footing as an eslint bump.
#
# Not folded into the major rule above by widening it to every dev group: measured
# on #548's manifest, `eslint` 8 -> 10, `eslint-config-next` 15 -> 16 and
# `@typescript-eslint/*` 6 -> 8 each fail `npm install` on their own peer ranges
# and can only move together. Forcing every dev major solo would strand that
# cluster as four permanently-unmergeable PRs — the same lossiness #555 reports,
# relocated. The line is what a package ships, not what section it sits in.
# Since #513 (Tailwind v4) the PostCSS plugin is `@tailwindcss/postcss`, and
# autoprefixer is gone.
_SHIPS_DESPITE_DEV_CLASSIFICATION = ("tailwindcss", "@tailwindcss/postcss", "postcss")


@pytest.mark.parametrize(
    ("directory", "name", "group"),
    [
        pytest.param(e["directory"], name, group, id=f"{e['directory']}:{name}")
        for e in UPDATES
        if e["package-ecosystem"] == "npm"
        for name, group in (e.get("groups") or {}).items()
    ],
)
def test_build_time_toolchains_never_ride_a_major_taking_group(directory, name, group):
    """A group that takes majors must not be able to match a shipping build tool.

    Either restrict the group to minor/patch, or name the package in
    `exclude-patterns` so its majors arrive on their own PR.
    """
    declared = group.get("update-types")
    if declared is not None and set(declared) <= {"minor", "patch"}:
        pytest.skip(f"group {name!r} takes no majors")
    patterns = group.get("patterns") or []
    excluded = group.get("exclude-patterns") or []
    for package in _SHIPS_DESPITE_DEV_CLASSIFICATION:
        # Dependabot patterns are globs, so `@tailwindcss/*` covers the plugin.
        if not any(fnmatch(package, p) for p in patterns):
            continue
        assert any(fnmatch(package, p) for p in excluded), (
            f"npm group {name!r} in {directory} takes majors and matches {package!r}, "
            f"which is dev-classified but emits an artifact every user downloads. "
            f"That is how tailwindcss 3 -> 4 landed inside #548's 14-update batch. "
            f'Add it to `exclude-patterns`, or give the group `update-types: '
            f'["minor", "patch"]`.'
        )


# #556: better-auth 1.6.26 -> 1.7.1 rode into main as one line of a 26-package
# grouped PR and made the app a total auth outage on deploy. 1.7 added a required
# `account.issuer` and keys accounts on (issuer, accountId), so every credential
# row written by 1.6 stopped matching and sign-in, password reset and password
# change all returned 401. No CI check could have caught it: the E2E suite creates
# its users fresh and accounts created on 1.7 work fine, so only a database
# holding pre-1.7 accounts reproduces it.
#
# The minor/patch filter guarding the group above is not protection here —
# better-auth ships credential-lookup and schema changes under semver minor.
_MUST_ARRIVE_ALONE = "better-auth"


@pytest.mark.parametrize(
    ("directory", "name", "group"),
    [
        pytest.param(e["directory"], name, group, id=f"{e['directory']}:{name}")
        for e in UPDATES
        if e["package-ecosystem"] == "npm"
        for name, group in (e.get("groups") or {}).items()
        # better-auth is a production dependency, so a dev-typed group cannot
        # reach it however broad its patterns are — same carve-out the major
        # rule above makes, for the same reason.
        if group.get("dependency-type") != "development"
    ],
)
def test_better_auth_is_never_grouped(directory, name, group):
    """No npm group may match better-auth, so its bumps always arrive on their own.

    A `patterns: ["*"]` group matches it unless `exclude-patterns` says otherwise;
    checking only the prod group would miss a future group that also catches it.
    """
    patterns = group.get("patterns") or []
    excluded = group.get("exclude-patterns") or []
    matches = any(p == "*" or p == _MUST_ARRIVE_ALONE for p in patterns)
    if not matches:
        pytest.skip(f"group {name!r} cannot match {_MUST_ARRIVE_ALONE}")
    assert _MUST_ARRIVE_ALONE in excluded, (
        f"npm group {name!r} in {directory} matches {_MUST_ARRIVE_ALONE} and does not "
        f"exclude it, so its next bump can ride in with the rest of the batch. That is "
        f"exactly how #556 landed — a minor bump of the auth library, invisible in a "
        f"26-package diff, that locked out every existing account on deploy. Add "
        f'`exclude-patterns: ["{_MUST_ARRIVE_ALONE}"]` to this group.'
    )


# Base images (#818). `python:3.13-slim` and `node:24-alpine` floated: each build
# took whatever the tag pointed at that day, unseen and unscanned. The
# Dockerfiles now name a digest, and these entries are how a rebuilt base image
# reaches them: as a pull request, on which build-images.yml scans the result.
DOCKERFILES = {"/backend": "python", "/frontend": "node"}
_FROM = re.compile(r"^FROM\s+(\S+)", re.M)


def _external_bases(directory):
    """The images a Dockerfile starts from, leaving out its own earlier stages."""
    text = (REPO / directory.lstrip("/") / "Dockerfile").read_text()
    stages = set(re.findall(r"^FROM\s+\S+\s+AS\s+(\S+)", text, re.M))
    return [ref for ref in _FROM.findall(text) if ref not in stages]


@pytest.mark.parametrize("directory", DOCKERFILES)
def test_each_image_has_a_docker_entry(directory):
    entries = [e for e in UPDATES if e["package-ecosystem"] == "docker" and e["directory"] == directory]

    assert len(entries) == 1, f"expected one docker entry for {directory}, found {len(entries)}"


@pytest.mark.parametrize(("directory", "image"), DOCKERFILES.items())
def test_each_base_image_is_one_dependabot_can_read_and_is_pinned_to_a_digest(directory, image):
    bases = _external_bases(directory)

    assert any(ref.startswith(f"{image}:") for ref in bases), f"{directory}/Dockerfile does not start from {image}"
    for ref in bases:
        # Measured (#818): the docker updater finds no dependency at all in
        # `FROM python:${PYTHON_VERSION}`, so an entry pointed at it updates nothing.
        assert "$" not in ref, f"{ref}: Dependabot does not resolve a build argument in FROM"
        assert re.fullmatch(r"[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}", ref), f"{ref}: name a tag and a digest"
        assert ":latest" not in ref, f"{ref}: `latest` is not a version"


# A package the base-layer upgrade names, with the lowest version it accepts:
# `'busybox>=1.37.0-r35'` for apk, `zlib1g (>= 1:1.3)` for apt-get satisfy.
_MINIMUM = re.compile(r"[a-z][\w.+-]*(?:>=| \(>= )\d[\w.+:~-]*\)?")


def _base_upgrade(text):
    """What the RUN that upgrades the base image's own packages asks for."""
    text = re.sub(r"^#.*\n", "", text, flags=re.M).replace("\\\n", " ")
    steps = re.findall(r"^RUN .*?(?:apk (?:add|upgrade)|apt-get (?:install|satisfy))(.*)$", text, re.M)
    assert len(steps) == 1, f"expected one base package upgrade, found {len(steps)}"
    wanted = re.sub(r"\s--[\w-]+", "", steps[0].split("&&")[0])
    return [part.strip() for part in re.split(r"[',\"]+", wanted) if part.strip()]


@pytest.mark.parametrize("directory", DOCKERFILES)
def test_the_base_upgrade_names_a_minimum_version_for_every_package(directory):
    """#1397: `apk upgrade busybox` names no version, so when a newer fix came out the line
    had not changed and the build reused the layer from before it. Raising a minimum changes
    the line, which rebuilds the layer, and the build fails if the version cannot be had."""
    wanted = _base_upgrade((REPO / directory.lstrip("/") / "Dockerfile").read_text())

    assert wanted, f"{directory}/Dockerfile upgrades nothing; delete this guard with the step"
    assert not [w for w in wanted if not _MINIMUM.fullmatch(w)], f"no minimum version: {wanted}"


@pytest.mark.parametrize("directory", DOCKERFILES)
def test_nothing_is_copied_out_of_an_image_the_dockerfile_does_not_pin(directory):
    """#819: the backend copied the uv binary `--from=ghcr.io/astral-sh/uv:latest`, whatever
    that was on the day. An image has to be named in a FROM line, where the guard above
    and Dependabot both see it; `--from=` may only name one of the Dockerfile's own stages."""
    text = (REPO / directory.lstrip("/") / "Dockerfile").read_text()
    stages = set(re.findall(r"^FROM\s+\S+\s+AS\s+(\S+)", text, re.M))
    sources = re.findall(r"--from=(\S+)", text)

    assert sources, f"{directory}/Dockerfile copies from no stage; this guard is vacuous"
    assert not [s for s in sources if s not in stages], f"copied from outside the Dockerfile's stages: {sources}"


def test_uv_is_pinned_and_waits_out_the_cooldown_like_every_other_tool():
    """uv is a third party's release, unlike the base images' own rebuilds, so a new one waits
    the fourteen days this file gives every ecosystem that has no semver-specific keys."""
    # Docker Hub's copy on purpose. Measured with the real updater (#819): for the same image
    # on ghcr.io it logs "Cooldown was not applied", because that registry reports no
    # publication dates, and the stanza below would be decoration.
    assert any(ref.startswith("astral/uv:") for ref in _external_bases("/backend"))
    entry = next(e for e in UPDATES if e["package-ecosystem"] == "docker" and e["directory"] == "/backend")
    cooldown = entry.get("cooldown") or {}

    assert cooldown.get("default-days") == 14
    assert "astral/uv" in (cooldown.get("include") or []), cooldown
    assert not any("python" in name for name in cooldown.get("include") or []), "a base image refresh does not wait"


@pytest.mark.parametrize(("directory", "image"), DOCKERFILES.items())
def test_the_language_version_is_not_moved_by_a_base_image_update(directory, image):
    """Python 3.13 and Node 24 are also named in pyproject.toml, package.json and CI. Only the
    digest and the patch level may arrive from here."""
    entry = next(e for e in UPDATES if e["package-ecosystem"] == "docker" and e["directory"] == directory)
    ignored = {
        update
        for rule in entry.get("ignore") or []
        if rule.get("dependency-name") == image
        for update in rule.get("update-types") or []
    }

    assert {"version-update:semver-major", "version-update:semver-minor"} <= ignored, ignored

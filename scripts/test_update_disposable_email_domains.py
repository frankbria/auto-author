"""The vendored throwaway-domain list is what the refresh script writes."""

import re

import pytest

import update_disposable_email_domains as update


def test_the_vendored_file_is_the_scripts_own_output():
    text = update.TARGET.read_text()
    sha = re.search(r"^// Commit: ([0-9a-f]{40})$", text, re.M).group(1)
    body = re.search(r"DISPOSABLE_EMAIL_DOMAINS = `([^`]*)`", text).group(1)
    domains = body.split("\n")

    assert text == update.render(sha, update.parse(body))
    assert f"// Domains: {len(domains)}" in text
    assert len(domains) > 1000


def test_parse_drops_comments_blanks_and_repeats_and_sorts():
    lines = ["# a comment", "", "b.example", "a.example", "b.example"] + [f"d{i}.example" for i in range(1000)]
    domains = update.parse("\n".join(lines))
    assert domains[:2] == ["a.example", "b.example"]
    assert len(domains) == 1002


@pytest.mark.parametrize("bad", ["`x.example", "${x}.example", "Upper.example", "nodot", "-x.example"])
def test_parse_refuses_anything_but_a_plain_domain(bad):
    lines = [f"d{i}.example" for i in range(1000)] + [bad]
    with pytest.raises(ValueError):
        update.parse("\n".join(lines))


def test_parse_refuses_a_short_list():
    with pytest.raises(ValueError):
        update.parse("a.example\nb.example")


def test_main_wants_a_full_sha(capsys):
    assert update.main(["x", "main"]) == 2
    assert "40-character" in capsys.readouterr().out

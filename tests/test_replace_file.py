"""core.replace_file: os.replace that waits out Windows' brief locks.

Antivirus and the search indexer open a file that was just written for a moment; os.replace onto or from
it then fails with PermissionError ("Access is denied", WinError 5/32). Seen in the tests on 2026-12-03
when saving app-prefs.json. A save should wait that out, not fail."""
import errno

import pytest

import core


@pytest.fixture
def no_sleep(monkeypatch):
    waits = []
    monkeypatch.setattr(core.time, "sleep", waits.append)
    return waits


def _locked_for(monkeypatch, times: int, error=PermissionError):
    real, calls = core.os.replace, []

    def flaky(src, dst):
        calls.append(1)
        if len(calls) <= times:
            raise error(errno.EACCES, "Access is denied")
        real(src, dst)
    monkeypatch.setattr(core.os, "replace", flaky)
    return calls


def test_replaces_the_file(tmp_path, no_sleep):
    src, dst = tmp_path / "a.tmp", tmp_path / "a.json"
    src.write_text("new", encoding="utf-8")
    dst.write_text("old", encoding="utf-8")
    core.replace_file(src, dst)
    assert dst.read_text(encoding="utf-8") == "new" and not src.exists()
    assert no_sleep == []


def test_waits_out_a_brief_lock(tmp_path, monkeypatch, no_sleep):
    src, dst = tmp_path / "a.tmp", tmp_path / "a.json"
    src.write_text("new", encoding="utf-8")
    calls = _locked_for(monkeypatch, 3)
    core.replace_file(src, dst)
    assert dst.read_text(encoding="utf-8") == "new"
    assert len(calls) == 4 and len(no_sleep) == 3


def test_gives_up_on_a_lock_that_stays(tmp_path, monkeypatch, no_sleep):
    src, dst = tmp_path / "a.tmp", tmp_path / "a.json"
    src.write_text("new", encoding="utf-8")
    calls = _locked_for(monkeypatch, 10_000)
    with pytest.raises(PermissionError):
        core.replace_file(src, dst)
    assert len(calls) == core.REPLACE_TRIES
    assert sum(no_sleep) < 5   # a save never hangs for long


def test_other_errors_are_not_retried(tmp_path, monkeypatch, no_sleep):
    calls = _locked_for(monkeypatch, 10_000, error=FileNotFoundError)
    with pytest.raises(FileNotFoundError):
        core.replace_file(tmp_path / "missing.tmp", tmp_path / "a.json")
    assert len(calls) == 1 and no_sleep == []

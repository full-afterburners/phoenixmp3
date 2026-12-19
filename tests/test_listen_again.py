# Preferences > Listen Again: the "sound" job (downloadrun) and the counts the row shows (sound_measuring.table.heard_counts).
import json
import sqlite3

import pytest

from app_backend import appdata
from app_backend import downloadrun
from sound_measuring import table


def test_sound_job_parses():
    assert downloadrun.parse_job({"kind": "sound"}) == {"kind": "sound", "all": False, "label": "Listen Again"}
    assert downloadrun.parse_job({"kind": "sound", "all": True})["all"] is True
    assert downloadrun.parse_job({"kind": "sound", "all": "yes"})["all"] is False   # only a real true counts


def test_sound_job_runs_only_the_sound_step():
    job = downloadrun.parse_job({"kind": "sound"})
    steps = {k: downloadrun._first_step(k, n, job, {"playlist_files": True})["state"] for k, n, _ in downloadrun.STEPS}
    assert steps.pop("sound") == "waiting"
    assert set(steps.values()) == {"skipped"}


def test_listen_again_and_every_song_are_different_jobs():
    a = downloadrun._job_key(downloadrun.parse_job({"kind": "sound"}))
    b = downloadrun._job_key(downloadrun.parse_job({"kind": "sound", "all": True}))
    assert a != b
    assert a == downloadrun._job_key(downloadrun.parse_job({"kind": "sound"}))   # a second Listen Again is refused


@pytest.mark.parametrize("line, n", [("  sound: measured 12 songs", "12"), ("  sound: measured 1 song", "1")])
def test_the_last_sound_line_is_read(line, n):
    assert downloadrun.SOUND_MEASURED.match(line)["n"] == n
    assert not downloadrun.SOUND_MEASURED.match("  sound: measured 10 of 40")


def _library(path, stamps, basic=None):
    db = sqlite3.connect(path)
    db.execute("create table items (id integer primary key, path blob, length real)")
    db.execute("create table item_attributes (id integer primary key, entity_id integer, key text, value text)")
    for i, st in enumerate(stamps, 1):
        db.execute("insert into items (id, path, length) values (?, ?, ?)", (i, b"x", 100.0))
        if st is not None:
            db.execute("insert into item_attributes (entity_id, key, value) values (?, 'sound_heard_of', ?)", (i, st))
    for i, st in enumerate(basic or [], 1):
        if st is not None:
            db.execute("insert into item_attributes (entity_id, key, value) values (?, 'sound_of', ?)", (i, st))
    db.commit()
    db.close()


def test_heard_counts(tmp_path, monkeypatch):
    lib = tmp_path / "library.db"
    _library(lib, [json.dumps([2, "a", 100]), json.dumps([2, "b", 100]), json.dumps([1, "c", 100]), None, "broken"])
    monkeypatch.setattr(appdata, "LIBRARY_DB", lib)
    assert table.heard_counts(2) == {"total": 5, "now": 2, "older": 1, "never": 2, "basic_old": 5}   # a broken stamp = never heard


def test_heard_counts_tell_basic_numbers_measured_the_old_way(tmp_path, monkeypatch):
    # every song heard by this listening version, but their basic numbers (tempo, energy...) are from an older
    # basic.VERSION, never measured, or broken: Listen Again must still have something to do
    from sound_measuring import basic
    lib = tmp_path / "library.db"
    heard = [json.dumps([2, p, 100]) for p in "abcd"]
    _library(lib, heard, [json.dumps([basic.VERSION, "a", 100]), json.dumps([basic.VERSION - 1, "b", 100]), None, "broken"])
    monkeypatch.setattr(appdata, "LIBRARY_DB", lib)
    assert table.heard_counts(2) == {"total": 4, "now": 4, "older": 0, "never": 0, "basic_old": 3}


def test_heard_counts_without_a_library(tmp_path, monkeypatch):
    monkeypatch.setattr(appdata, "LIBRARY_DB", tmp_path / "missing.db")
    assert table.heard_counts(2) == {"total": 0, "now": 0, "older": 0, "never": 0, "basic_old": 0}
    assert not (tmp_path / "missing.db").exists()   # never creates an empty database


def _scripted_run(lines, code=0):
    """A DownloadRun whose step prints `lines` (no subprocess): what _listen_again makes of them."""
    run = downloadrun.DownloadRun()
    job = downloadrun.parse_job({"kind": "sound"})
    run._state = {"running": True, "seq": 1, "steps": [downloadrun._first_step(k, n, job, {}) for k, n, _ in downloadrun.STEPS]}
    seen = {}

    def fake_stream(cmd, on_line=None, ytdlp=False):
        seen["cmd"] = cmd
        for line in lines:
            on_line(line)
        return code
    run._stream = fake_stream
    return run, job, seen


def test_listen_again_runs_soundfeatures_with_upgrade_and_counts():
    run, job, seen = _scripted_run(["  sound: to measure 25", "  sound: measured 10 of 25", "  sound: measured 20 of 25",
                                    "  sound: measured 25 songs"])
    summary = run._listen_again(job, "run-config.yaml")
    assert seen["cmd"][-2:] == ["run-config.yaml", "--upgrade"]
    assert summary == "Listened to 25 songs again"
    step = next(s for s in run._state["steps"] if s["key"] == "sound")
    assert step["state"] == "done" and step["total"] == 25


def test_listen_again_every_song_and_nothing_to_do():
    run, _, seen = _scripted_run(["  sound: measured 0 songs"])
    assert run._listen_again(downloadrun.parse_job({"kind": "sound", "all": True}), "c.yaml") == "Every song was already heard"
    assert seen["cmd"][-1] == "--all"


def test_listen_again_reports_a_crash():
    run, job, _ = _scripted_run(["Traceback (most recent call last):"], code=1)
    assert "problem" in run._listen_again(job, "c.yaml")

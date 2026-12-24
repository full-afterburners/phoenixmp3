"""An edit that couldn't change a song says why (downloadrun.EDIT_REFUSED reads tageditor's lines)."""
import pytest

from app_backend import downloadrun


@pytest.mark.parametrize("line, why", [
    ("  edit: couldn't get the cover (timed out) - A - B", "couldn't get the cover (timed out) - A - B"),
    ("  edit: skipped (no MusicBrainz album) - A - B", "skipped (no MusicBrainz album) - A - B"),
])
def test_a_refused_song_names_its_reason(line, why):
    assert downloadrun.EDIT_REFUSED.match(line)["why"] == why


@pytest.mark.parametrize("line", ["  edit: 2 changed", "  edit: Couldn't Stop - Skipped: new cover", "  edit: A - B: new cover"])
def test_a_changed_song_is_no_problem(line):
    assert not downloadrun.EDIT_REFUSED.match(line)


def test_an_edit_job_reports_the_reason(monkeypatch, tmp_path):
    run = downloadrun.DownloadRun.__new__(downloadrun.DownloadRun)
    said = []
    monkeypatch.setattr(downloadrun, "EDIT_REQUEST", tmp_path / "edit-request.json")
    monkeypatch.setattr(run, "_problem", said.append, raising=False)
    monkeypatch.setattr(run, "_step", lambda *a: None, raising=False)
    monkeypatch.setattr(run, "_set", lambda **kw: None, raising=False)

    def stream(cmd, on_line):
        for ln in ("  edit: couldn't get the cover (timed out) - A - B", "  edit: 0 changed"):
            on_line(ln)
    monkeypatch.setattr(run, "_stream", stream, raising=False)
    out = run._edit({"kind": "edit", "request": {"action": "cover", "ids": [1]}}, {}, "run-config.yaml")
    assert out == "0 songs got the new cover"
    assert said == ["couldn't get the cover (timed out) - A - B"]
